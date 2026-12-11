import { log } from './log'

// live PoE2 currency prices from poe.ninja's keyless economy API (see docs/poe2.md).
// "how much is a divine" is a number that moves hourly — memory is wrong by construction,
// and a wrong price sends chat into a bad trade. so the price line is built from the
// market, with its league and age printed, or not built at all: an empty league (day one,
// before anyone has traded) or an outage returns '' and never a guess.
//
// the league is NEVER hardcoded — GGG renames it every season. it is picked from
// poe.ninja's own league index: the first softcore challenge league.

const BASE = 'https://poe.ninja/poe2/api'
const UA = 'bazaarinfo-bot'
const FETCH_TIMEOUT_MS = 10_000
const MAX_BYTES = 8 * 1024 * 1024
const GAP_MS = 200
const TTL_MS = 15 * 60 * 1000 // prices move; patch-day markets move fast
const RETRY_MS = 60 * 1000 // after a failed attempt, don't hammer on every message
const MAX_STALE_MS = 6 * 60 * 60 * 1000 // an old price printed as current is worse than none
const MAX_MATCHES = 4

// overview types that carry priced items. a type that answers empty is simply skipped, so
// a new one GGG adds later costs nothing and a dead one costs one request.
const TYPES = ['Currency', 'Fragments', 'Runes', 'Essences', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Abyss', 'UncutGems', 'LineageSupportGems', 'SoulCores', 'Idols']

export interface Poe2Price {
  id: string
  n: string
  v: number // value in `primary` (divine) units
  c?: number // % change in value over the last 7 days — only when poe.ninja has all 7 days
}

export interface Poe2Prices {
  fetchedAt: number
  league: string
  primary: string // the unit values are expressed in ("divine")
  rates: Record<string, number> // other currencies per 1 primary ({exalted: 1056, chaos: 35.4})
  items: Poe2Price[]
}

// --- league picking (pure) ---

interface LeagueRow { name?: unknown; hardcore?: unknown; isPrivate?: unknown }

/**
 * The current softcore challenge league, or null. Skips hardcore, private, SSF, Standard
 * and the legacy "Early Access" realm; takes the first one listed (poe.ninja lists the
 * running challenge league first). Not required to be `indexed`: on launch day the league
 * exists before its market does, and an empty market is handled where prices are parsed.
 */
export function pickPoe2League(state: unknown): string | null {
  const leagues = (state as { economyLeagues?: unknown })?.economyLeagues
  if (!Array.isArray(leagues)) return null
  for (const l of leagues as LeagueRow[]) {
    const name = typeof l?.name === 'string' ? l.name.trim() : ''
    if (!name || l.hardcore === true || l.isPrivate === true) continue
    if (/^(hc|ssf)\b|\bssf\b|^(standard|hardcore|early access)$/i.test(name)) continue
    return name
  }
  return null
}

// --- parsing + formatting (pure) ---

/** one overview response → priced items + the conversion table. null = empty market. */
export function parseOverview(json: unknown): { primary: string; rates: Record<string, number>; items: Poe2Price[] } | null {
  const d = json as { core?: { primary?: unknown; rates?: unknown }; lines?: unknown; items?: unknown }
  if (!d || !Array.isArray(d.lines) || !Array.isArray(d.items) || d.lines.length === 0) return null
  const names = new Map<string, string>()
  for (const it of d.items as { id?: unknown; name?: unknown }[]) {
    if (typeof it?.id === 'string' && typeof it.name === 'string') names.set(it.id, it.name)
  }
  const items: Poe2Price[] = []
  for (const l of d.lines as { id?: unknown; primaryValue?: unknown; sparkline?: unknown }[]) {
    const n = typeof l?.id === 'string' ? names.get(l.id) : undefined
    const v = Number(l?.primaryValue)
    if (!n || typeof l.id !== 'string' || !Number.isFinite(v) || v <= 0) continue
    const c = weekChange(l.sparkline)
    items.push(c === undefined ? { id: l.id, n, v } : { id: l.id, n, v, c })
  }
  if (items.length === 0) return null
  const rates: Record<string, number> = {}
  const raw = d.core?.rates
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) rates[k] = v
    }
  }
  return { primary: typeof d.core?.primary === 'string' ? d.core.primary : 'divine', rates, items }
}

/**
 * The 7-day change, only when the week is complete. a brand-new league has a day or two of
 * points, and "+300% this week" off one launch-day swing is a number that isn't true.
 */
export function weekChange(spark: unknown): number | undefined {
  const s = spark as { totalChange?: unknown; data?: unknown } | null
  if (!s || !Array.isArray(s.data) || s.data.length < 7) return undefined
  if (!s.data.every((x) => typeof x === 'number' && Number.isFinite(x))) return undefined
  const c = s.totalChange
  return typeof c === 'number' && Number.isFinite(c) ? Math.round(c) : undefined
}

/** 1056 → "1056", 35.44 → "35.4", 0.5 → "0.5", 0.0123 → "0.012" */
function fmt(n: number): string {
  if (n >= 100) return String(Math.round(n))
  if (n >= 10) return String(Math.round(n * 10) / 10)
  if (n >= 1) return String(Math.round(n * 100) / 100)
  return String(Number(n.toPrecision(2)))
}

/** a value in the biggest unit that reads as at least 1 ("2.5 divine", "40 chaos", "300 exalted"). */
export function formatPrice(p: Poe2Prices, v: number): string {
  const ladder = [{ id: p.primary, rate: 1 }, ...Object.entries(p.rates).map(([id, rate]) => ({ id, rate }))]
    .sort((a, b) => a.rate - b.rate)
  for (const u of ladder) {
    if (v * u.rate >= 1) return `${fmt(v * u.rate)} ${u.id}`
  }
  const last = ladder[ladder.length - 1]
  return `${fmt(v * last.rate)} ${last.id}`
}

const norm = (s: string): string => s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()

// what chat actually types for the three base currencies
const ALIASES: Record<string, string[]> = {
  divine: ['div', 'divs', 'divines'], exalted: ['exalt', 'exalts', 'ex', 'exs'], chaos: ['chaos orb', 'chaos orbs'],
}

function keysFor(it: Poe2Price): string[] {
  const full = norm(it.n)
  const keys = new Set<string>([full, norm(it.id), ...(ALIASES[it.id] ?? [])])
  keys.add(full.replace(/ orbs?$/, ''))
  keys.add(full.replace(/^orbs? of /, ''))
  keys.delete('')
  return [...keys]
}

/** priced items a query names: whole-word runs of a name, its id, or a chat alias. */
export function matchPrices(items: Poe2Price[], query: string): Poe2Price[] {
  const words = norm(query).split(' ').filter(Boolean)
  if (!words.length) return []
  const grams = new Set<string>()
  for (let i = 0; i < words.length; i++) {
    for (let len = 1; len <= 5 && i + len <= words.length; len++) {
      const g = words.slice(i, i + len).join(' ')
      grams.add(g)
      // chat pluralises: "3 chaos orbs", "how much are mirrors"
      if (g.endsWith('s')) grams.add(g.slice(0, -1))
    }
  }
  const hits: { it: Poe2Price; len: number }[] = []
  for (const it of items) {
    const key = keysFor(it).filter((k) => grams.has(k)).sort((a, b) => b.length - a.length)[0]
    if (key) hits.push({ it, len: key.length })
  }
  return hits.sort((a, b) => b.len - a.len).slice(0, MAX_MATCHES).map((h) => h.it)
}

/**
 * The prices line, or '' when there is nothing honest to say: no data, an empty league,
 * or data older than MAX_STALE_MS. Always carries the league and the age.
 */
export function formatPoe2Prices(p: Poe2Prices | null, query: string, now = Date.now()): string {
  if (!p || p.items.length === 0 || now - p.fetchedAt > MAX_STALE_MS) return ''
  const mins = Math.max(0, Math.round((now - p.fetchedAt) / 60_000))
  const ladder = Object.entries(p.rates).sort((a, b) => a[1] - b[1])
  const rates = ladder.length ? `1 ${p.primary} = ${ladder.map(([id, r]) => `${fmt(r)} ${id}`).join(' = ')}` : ''
  // the base currencies ARE the rates line — a second "Divine Orb 1 divine" is noise
  const hits = matchPrices(p.items, query)
    .filter((it) => it.id !== p.primary && !(it.id in p.rates))
    .map((it) => `${it.n} ${formatPrice(p, it.v)}${it.c ? ` (${it.c > 0 ? '+' : ''}${it.c}% 7d)` : ''}`)
  const body = [rates, ...hits].filter(Boolean).join('; ')
  if (!body) return ''
  return `PoE2 prices (poe.ninja, ${p.league} softcore, updated ${mins}m ago — market averages, they move by the hour): ${body}`
}

// "how much is a divine", "price of a mirror", "exalt to chaos". deliberately NOT bare
// "chaos"/"divine" damage-type words: the price line is only worth its budget on an econ ask.
const ECON_RE = /\b(?:prices?|priced|pricing|worth|costs?|how much|expensive|cheap|currency|trad(?:e|es|ing)|buy(?:ing)?|sell(?:ing)?|exchange|ratio|conversion|divines?|divs?|exalts?|exalted|ex|chaos orbs?|mirror)\b/i
export function isPoe2EconIntent(q: string): boolean {
  return ECON_RE.test(q)
}

// --- fetch + cache ---

let cache: Poe2Prices | null = null
// the current league exists but its market is empty (launch day). a fact worth stating: left
// unsaid, the model searched and quoted the LAST league's divine price as today's.
let emptyLeague: { league: string; at: number } | null = null
let nextAttempt = 0 // earliest time the next refresh may start
let inflight: Promise<void> | null = null

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const len = Number(res.headers.get('content-length'))
  if (Number.isFinite(len) && len > MAX_BYTES) throw new Error(`too large (${len} bytes)`)
  return res.json()
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function mergePrices(prev: Poe2Prices | null, league: string, got: NonNullable<ReturnType<typeof parseOverview>>): Poe2Prices {
  if (!prev) return { fetchedAt: Date.now(), league, primary: got.primary, rates: got.rates, items: got.items }
  const known = new Set(prev.items.map((i) => i.id))
  return { ...prev, items: [...prev.items, ...got.items.filter((i) => !known.has(i.id))] }
}

/** one full market pull. `first` fires once Currency is in, so a cold ask can wait on just that. */
export async function fetchPoe2Prices(first: () => void = () => {}, leagueOverride?: string): Promise<Poe2Prices | null> {
  const league = leagueOverride ?? pickPoe2League(await fetchJson(`${BASE}/data/index-state`))
  if (!league) {
    log('poe2-prices: no softcore challenge league in the index')
    return null
  }
  let out: Poe2Prices | null = null
  for (const type of TYPES) {
    if (type !== TYPES[0]) await sleep(GAP_MS)
    let parsed: ReturnType<typeof parseOverview>
    try {
      parsed = parseOverview(await fetchJson(`${BASE}/economy/exchange/current/overview?league=${encodeURIComponent(league)}&type=${type}`))
    } catch (e) {
      if (type === TYPES[0]) throw e // no currency = no prices; any other type is a bonus
      log(`poe2-prices: ${type} failed: ${e}`)
      continue
    }
    if (!parsed) {
      if (type === TYPES[0]) {
        emptyLeague = { league, at: Date.now() }
        return null // empty league: no reason to ask for the rest
      }
      continue
    }
    emptyLeague = null
    out = mergePrices(out, league, parsed)
    // publish as we go: Currency answers the ask that matters while the rest still loads
    cache = out
    if (type === TYPES[0]) first()
  }
  return out
}

/**
 * Refresh when stale. Returns a promise that settles once the Currency page is in (the
 * rest keeps loading behind it) — await it only when `hasPoe2Prices()` is false, so a warm
 * cache never delays a reply. Never throws.
 */
export function refreshPoe2PricesIfNeeded(): Promise<void> {
  if (inflight || Date.now() < nextAttempt) return inflight ?? Promise.resolve()
  nextAttempt = Date.now() + RETRY_MS // a failure below keeps this short retry; success/empty stretch it
  let release!: () => void
  const firstDone = new Promise<void>((r) => { release = r })
  inflight = fetchPoe2Prices(release)
    .then((p) => {
      nextAttempt = Date.now() + TTL_MS
      if (!p) {
        // empty league / no league: nothing honest to say, and not worth asking again for a full TTL
        if (cache && Date.now() - cache.fetchedAt > MAX_STALE_MS) cache = null
        return
      }
      cache = p
      log(`poe2-prices: ${p.league}, ${p.items.length} priced items`)
    })
    .catch((e) => log(`poe2-prices: refresh failed: ${e}`))
    .finally(() => {
      inflight = null
      release()
    })
  return firstDone
}

export function hasPoe2Prices(): boolean {
  return !!cache && cache.items.length > 0 && Date.now() - cache.fetchedAt <= MAX_STALE_MS
}

/** the prompt line for an econ ask — '' when there is nothing honest to say. */
export function getPoe2PricesLine(query: string, now = Date.now()): string {
  const line = formatPoe2Prices(cache, query, now)
  if (line || !emptyLeague || now - emptyLeague.at > MAX_STALE_MS) return line
  return `PoE2 prices (poe.ninja): the current league, ${emptyLeague.league}, has no trades indexed yet — a brand-new market. older leagues' prices don't carry over, so quote none.`
}

/** test seam */
export function __setPoe2Prices(p: Poe2Prices | null, empty: { league: string; at: number } | null = null): void {
  cache = p
  emptyLeague = empty
  nextAttempt = Date.now() + TTL_MS
}
