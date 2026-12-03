import { log } from './log'
import { readJson } from './http'
import { notify } from './notify'
import { acquireAiSlot } from './ai-cache'
import { recordAiSpend, recordAiSpendBySource, ptDay } from './db'
import { safeStringify } from './safe-json'
import { noThinking } from './models'

// ONE Anthropic HTTP call, shared by every non-chat call site (trivia, directives,
// background summaries, dungeon archetypes, style, emote descriptions).
// Owns the endpoint, headers, unpaired-surrogate stripping, timeout, prompt caching,
// spend + cache accounting, the concurrency semaphore, and the hard-stop breaker — so
// none of that has to be re-implemented (or forgotten) per call site.
//
// The chat path (ai.ts) keeps its own fetch: it layers hedging, per-attempt deadlines and
// retry on top, which this deliberately does not model. It shares the hard stop below.

const API_KEY = process.env.ANTHROPIC_API_KEY
const ENDPOINT = 'https://api.anthropic.com/v1/messages'
const DEFAULT_TIMEOUT = 12_000

export { stripUnpairedSurrogates, safeStringify } from './safe-json'

// --- hard stop -------------------------------------------------------------
//
// The normal circuit breaker (ai-cache) is built for a transient upstream wobble: it opens
// for 30s then re-probes. Two failures are NOT transient and re-probing them is pure waste:
//
//   400 invalid_request_error "You have reached your specified API usage limits"  (spend cap)
//   401 authentication_error                                                      (bad key)
//
// On 2026-08-16 the org hit its monthly cap and every trivia round kept firing 37 doomed
// requests. This latches for the rest of the PT day (the same day key the spend ledger uses),
// so the bot short-circuits to its deterministic paths instead. A restart re-probes once.

let hardStopDay = ''      // fallback expiry: the PT day the latch was set on
let hardStopUntil = 0     // preferred expiry: epoch ms the API told us access returns
let hardStopReason = ''
let lastProbeAt = 0

// How long a latch may hold before letting exactly one call through to test the water.
// This is the backstop for every case where we cannot know the real expiry — most
// importantly a 401: rotate the key and the bot must not stay mute until midnight.
const PROBE_INTERVAL = 60 * 60_000

// A spend-ceiling refusal states its own expiry:
//   "You have reached your specified API usage limits. You will regain access on
//    2026-09-01 at 00:00 UTC."
// That matters because the reset is a UTC instant, not a PT day boundary — 00:00 UTC on
// Sep 1 is 17:00 PT on Aug 31, so a "rest of the PT day" latch would keep the bot mute
// for seven hours after the API started working again. Parse it and honour it exactly.
function parseResumeTime(body: string): number {
  const m = /regain access on (\d{4}-\d{2}-\d{2})(?:\s+at\s+(\d{1,2}:\d{2}))?\s*UTC/i.exec(body)
  if (!m) return 0
  const t = Date.parse(`${m[1]}T${(m[2] ?? '00:00').padStart(5, '0')}:00Z`)
  // sanity-gate the parse: a garbled date must not latch the bot for years, and a time
  // already past is no reason to stop at all.
  if (!Number.isFinite(t) || t <= Date.now() || t > Date.now() + 60 * 86_400_000) return 0
  return t
}

function clearHardStop(why: string): void {
  if (!hardStopDay && !hardStopUntil) return
  hardStopDay = ''
  hardStopUntil = 0
  hardStopReason = ''
  log(`ai-http: hard stop CLEARED — ${why}`)
}

export function isHardStopped(): boolean {
  if (!hardStopDay && !hardStopUntil) return false
  const now = Date.now()
  // expired by the API's own stated resume time, or (when it gave none) by the PT day
  // rolling over — the same day key the spend ledger uses.
  if (hardStopUntil > 0 ? now >= hardStopUntil : hardStopDay !== ptDay()) {
    clearHardStop('expired')
    return false
  }
  // let exactly ONE call per interval through. it is the only way a latch we set from an
  // unparseable reason (or a key that has since been fixed) can ever discover it is stale.
  if (now - lastProbeAt >= PROBE_INTERVAL) {
    lastProbeAt = now
    log('ai-http: hard stop still set — letting one probe call through')
    return false
  }
  return true
}

export function hardStopReasonText(): string {
  return isHardStopped() ? hardStopReason : ''
}

/**
 * Same text as hardStopReasonText(), but side-effect-free — unlike isHardStopped() it
 * never clears an expired latch and never releases a probe call. The panel snapshot reads
 * on a 2s tick; isHardStopped()'s probe-release logic assumes it is called by a real AI
 * call site about to spend a slot, and letting a snapshot poll silently consume the
 * once-an-hour probe window would starve the real probe that was meant to use it.
 */
export function hardStopReasonPure(): string {
  if (!hardStopDay && !hardStopUntil) return ''
  const now = Date.now()
  const expired = hardStopUntil > 0 ? now >= hardStopUntil : hardStopDay !== ptDay()
  return expired ? '' : hardStopReason
}

/** epoch ms the API said access returns, 0 when it stated none. side-effect-free —
 * unlike isHardStopped() it never clears the latch or releases a probe. */
export function hardStopResumeAt(): number {
  return hardStopUntil
}

/** any successful call proves the wall is gone — used by the probe path. */
export function noteApiSuccess(): void {
  clearHardStop('a call succeeded')
}

// exported for tests — the latch is process-global by design.
export function resetHardStopForTests(): void {
  hardStopDay = ''
  hardStopUntil = 0
  hardStopReason = ''
  lastProbeAt = 0
}

// a 400 is normally OUR bug (malformed body) and must not latch; only the usage-limit
// wording does. 401 always latches — a rejected key will not start working this second —
// but it expires on the probe interval, because a key CAN be rotated.
function detectHardStop(status: number, body: string): string {
  if (status === 401) return 'api key rejected (401)'
  if (status === 400 && /usage limit|credit balance|spend limit/i.test(body)) {
    return body.slice(0, 200)
  }
  return ''
}

/**
 * Report a non-OK API response. Latches when the status+body say the failure is permanent,
 * and does nothing otherwise. Safe to call on every error — the chat path (ai.ts) runs its
 * own fetch and calls this so both paths share one latch.
 */
export function noteHardStop(status: number, body: string): void {
  const reason = detectHardStop(status, body)
  if (!reason) return
  const until = parseResumeTime(body)
  // a probe that failed re-arms the existing latch rather than logging a fresh outage.
  const renewing = hardStopDay !== '' || hardStopUntil !== 0
  hardStopDay = ptDay()
  hardStopUntil = until
  hardStopReason = reason
  // the probe clock starts NOW, not at epoch zero — otherwise the first latch check would
  // immediately hand out a probe and the wall would never actually go up.
  lastProbeAt = Date.now()
  if (renewing) return
  const when = until ? `until ${new Date(until).toISOString()}` : `for the rest of ${hardStopDay} (PT)`
  log(`ai-http: HARD STOP ${when} — ${reason}`)
  void notify('ai-hard-stop', 'bazaarinfo: AI disabled', `${reason}\nAI paths are short-circuited ${when}.`, 'high')
}

// --- the call --------------------------------------------------------------

export interface AnthropicCallOpts {
  /** log prefix identifying the call site, e.g. 'ai-trivia'. */
  tag: string
  /** channel the spend is billed to in the ai_spend ledger. */
  channel: string
  model: string
  maxTokens: number
  /** the user turn: plain text, or content blocks when the call sends images. */
  content: string | object[]
  system?: string
  /**
   * Cache the system prompt. Worth it for any byte-identical prompt reused across calls
   * inside the TTL — which is every generator/verifier prompt here. Anthropic silently
   * declines to cache a prefix under ~1024 tokens, so a short system prompt just behaves
   * as if this were off; there is no penalty for asking.
   */
  cacheSystem?: boolean
  timeoutMs?: number
  /** take a concurrency slot so a wide fan-out can't starve the chat path. default true. */
  slot?: boolean
  /** server tool definitions (e.g. web search) — passed through verbatim. */
  tools?: object[]
  /**
   * let the model think, at this effort. default: thinking off (or the lowest effort, on
   * models that can't turn it off). only models that take `effort` (opus/sonnet 4.6+) accept it.
   */
  effort?: 'low' | 'medium' | 'high'
}

interface Usage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  server_tool_use?: { web_search_requests?: number }
}

// --- cache TTL ---
//
// Reads cost 0.1x base input under either TTL. Writes are 1.25x at the default 5 minutes
// and 2x at one hour, so the choice is purely about how often we go cold.
//
// The relevant detail is that a round fans OUT: 6 generation calls fire in parallel with a
// byte-identical system prompt, and concurrent calls cannot read each other's write, so a
// cold round pays six writes, not one. In units of the base input price for that prefix:
//
//                        cold round     warm round
//   5m TTL               6 x 1.25 = 7.5    6 x 0.1 = 0.6
//   1h TTL               6 x 2.00 = 12     6 x 0.1 = 0.6
//
//   sparse day, 20 rounds ~12 min apart, over 4h
//     5m: every round cold                        = 20 x 7.5     = 150
//     1h: ~1 write/hour, the rest warm            = 4 x 12 + 16 x 0.6 = 57.6   (2.6x better)
//   marathon, 174 rounds ~40s apart
//     5m: 1 cold + 173 warm                       = 111.3
//     1h: 1 cold + 173 warm                       = 115.8        (4% worse)
//
// So this is NOT free money: it wins big on bursty traffic with gaps and loses slightly on
// a sustained marathon, and in absolute dollars those two nearly cancel. It is chosen
// because real traffic is the bursty shape — stream gaps, ad breaks, chat moving on — and
// the 5-minute window is fragile to every one of those, which is exactly the case the
// caching docs say to use an extended TTL for.
//
// Not done: pre-warming the cache with a single max_tokens:0 call before the fan-out, which
// would cut a cold round's write from 12 units to ~2.6. It only pays on cold rounds, adds a
// sequential round trip before every fan-out, and cold rounds are either rare (marathon) or
// already costing pennies (sparse day). Revisit only if the ledger says otherwise.
//
// The bot cannot verify this parameter against the live API until the spend cap lifts, so
// it degrades itself rather than betting the whole AI surface on an untested field: if a
// request is ever rejected for the ttl, we drop back to the default TTL, retry that call,
// and stop sending it. Self-healing, no manual intervention, no silent outage.
const LONG_CACHE_TTL = '1h'
let useLongTtl = true

export function cacheControl() {
  return useLongTtl
    ? { type: 'ephemeral' as const, ttl: LONG_CACHE_TTL }
    : { type: 'ephemeral' as const }
}

// true when a 400 is complaining about the cache_control/ttl field specifically, rather
// than about our actual request content.
function isTtlRejection(status: number, body: string): boolean {
  return status === 400 && /ttl|cache_control/i.test(body)
}

/**
 * Shared fallback: if this response is a ttl rejection and the long ttl is still on,
 * flip it off (permanently, process-wide) and tell the caller to retry once with the
 * now-default cacheControl(). Every call site — this module's own anthropicCall and the
 * chat path in ai.ts — shares the one flag so a rejection anywhere disables it everywhere.
 */
export function handleTtlRejection(status: number, body: string, tag: string): boolean {
  if (!useLongTtl || !isTtlRejection(status, body)) return false
  useLongTtl = false
  log(`${tag}: API rejected the ${LONG_CACHE_TTL} cache ttl — falling back to the default and retrying`)
  return true
}

export interface AnthropicMeta {
  text: string | null
  /** one `cited_text title` string per citation the API attached (extracted from the real pages). */
  citations: string[]
  /** web_search requests the call actually made (0 = the model answered from memory). */
  searches: number
}

/**
 * Returns the model's text, or null on any error/timeout/refusal/empty body.
 * Never throws — every call site here wants a clean miss path, not an exception.
 */
export async function anthropicCall(o: AnthropicCallOpts): Promise<string | null> {
  return (await anthropicCallMeta(o))?.text ?? null
}

/**
 * Same call, but also hands back the citations and search count — for callers that must
 * PROVE a claim against a source instead of trusting the model's word. null only when the
 * call itself failed (no key, hard stop, http/timeout); an empty body is text:null.
 */
export async function anthropicCallMeta(o: AnthropicCallOpts): Promise<AnthropicMeta | null> {
  if (!API_KEY) return null
  // isHardStopped() is not a pure query — when the latch is stale enough it releases one
  // probe call and returns false. Ask ONCE and carry the answer, or the re-check below
  // would swallow the very probe this call was granted.
  const latched = isHardStopped()
  const isProbe = !latched && (hardStopDay !== '' || hardStopUntil !== 0)
  if (latched) return null

  const release = o.slot === false ? null : await acquireAiSlot()
  // the timeout starts AFTER the slot is held — a queued call must not burn its budget
  // waiting in line and then time out the instant it gets to run.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), o.timeoutMs ?? DEFAULT_TIMEOUT)
  try {
    // re-check: the latch may have tripped while this call sat in the slot queue, which is
    // exactly the fan-out case (18 verify calls queued behind one that just discovered the
    // cap). without this the whole wave still fires. a probe is exempt — it is the call
    // that has been sent to find out whether the latch is stale.
    if (!isProbe && isHardStopped()) return null

    const send = () => {
      const system = o.system
        ? [{ type: 'text' as const, text: o.system, ...(o.cacheSystem === false ? {} : { cache_control: cacheControl() }) }]
        : undefined
      return fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': API_KEY!, 'anthropic-version': '2023-06-01' },
        body: safeStringify({
          model: o.model,
          max_tokens: o.maxTokens,
          ...(o.effort ? { output_config: { effort: o.effort } } : noThinking(o.model)),
          ...(system ? { system } : {}),
          ...(o.tools ? { tools: o.tools } : {}),
          messages: [{ role: 'user', content: o.content }],
        }),
        signal: controller.signal,
      })
    }

    let res = await send()

    if (!res.ok) {
      // 429 bodies are noise; everything else is worth reading — and both a hard stop and
      // a ttl rejection are only identifiable from the body text.
      let body = res.status === 429 ? '' : await res.text().catch(() => '')
      // the long TTL is the one request field we could not verify against the live API.
      // if it is what upstream objects to, drop it permanently and retry this call once.
      if (handleTtlRejection(res.status, body, o.tag)) {
        res = await send()
        if (!res.ok) body = res.status === 429 ? '' : await res.text().catch(() => '')
      }
      if (!res.ok) {
        if (detectHardStop(res.status, body)) noteHardStop(res.status, body)
        else log(`${o.tag}: API ${res.status}${body ? ` ${body.slice(0, 200)}` : ''}`)
        return null
      }
    }

    // the call went through, so whatever wall we were latched behind is down.
    if (isProbe) noteApiSuccess()

    const parsed = await readJson<{ content?: { type: string; text?: string; citations?: { cited_text?: unknown; title?: unknown }[] | null }[]; usage?: Usage; stop_reason?: string }>(res)
    // every dispatched request that returns a 200 body is billed, so record before
    // inspecting the content — a truncated or empty body still costs money.
    const u = parsed.data?.usage
    if (u) {
      recordAiSpend(
        o.channel,
        u.input_tokens ?? 0,
        u.output_tokens ?? 0,
        u.cache_read_input_tokens ?? 0,
        u.cache_creation_input_tokens ?? 0,
      )
      // per-subsystem ledger. the aug 2026 blowout took a log-mining session to pin on
      // one code path; this makes "where did the money go" a query instead of a hunt.
      recordAiSpendBySource(
        o.tag,
        u.input_tokens ?? 0,
        u.output_tokens ?? 0,
        u.cache_read_input_tokens ?? 0,
        u.cache_creation_input_tokens ?? 0,
      )
    }

    // A response cut off at max_tokens is a PAID call that produced nothing usable: the
    // JSON never closes, so the parser rejects it and the caller reads that as a refusal
    // rather than as "we starved it". Surfacing it is what makes the ceilings tunable
    // from evidence instead of guesswork.
    if (parsed.data?.stop_reason === 'max_tokens') {
      log(`${o.tag}: TRUNCATED at max_tokens=${o.maxTokens} — the response was cut off and will not parse`)
    }
    // web searches bill per request ($10/1k), outside the token ledger — surface the count.
    const searches = u?.server_tool_use?.web_search_requests ?? 0
    if (searches > 0) log(`${o.tag}: ${searches} web search(es)`)
    // a tool-using response interleaves text with tool blocks, and the verdict is the LAST
    // text; joining loses nothing for plain calls (they only ever have one text block).
    const blocks = parsed.data?.content ?? []
    const texts = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text)
    const citations: string[] = []
    for (const b of blocks) {
      if (b.type !== 'text') continue
      // one entry per citation, page text + page title together, so a caller can ask
      // "does ONE source state both the subject and the answer" rather than matching
      // words scattered across unrelated pages
      for (const c of b.citations ?? []) {
        const parts = [c?.cited_text, c?.title].filter((x): x is string => typeof x === 'string')
        if (parts.length) citations.push(parts.join(' '))
      }
    }
    return { text: texts.length ? texts.join('\n') : null, citations, searches }
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') log(`${o.tag}: call timed out`)
    else log(`${o.tag}: ${(e as Error)?.message ?? e}`)
    return null
  } finally {
    clearTimeout(timer)
    release?.()
  }
}
