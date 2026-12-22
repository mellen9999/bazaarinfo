// random chat quotes ("pick a quote of a random chatter and we guess who said it"), drawn
// from the channel's WHOLE history in heatsync, not the few minutes in the chat buffer. the
// model only ever recites a line we drew: left to itself it quoted whoever spoke last, or
// made a line up ("whos stupid?", said by nobody, live 2026-12-22).
// one draw per ask, remembered per channel so a guess ("was it dongblob?") is judged against
// the real author and "another quote" never repeats one.
import * as db from './db'
import * as hs from './hslogs'
import { BOT_LOGINS } from './hslogs'
import { isEmote } from './emotes'
import { normText } from './hslogs-context'
import { getRecent } from './chatbuf'

export interface Quote { user: string; message: string; at: string } // at: 'YYYY-MM-DD HH:MM:SS' utc

export type Rng = (n: number) => number
const cryptoRng: Rng = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n

const BUDGET_MS = 2_000
const GAME_TTL_MS = 15 * 60_000
const RECENT_DAYS = 2 // the last two days are what chat just watched: deep means older
const MIN_DAY_MESSAGES = 100
const MAX_LEN = 200
const PRESENT_MS = 60 * 60_000
// a guess-who game, or "an offline chatter" / "someone in here": the line must come from
// someone chat can actually guess — a person in the room now, quoted from any point in time
const PRESENT = /\b(?:guess|who said|offline|in here|here right now|present|in chat (?:right )?now|chatting)\b/i

const NOUN = String.raw`(?:quotes?|log ?lines?|chat ?lines?|lines?|messages?|msgs?|chat ?logs?)`
const SCOPE = String.raw`(?:chatters?|chat|logs?|someone|somebody|some ?one|anyone|viewers?|users?|people|offline)`
// "pick a quote of a random offline chatter", "random log line from chat", "quote a random chatter"
const RANDOM_QUOTE = new RegExp(String.raw`\b(?:random|any|some|pick|pull|grab|dig up|find|give)\b[^.?!]{0,40}\b${NOUN}\b[^.?!]{0,40}\b${SCOPE}\b|\bquote\b[^.?!]{0,12}\b(?:a |some )?random\b[^.?!]{0,20}\b${SCOPE}\b|\brandom\b[^.?!]{0,30}\b${SCOPE}\b[^.?!]{0,30}\b${NOUN}\b`, 'i')
// "random quote from dongblob", "quote something mellen said": the name is resolved by the caller
const NAMED_QUOTE = new RegExp(String.raw`\b(?:random|any|some|pick|pull|grab|dig up|find|give)\b[^.?!]{0,30}\b${NOUN}\b\s+(?:from|of|by)\s+@?(\w{3,25})|\bquote (?:something|anything|a line)\b[^.?!]{0,10}?\b@?(\w{3,25}) (?:said|typed|wrote)\b`, 'i')
// inside a running game: "another quote", "another one", "next", "one more"
const ANOTHER = /^\W*(?:another(?: one| quote| line)?|next(?: one| quote)?|one more|again|more)\b[^.?!]{0,30}$/i
// "another quote" names what it wants: a quote ask even when no game is live (a restart drops the
// in-memory game, and the model then made up a "quote" from live chat and named its author)
// "another quote from the movie" / "of shakespeare" is someone else's quote: only chat's own, or none named
const ANOTHER_QUOTE = /^\W*(?:another|next|one more|more)\s+(?:random\s+)?(?:quotes?|log ?lines?|chat ?lines?)\b(?![^.?!]*\b(?:about|of|by|in)\b)(?![^.?!]*\bfrom\b(?!\s+(?:chat|the logs?|logs?)\b))[^.?!]{0,30}$/i

// the game by name: "lets play guess that quote", "quote game", "play who said it". a stuck guess
// ("can't guess that quote") is playing the round, not asking for a new one
const GAME = /(?<!\b(?:can'?t|cannot|couldn'?t|didn'?t|to)\s)\bguess (?:that|the|this|a|which|whose) (?:chat )?quote\b|\bquote(?:-| )?(?:game|guess(?:ing|er)?)\b|\b(?:play|start|game of)\b[^.?!]{0,15}\b(?:guess who said(?: it| that)?|who said (?:it|that))\b|\b(?:guess who said|who said) (?:it|that) game\b/i

// their own line: "random quote from me", "an old message of mine", "quote something i said"
const SELF = new RegExp(String.raw`\b(?:random|any|some|pick|pull|grab|dig up|find|give|old)\b[^.?!]{0,30}\b${NOUN}\b\s+(?:from|of|by)\s+(?:me|myself|mine)\b|\b(?:random|old)\s+(?:one of )?my\s+(?:old\s+)?${NOUN}\b|\bquote (?:something|anything|a line) i (?:said|typed|wrote)\b`, 'i')
// "a random quote from 6 months ago": random/old + a quote noun, with a time window (quoteSpan)
const TIMED = new RegExp(String.raw`\b(?:random|any|old)\b[^.?!]{0,30}\b${NOUN}\b`, 'i')

const DAY = 86_400_000
const UNIT: Record<string, { ms: number; half: number }> = {
  day: { ms: DAY, half: DAY / 2 }, week: { ms: 7 * DAY, half: 3.5 * DAY },
  month: { ms: 30 * DAY, half: 15 * DAY }, year: { ms: 365 * DAY, half: 60 * DAY },
}
const COUNT: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, 'a couple': 2, 'a couple of': 2, 'a few': 3 }
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const AGO = /\b(\d{1,3}|a couple(?: of)?|a few|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(day|week|month|year)s?\s+(?:ago|back)\b/
const IN_MONTH = /\b(?:in|from|during|back in)\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:\s+(20\d\d))?/
const IN_YEAR = /\b(?:in|from|during|back in)\s+(20\d\d)\b/

export interface Span { from: number; to: number; label: string } // epoch ms, inclusive

/** the stretch of time a quote ask points at ("6 months ago", "last year", "in june", "in 2025"), null for any time */
export function quoteSpan(query: string, now = Date.now()): Span | null {
  const q = query.toLowerCase()
  const d = new Date(now)
  const y = d.getUTCFullYear()
  const m = d.getUTCMonth()
  const ago = AGO.exec(q)
  if (ago) {
    const n = /^\d/.test(ago[1]) ? +ago[1] : COUNT[ago[1]]
    const u = UNIT[ago[2]]
    if (!n) return null
    const mid = now - n * u.ms
    return { from: mid - u.half, to: Math.min(now, mid + u.half), label: `${n} ${ago[2]}${n > 1 ? 's' : ''} ago` }
  }
  if (/\blast year\b/.test(q)) return { from: Date.UTC(y - 1, 0, 1), to: Date.UTC(y, 0, 1) - 1, label: String(y - 1) }
  if (/\blast month\b/.test(q)) return { from: Date.UTC(y, m - 1, 1), to: Date.UTC(y, m, 1) - 1, label: 'last month' }
  if (/\blast week\b/.test(q)) return { from: now - 14 * DAY, to: now - 7 * DAY, label: 'last week' }
  const im = IN_MONTH.exec(q)
  if (im) {
    const mi = MONTHS.indexOf(im[1].slice(0, 3))
    // no year: the most recent one that's over — "in december" asked in december means last december
    const yy = im[2] ? +im[2] : mi < m ? y : y - 1
    const from = Date.UTC(yy, mi, 1)
    if (from > now) return null
    return { from, to: Math.min(now, Date.UTC(yy, mi + 1, 1) - 1), label: `${im[1].slice(0, 3)} ${yy}` }
  }
  const iy = IN_YEAR.exec(q)
  if (iy && +iy[1] <= y) return { from: Date.UTC(+iy[1], 0, 1), to: Math.min(now, Date.UTC(+iy[1] + 1, 0, 1) - 1), label: iy[1] }
  return null
}

interface Game { last: Quote; seen: Set<string>; at: number; room: boolean }
const games = new Map<string, Game>()

/** the user a named-quote ask is about (the asker for "from me"), null for "a random chatter" */
export function quoteTarget(query: string, asker?: string): string | null {
  if (asker && SELF.test(query)) return asker.toLowerCase()
  const m = NAMED_QUOTE.exec(query)
  const name = (m?.[1] ?? m?.[2])?.toLowerCase()
  if (!name || /^(?:chat|chatters?|someone|somebody|anyone|random|the|a|this|that|offline|viewers?|users?|people)$/.test(name)) return null
  return name
}

/** a random chat line is what's asked for (or another one, mid-game) */
export function isQuoteAsk(query: string, channel: string, now = Date.now()): boolean {
  if (GAME.test(query) || RANDOM_QUOTE.test(query) || NAMED_QUOTE.test(query) || SELF.test(query) || (TIMED.test(query) && !!quoteSpan(query, now)) || ANOTHER_QUOTE.test(query.trim())) return true
  const g = games.get(channel)
  return !!g && now - g.at < GAME_TTL_MS && ANOTHER.test(query.trim())
}

const URL_RE = /https?:\/\/|www\./i
const realWords = (m: string) => m.replace(/^@\w+[,:]?\s*/, '').split(/\s+/).filter(Boolean)
  .filter((w) => !isEmote(w) && /[a-z]{2,}/i.test(w) && !w.startsWith('@'))
/** a line worth quoting: real words, not a command, a link, a bot or an emote wall. cheap — no db */
export function quotable(message: string, user: string): boolean {
  const m = message.trim()
  if (m.length < 15 || m.length > MAX_LEN) return false
  if (/^[!/\\.]/.test(m) || URL_RE.test(m)) return false
  const u = user.toLowerCase()
  const bot = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  if (u === bot || BOT_LOGINS.has(u)) return false
  const words = m.replace(/^@\w+[,:]?\s*/, '').split(/\s+/).filter(Boolean)
  const real = realWords(m)
  return real.length >= 4 && real.length >= words.length * 0.6
}

/** "a b c d gm Wave" roll calls are mostly other chatters' names — checked last, it hits the db */
function rollCall(message: string, channel: string): boolean {
  return realWords(message).filter((w) => db.userHasChatted(w.replace(/\W/g, '').toLowerCase(), channel)).length > 1
}

const toLocal = (iso: string) => iso.slice(0, 19).replace('T', ' ')
const isoDay0 = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const isoDay = (day: string) => `${day}T00:00:00.000Z`
const dayEnd = (day: string) => `${day}T23:59:59.000Z`

const atMs = (at: string) => Date.parse(`${at.replace(' ', 'T')}Z`)

function choose(rows: { username: string; message: string; at: string }[], channel: string, seen: Set<string>, rng: Rng, span: Span | null): Quote | null {
  const ok = rows.filter((r) => !seen.has(normText(r.message)) && quotable(r.message, r.username)
    && (!span || (atMs(r.at) >= span.from && atMs(r.at) <= span.to)))
  // draw without replacement until one isn't a roll call; capped so a bad page stays cheap
  for (let i = 0; i < 12 && ok.length; i++) {
    const r = ok.splice(rng(ok.length), 1)[0]
    if (rollCall(r.message, channel)) continue
    return { user: r.username.toLowerCase(), message: r.message.trim(), at: r.at }
  }
  return null
}

/** one random line from anywhere in the channel's history: a random archived day, sampled at its start, end and a random hour */
async function remoteAny(channel: string, seen: Set<string>, rng: Rng, signal: AbortSignal, span: Span | null): Promise<Quote | null> {
  const days = await hs.getDays(channel, signal)
  if (!days?.length) return null
  const cutoff = new Date(Date.now() - RECENT_DAYS * DAY).toISOString().slice(0, 10)
  // an asked-for window is the window, recent or not; otherwise deep means older than the last two days
  const inSpan = (day: string) => span ? day >= isoDay0(span.from) && day <= isoDay0(span.to) : day < cutoff
  const pool = days.filter((d) => d.messages >= MIN_DAY_MESSAGES && inSpan(d.day))
  for (let tries = 0; tries < 2 && pool.length && !signal.aborted; tries++) {
    const day = pool.splice(rng(pool.length), 1)[0].day
    const h = rng(24)
    const hour = `${day}T${String(h).padStart(2, '0')}:00:00.000Z`
    const hourEnd = `${day}T${String(Math.min(23, h + 2)).padStart(2, '0')}:59:59.000Z`
    const pages = await Promise.all([
      hs.getMessages(channel, { from: isoDay(day), to: dayEnd(day), order: 'old', limit: 300, signal }),
      hs.getMessages(channel, { from: isoDay(day), to: dayEnd(day), order: 'new', limit: 300, signal }),
      hs.getMessages(channel, { from: hour, to: hourEnd, order: 'old', limit: 300, signal }),
    ])
    const rows = pages.flatMap((p) => p?.data ?? []).map((r) => ({ username: r.username, message: r.message, at: toLocal(r.timestamp) }))
    const q = choose(rows, channel, seen, rng, span)
    if (q) return q
  }
  return null
}

/** one random line from one chatter: a random point between their first and last day, read forward */
async function remoteUser(channel: string, user: string, seen: Set<string>, rng: Rng, signal: AbortSignal, span: Span | null): Promise<Quote | null> {
  const p = await hs.getUserProfile(channel, user, signal)
  if (!p?.exists || !p.first_seen || !p.last_seen) return null
  const first = Date.parse(isoDay(p.first_seen.slice(0, 10)))
  const last = Date.parse(dayEnd(p.last_seen.slice(0, 10)))
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) return null
  // an asked-for window, cut to when they chatted; otherwise deep means older than what chat just watched
  const a = span ? Math.max(first, span.from) : first
  const b = Math.min(last, span ? span.to : Date.now() - RECENT_DAYS * DAY)
  if (b <= a) return null
  const from = new Date(a + rng(Math.max(1, Math.floor((b - a) / 60_000))) * 60_000).toISOString()
  const pages = await Promise.all([
    hs.getUserMessages(channel, user, { from, to: new Date(b).toISOString(), order: 'old', limit: 100, signal, budget_ms: BUDGET_MS - 500 }),
    hs.getUserMessages(channel, user, { from: new Date(a).toISOString(), to: new Date(b).toISOString(), order: 'old', limit: 100, signal, budget_ms: BUDGET_MS - 500 }),
  ])
  // the random point first; the window's earliest lines only when the point landed in a dry spell
  for (const page of pages) {
    const q = choose((page?.data ?? []).map((r) => ({ username: r.username, message: r.message, at: toLocal(r.timestamp) })), channel, seen, rng, span)
    if (q) return q
  }
  return null
}

function local(channel: string, user: string | null, seen: Set<string>, rng: Rng, span: Span | null): Quote | null {
  // the local buffer is the last 30 days: a window older than that has nothing here
  if (span && span.to < Date.now() - 30 * DAY) return null
  try {
    const rows = db.getRandomChatLines(channel, 300, user ?? undefined).map((r) => ({ username: r.username, message: r.message, at: r.created_at }))
    return choose(rows, channel, seen, rng, span)
  } catch {
    return null
  }
}

/** who has chatted in the last hour, bots and the bot itself left out */
function present(channel: string, now: number): string[] {
  const bot = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  const seen = new Set<string>()
  for (const m of getRecent(channel)) {
    const u = m.user.toLowerCase()
    if (m.kind !== 'event' && now - m.ts < PRESENT_MS && u !== bot && !BOT_LOGINS.has(u)) seen.add(u)
  }
  return [...seen]
}

function shuffled<T>(xs: T[], rng: Rng): T[] {
  const a = [...xs]
  for (let i = a.length - 1; i > 0; i--) { const j = rng(i + 1); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

/** is the named target someone this channel has actually seen — locally, or anywhere in heatsync */
async function knownChatter(channel: string, user: string, signal: AbortSignal): Promise<boolean> {
  try { if (db.userHasChatted(user, channel)) return true } catch {}
  return !!(await hs.getUserProfile(channel, user, signal).catch(() => null))?.exists
}

/**
 * draw a quote for this ask — heatsync's full history first, the local 30 days if it can't
 * answer. wanted = the chatter it had to come from (a named ask), null for anyone. a name
 * that isn't a chatter ("a random quote from the stream") is just a random draw.
 */
export async function drawQuote(channel: string, query: string, opts: { asker?: string; rng?: Rng; now?: number } = {}): Promise<{ quote: Quote | null; wanted: string | null; span: Span | null }> {
  const { asker, rng = cryptoRng, now = Date.now() } = opts
  const g = games.get(channel)
  const seen = g && now - g.at < GAME_TTL_MS ? g.seen : new Set<string>()
  const signal = AbortSignal.timeout(BUDGET_MS)
  const named = quoteTarget(query, asker)
  const span = quoteSpan(query, now)
  const wanted = named && await knownChatter(channel, named, signal) ? named : null
  // present people, shuffled: the first one with a quotable line anywhere in their history wins
  const live = g && now - g.at < GAME_TTL_MS
  const roomMode = !wanted && (PRESENT.test(query) || (!!live && g.room && ANOTHER.test(query.trim())))
  const room = roomMode ? present(channel, now) : []
  const who: (string | null)[] = wanted ? [wanted] : [...shuffled(room, rng).slice(0, 3), null]
  let q: Quote | null = null
  for (const u of who) {
    if (hs.hslogsEnabled() && !signal.aborted) {
      try { q = u ? await remoteUser(channel, u, seen, rng, signal, span) : await remoteAny(channel, seen, rng, signal, span) } catch {}
    }
    q ??= local(channel, u, seen, rng, span)
    if (q) break
  }
  if (q) {
    seen.add(normText(q.message))
    games.set(channel, { last: q, seen, at: now, room: roomMode })
  }
  return { quote: q, wanted, span }
}

export const QUOTE_HEAD = 'Chat quote (a REAL line drawn at random from this channel\'s chat history'

/** the context line for a drawn quote, or the honest no-line line when nothing was quotable */
export function quoteLine(q: Quote | null, wanted: string | null, span: Span | null = null): string {
  const when = span ? ` from ${span.label} (${isoDay0(span.from)} to ${isoDay0(span.to)})` : ''
  if (!q) return `\n${QUOTE_HEAD}): none found${wanted ? ` for ${wanted}` : ''}${when}. say you couldn't pull a line${wanted ? ` from ${wanted}` : ''}${when ? ` from ${span!.label}` : ''}; never make one up, never offer a line from another time instead.`
  // they named who it's from: nothing to guess, say whose it is
  const how = wanted ? `say it's ${q.user}'s — they named who, so no guessing game` : 'a guess-who game: post the line and its date, keep the author secret until they guess or give up'
  return `\n${QUOTE_HEAD} — the ONLY quote you may use; never invent or edit one): on ${q.at.slice(0, 10)}, ${q.user} said: "${q.message}". quote it word for word. ${how}.`
}

// a guess, or asking for the answer: "was it mellen?", "i did =)", "me", "who was it", "i give up"
const GUESS = /\b(?:was it|is it|it'?s|it was|i did|i said|me\b|guess|reveal|give up|who (?:was|said)|answer|tell us)\b/i

/** the running game's answer, only on an ask that's playing it (a guess, a give-up). '' otherwise */
export function quoteGameLine(channel: string, query: string, now = Date.now()): string {
  const g = games.get(channel)
  if (!g || now - g.at >= GAME_TTL_MS) return ''
  const named = query.toLowerCase().split(/[^a-z0-9_]+/).some((w) => w === g.last.user || (w.length >= 3 && present(channel, now).includes(w)))
  if (!GUESS.test(query) && !named) return ''
  return `\nQuote game: the last line you posted ("${g.last.message.slice(0, 80)}") was said by ${g.last.user} on ${g.last.at.slice(0, 10)}. judge [USER]'s guess against this. no streaks or scores are kept for this game: never mention one.`
}

/** the drawn line, as the reply should carry it: missing words mean the model rewrote or swapped it */
export function quoteMissing(reply: string, context: string): string | null {
  const at = context.indexOf(QUOTE_HEAD)
  if (at < 0) return null
  const end = context.indexOf('\n', at)
  const m = /said: "(.*)"\. quote it word for word/.exec(context.slice(at, end < 0 ? undefined : end))
  if (!m) return null
  const words = (s: string) => normText(s).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length >= 2)
  const want = words(m[1])
  if (!want.length) return null
  const have = new Set(words(reply))
  const hit = want.filter((w) => have.has(w)).length
  return hit / want.length >= 0.8 ? null : m[1]
}

export function resetQuoteGames(): void { games.clear() }
export function __setQuoteGameForTest(channel: string, last: Quote): void { games.set(channel, { last, seen: new Set(), at: Date.now(), room: false }) }
