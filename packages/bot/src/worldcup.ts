import { existsSync, readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { log } from './log'

// live FIFA World Cup scores from ESPN's public scoreboard JSON (no key, no auth).
// mirrors the patch.ts fail-soft contract: every export returns ''/null on any
// failure — the bot never crashes or hallucinates a score because ESPN hiccuped.
// two boards: the window (yesterday to two days out, polled live) and one whole tournament,
// read when an ask names the world cup, so "who won the world cup" is answered after it ends.
// ESPN takes a day, a month or a year in `dates`: a range has answered 400 since late 2026.

const CACHE_PATH = resolve(import.meta.dir, '../../../cache/worldcup.json')
const UA = 'BazaarInfo/1.0 (Twitch bot; github.com/mellen9999/bazaarinfo)'
const API = 'https://site.api.espn.com/apis/site/v2/sports/soccer/fifa.world/scoreboard'
const LIVE_TTL_MS = 60_000 // a live score older than a minute is a wrong score
const IDLE_TTL_MS = 10 * 60_000
const HARD_STALE_MS = 48 * 60 * 60 * 1000
const LIVE_TRUST_MS = 5 * 60_000 // past this, tell the model the live score has likely moved
const MAX_MATCHES = 12
const CUP_TTL_MS = 6 * 60 * 60_000
const CUP_LIVE_TTL_MS = 10 * 60_000
const CUP_MATCHES = 200
const MAX_LINES = 14

export interface WcTeam {
  name: string
  short: string // ESPN shortDisplayName — "USA" for United States; usually equals name
  score: number
  shootout: number | null
  winner: boolean
}

export interface WcGoal {
  scorer: string
  minute: string // ESPN clock displayValue: "36'", "45'+2'"
  team: string // short name of the credited team
  ownGoal: boolean
  penalty: boolean
}

export interface WcMatch {
  date: string // kickoff, ISO UTC
  state: 'pre' | 'in' | 'post'
  detail: string // ESPN shortDetail: "FT", "FT-Pens", "AET", "HT", "90'+7'", "Scheduled"
  teams: [WcTeam, WcTeam] // home first when ESPN marks homeAway
  goals?: WcGoal[] // scoring plays in order; optional — old disk caches predate it
  stage?: string // ESPN season slug: "group-stage", "semifinals", "3rd-place-match", "final"
}

export interface WcData {
  fetchedAt: string
  matches: WcMatch[]
}

// --- query classification ---

const WC_TOPIC_RE = /\b(world\s*cup|soccer|futbol|f[uú]tbol|fifa)\b/i
// gated behind a team-name match, so generic words like "game"/"today" are safe here —
// a bazaar query never names a world cup team
// a world cup the men's football board doesn't carry, or a question no match list answers
const OTHER_CUP_RE = /\b(?:women'?s?|wwc|cricket|t20|odi|rugby|hockey|basketball|fiba|club|chess|esports?|e-?sports|u-?(?:17|20)|under.?(?:17|20)|futsal|quidditch|ski(?:ing)?|darts)\b/i
const NOT_MATCHES_RE = /\b(?:next world cup(?! (?:game|match))|how many (?:world cups|titles|times)|most (?:world cups|titles)|ever|all.time|record|history|host(?:s|ed|ing)?|where|tickets?|price|cost|golden (?:boot|ball|glove)|top scorer|mvp|qualif\w*|last (?:won|win|time)|first (?:world cup|time)|draw date|song|ball)\b/i
const SPORTY_RE = /\b(scores?|match(?:es)?|games?|today|tonight|vs\.?|versus|play(?:s|ing|ed)?|won|win(?:s|ning)?|lost|los(?:es|ing)|kick\s*-?off|finals?|semi\s*-?finals?|quarter\s*-?finals?|penalt\w*|shoot\s*-?out|goals?|group\s+stage|round\s+of\s+(?:16|32)|knockouts?|extra\s+time)\b/i

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function mentionsTeam(query: string, data: WcData | null): boolean {
  if (!data) return false
  for (const m of data.matches) {
    for (const t of m.teams) {
      for (const label of t.short === t.name ? [t.name] : [t.name, t.short]) {
        if (label.length >= 3 && new RegExp(`\\b${escapeRe(label)}\\b`, 'i').test(query)) return true
      }
    }
  }
  return false
}

// true when the query is about the world cup: named, soccer in general, or a sporty phrase naming a
// team on the current slate ("colombia vs ghana score?"). between tournaments the slate is empty,
// so only an ask that says "world cup" gets a section (getWorldCupLine) and the rest are searched.
export function isWorldCupQuery(query: string): boolean {
  if (OTHER_CUP_RE.test(query) || NOT_MATCHES_RE.test(query)) return false
  if (/\bworld\s*cup\b/i.test(query)) return cupYear(query) !== null
  return WC_TOPIC_RE.test(query) || (SPORTY_RE.test(query) && mentionsTeam(query, getCache()))
}

/** the tournament an ask is about: the year it names, else the latest one. null = not on this board */
export function cupYear(query: string, now = Date.now()): number | null {
  if (NOT_MATCHES_RE.test(query)) return null
  const thisYear = new Date(now).getUTCFullYear()
  const latest = thisYear - ((((thisYear - 2) % 4) + 4) % 4)
  const named = /\b(19[3-9]\d|20\d\d)\b/.exec(query)?.[1]
  if (!named) return latest
  const y = Number(named)
  return y % 4 === 2 && y <= latest && y !== 1942 && y !== 1946 ? y : null
}

// --- parse ---

// pure parser over ESPN scoreboard JSON — used by fetchWorldCup and tests; no network.
// an empty-but-well-formed events list is valid (off day) and cached, so we don't
// refetch on every query; only a malformed payload returns null.
export function parseScoreboard(raw: unknown, max = MAX_MATCHES): WcData | null {
  try {
    const events = (raw as { events?: unknown })?.events
    if (!Array.isArray(events)) return null
    const matches: WcMatch[] = []
    for (const e of events) {
      const c = e?.competitions?.[0]
      const st = c?.status?.type
      const comps: unknown[] = c?.competitors
      if (!st?.state || !Array.isArray(comps) || comps.length !== 2) continue
      if (typeof e?.date !== 'string') continue
      const ordered = [...comps].sort((a: any, b: any) =>
        (a?.homeAway === 'home' ? 0 : 1) - (b?.homeAway === 'home' ? 0 : 1))
      const teams = ordered.map((t: any) => ({
        name: String(t?.team?.displayName ?? '').trim(),
        short: String(t?.team?.shortDisplayName ?? t?.team?.displayName ?? '').trim(),
        score: Number(t?.score ?? 0),
        shootout: t?.shootoutScore == null ? null : Number(t.shootoutScore),
        winner: t?.winner === true,
      }))
      if (teams.some((t) => !t.name || !Number.isFinite(t.score))) continue
      const state = st.state === 'pre' || st.state === 'post' ? st.state : 'in'
      // scoring plays (goal + scorer + minute), shootout kicks left out. consumers still
      // length-check goals against the score sum before trusting order
      const idToShort: Record<string, string> = {}
      ordered.forEach((t: any, i) => {
        const id = String(t?.team?.id ?? '')
        if (id) idToShort[id] = teams[i].short
      })
      const goals: WcGoal[] = []
      if (Array.isArray(c?.details)) {
        for (const d of c.details) {
          if (d?.scoringPlay !== true || d?.shootout === true) continue
          goals.push({
            scorer: String(d?.athletesInvolved?.[0]?.displayName ?? '').trim(),
            minute: String(d?.clock?.displayValue ?? '').trim(),
            team: idToShort[String(d?.team?.id ?? '')] ?? '',
            ownGoal: d?.ownGoal === true,
            penalty: d?.penaltyKick === true,
          })
        }
      }
      matches.push({ date: e.date, state, detail: String(st.shortDetail ?? '').trim(), teams: [teams[0], teams[1]], goals, stage: String(e?.season?.slug ?? '') })
      if (matches.length >= max) break
    }
    return { fetchedAt: new Date().toISOString(), matches }
  } catch {
    return null
  }
}

// --- cache ---

let mem: WcData | null = null
let memLoaded = false

function getCache(): WcData | null {
  if (!memLoaded) {
    memLoaded = true
    try {
      if (existsSync(CACHE_PATH)) {
        const raw = JSON.parse(readFileSync(CACHE_PATH, 'utf8')) as WcData
        if (raw?.fetchedAt && Array.isArray(raw.matches)) mem = raw
      }
    } catch {}
  }
  return mem
}

export function __setWorldCupCacheForTest(data: WcData | null) {
  mem = data
  memLoaded = true
}

// --- fetch + refresh ---

async function board(dates: string, max = MAX_MATCHES): Promise<WcMatch[] | null> {
  try {
    const res = await fetch(`${API}?dates=${dates}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8_000) })
    if (!res.ok) { log(`worldcup: ESPN answered ${res.status} for ${dates}`); return null }
    const data = parseScoreboard(await res.json(), max)
    if (!data) log('worldcup: parse failed — ESPN payload shape may have changed')
    return data?.matches ?? null
  } catch {
    return null
  }
}

const liveish = (ms: WcMatch[]) => ms.some((m) => m.state === 'in' || (m.state === 'pre' && Date.parse(m.date) <= Date.now()))
// ESPN files a match under its US eastern day (a 01:00Z kickoff belongs to the day before)
const etDay = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(ms).replace(/-/g, '')
const days = new Map<string, { at: number; matches: WcMatch[] }>()

// window: yesterday → +2 days, so "who won last night" and "when do they play" are both on it.
// one request per day, and only a day with a match in play is asked again within 10 minutes, so
// the 15s goal watch costs one request a tick. all or nothing: a day that failed would read as
// "no such match". returns null on any failure — never throws.
export async function fetchWorldCup(): Promise<WcData | null> {
  const now = Date.now()
  const want = [-1, 0, 1, 2].map((d) => etDay(now + d * 86_400_000))
  for (const d of days.keys()) if (!want.includes(d)) days.delete(d)
  const got = await Promise.all(want.map(async (d) => {
    const seen = days.get(d)
    if (seen && now - seen.at < IDLE_TTL_MS && !liveish(seen.matches)) return seen.matches
    const matches = await board(d)
    if (matches) days.set(d, { at: now, matches })
    return matches
  }))
  if (got.some((g) => !g)) return null
  const data: WcData = { fetchedAt: new Date(now).toISOString(), matches: got.flatMap((g) => g!) }
  mem = data
  memLoaded = true
  try {
    writeFileSync(CACHE_PATH, JSON.stringify(data, null, 2))
  } catch (e) {
    log(`worldcup: cache write failed: ${e}`)
  }
  return data
}

// one whole tournament (~100 matches, 95KB on the wire), read only when an ask names the world cup
const cups = new Map<number, { at: number; matches: WcMatch[] }>()

async function refreshCup(year: number): Promise<void> {
  const seen = cups.get(year)
  const over = seen?.matches.some((m) => m.stage === 'final' && m.state === 'post')
  if (seen && Date.now() - seen.at < (over ? CUP_TTL_MS : CUP_LIVE_TTL_MS)) return
  const matches = await board(`${year}&limit=${CUP_MATCHES}`, CUP_MATCHES)
  if (!matches?.length) return // keep what we had: a finished result can't go stale
  if (cups.size >= 4 && !cups.has(year)) cups.delete(cups.keys().next().value!)
  cups.set(year, { at: Date.now(), matches })
}

/** test seam */
export function __resetWorldCupForTest(): void { days.clear(); cups.clear(); mem = null; memLoaded = true }

let inflight: Promise<unknown> | null = null

// awaited in doAiCall before context build so a score answer reflects the pitch, not
// a stale cache. TTL 60s while a match is live (or a scheduled kickoff has passed),
// 10min otherwise; concurrent callers share one request. never throws.
export async function refreshWorldCupIfNeeded(query = ''): Promise<void> {
  const year = /\bworld\s*cup\b/i.test(query) ? cupYear(query) : null
  await Promise.all([refreshWindow(), year ? refreshCup(year) : null])
}

async function refreshWindow(): Promise<void> {
  const data = getCache()
  if (data) {
    const age = Date.now() - new Date(data.fetchedAt).getTime()
    if (age < (liveish(data.matches) ? LIVE_TTL_MS : IDLE_TTL_MS)) return
  }
  if (!inflight) inflight = fetchWorldCup().finally(() => { inflight = null })
  await inflight
}

// --- format ---

const PT_DAY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' })
const PT_TIME = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })

function ageStr(ms: number): string {
  return ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))}s ago` : `${Math.round(ms / 60_000)}m ago`
}

function resultTag(m: WcMatch): string {
  const [a, b] = m.teams
  if (a.shootout != null && b.shootout != null) {
    const w = a.shootout > b.shootout ? a : b
    const l = w === a ? b : a
    return `FT, ${w.name} wins ${w.shootout}-${l.shootout} on pens`
  }
  const winner = m.teams.find((t) => t.winner)
  const aet = /aet/i.test(m.detail) ? 'AET' : 'FT'
  return winner ? `${aet}, ${winner.name} won` : `${aet}, draw`
}

const STAGES: [string, string, RegExp][] = [
  ['semifinals', 'semifinal', /\bsemi/i], ['quarterfinals', 'quarterfinal', /\bquarter/i],
  ['3rd-place-match', 'third place match', /\b(?:third|3rd|bronze)\b/i],
  ['round-of-16', 'round of 16', /\bround of 16\b|\blast 16\b/i], ['round-of-32', 'round of 32', /\bround of 32\b|\blast 32\b/i],
  ['final', 'final', /\bfinals?\b/i],
]
const SCORERS_RE = /\bscor(?:ed|ers?|ing)\b|\bgoals?\b/i
const stageName = (m: WcMatch) => STAGES.find(([slug]) => slug === m.stage)?.[1] ?? (m.stage === 'group-stage' ? 'group stage' : '')

/** counted per player: given a flat list the model called a man's three goals a brace */
function scorers(goals: WcGoal[]): string {
  const by = new Map<string, WcGoal[]>()
  for (const g of goals) by.set(`${g.scorer}|${g.team}|${g.ownGoal}`, [...(by.get(`${g.scorer}|${g.team}|${g.ownGoal}`) ?? []), g])
  return [...by.values()].map((gs) => `${gs[0].scorer} ${gs.length} for ${gs[0].team}${gs[0].ownGoal ? ' (own goal)' : ''} (${gs.map((g) => `${g.minute}${g.penalty ? ' pen' : ''}`).join(', ')})`).join('; ')
}

/** "Canada: played 5, won 2, drew 1, lost 2, last match in the round of 16". a shootout win is a win */
function record(name: string, ms: WcMatch[]): string {
  const done = ms.filter((m) => m.state === 'post')
  if (!done.length) return ''
  const won = done.filter((m) => m.teams.find((t) => t.name === name)?.winner).length
  const lost = done.filter((m) => m.teams.find((t) => t.name !== name)?.winner).length
  return `${name}: played ${done.length}, won ${won}, drew ${done.length - won - lost}, lost ${lost}, last match in the ${stageName(done[done.length - 1])}\n`
}

function matchLine(m: WcMatch, age: number, detail = false): string {
  const [a, b] = m.teams
  const day = PT_DAY.format(new Date(m.date))
  if (m.state === 'pre') return `${a.name} vs ${b.name} — kicks off ${PT_TIME.format(new Date(m.date))} PT`
  if (m.state === 'in') {
    const stale = age > LIVE_TRUST_MS ? `, as of ${ageStr(age)} — score has likely moved, say so` : ''
    return `${day}: ${a.name} ${a.score}-${b.score} ${b.name} (LIVE ${m.detail}${stale})`
  }
  // scorers only when they add up to the score: a half-filled list would credit the wrong man
  const goals = m.goals ?? []
  const who = detail && goals.length && goals.length === a.score + b.score && goals.every((g) => g.scorer && g.minute)
    ? `; goals: ${scorers(goals)}` : ''
  return `${day}: ${a.name} ${a.score}-${b.score} ${b.name} (${resultTag(m)}${who})`
}

// chat's names for teams ESPN prints another way
const TEAM_ALIAS: [RegExp, string][] = [
  [/\b(?:usmnt|america|united states)\b/gi, 'USA'], [/\bUS\b/g, 'USA'], [/\bturkey\b/gi, 'Türkiye'], [/\bholland\b/gi, 'Netherlands'], [/\bbosnia\b/gi, 'Bosnia-Herz'],
  [/\b(?:korea|south korea)\b/gi, 'South Korea'], [/\bczech republic\b/gi, 'Czechia'], [/\bcote d'?ivoire\b/gi, 'Ivory Coast'],
]

/** a tournament's matches an ask is about, with the whole field named so "how did italy do" has an answer */
function cupLine(query: string, year: number, age: number): string {
  const seen = cups.get(year)
  if (!seen) return ''
  const live = new Map((age < LIVE_TRUST_MS ? getCache()!.matches : []).map((m) => [`${m.date}${m.teams[0].name}`, m]))
  const all = seen.matches.map((m) => live.get(`${m.date}${m.teams[0].name}`) ?? m)
  const q = TEAM_ALIAS.reduce((x, [re, to]) => x.replace(re, to), query)
  const names = (t: WcTeam) => [t.name, t.short].some((n) => n.length >= 3 && new RegExp(`(?<![\\p{L}])${escapeRe(n)}(?![\\p{L}])`, 'iu').test(q))
  const both = all.filter((m) => m.teams.every(names))
  const one = both.length ? both : all.filter((m) => m.teams.some(names))
  const stage = STAGES.find(([, , re]) => re.test(query))?.[0]
  const inStage = (ms: WcMatch[]) => (stage ? ms.filter((m) => m.stage === stage) : [])
  const picked = inStage(one).length ? inStage(one) : one.length ? one : inStage(all).length ? inStage(all)
    : all.filter((m) => /final|3rd/.test(m.stage ?? '') && m.stage !== 'quarterfinals')
  // before the last rounds are drawn a plain ask means what is on now: the window answers that
  if (!picked.some((m) => m.state !== 'pre') && !one.length && live.size) return ''
  const shown = picked.slice(-MAX_LINES)
  const named = both.length || stage ? [] : [...new Set(one.flatMap((m) => m.teams.filter(names).map((t) => t.name)))]
  const records = named.map((n) => record(n, one.filter((m) => m.teams.some((t) => t.name === n)))).join('')
  const field = [...new Set(all.flatMap((m) => m.teams.map((t) => t.short)))].filter((n) => !/winner|loser|place|tbd/i.test(n))
  const final = all.find((m) => m.stage === 'final' && m.state === 'post')
  const over = all.every((m) => m.state === 'post')
  const champ = final?.teams.find((t) => t.winner)?.name
  return `\nFIFA World Cup ${year} (REAL, from ESPN; men's tournament${champ ? `, over: ${champ} are the champions` : over ? ', over' : ', not finished yet'} — answer from THIS ONLY, scores as written; a match not listed is one you don't have, say so, NEVER invent a score. who scored, when, or how it went: only if it's written here, otherwise leave it out. times are PT):\n${records}${shown.map((m) => `${stageName(m) ? `${stageName(m)}, ` : ''}${matchLine(m, age, SCORERS_RE.test(query))}`).join('\n')}\nTeams that played in it: ${field.join(', ')}.`
}

const NEXT_CUP_RE = /\b(?:next|upcoming|future|2030|2034) (?:fifa |men'?s )?world cup(?! (?:game|match))/i

/** "when is the next world cup" goes to web search, and this keeps it from finding the one just played */
export function nextCupLine(query: string, now = Date.now()): string {
  if (!NEXT_CUP_RE.test(query) || OTHER_CUP_RE.test(query)) return ''
  const latest = cupYear('world cup', now)!
  const d = new Date(now)
  if (d.getUTCFullYear() === latest && d.getUTCMonth() < 7) return ''
  return `\nThe ${latest} men's World Cup is over. The next one is in ${latest + 4}: that is the one asked about, search for it by that year.\n`
}

// the injected context section — '' unless the query is world-cup-shaped and the
// cache is usable. the instruction rides inside the line (like patchLine) so the
// system prompt stays untouched and under its size guard.
export function getWorldCupLine(query: string, now = Date.now()): string {
  if (!isWorldCupQuery(query)) return ''
  const data = getCache()
  const age = data ? now - new Date(data.fetchedAt).getTime() : Infinity
  const year = /\bworld\s*cup\b/i.test(query) ? cupYear(query, now) : null
  const cup = year ? cupLine(query, year, age) : ''
  if (cup) return cup
  if (year && year !== cupYear('world cup', now)) return '' // an older cup we couldn't read: today's matches don't answer it
  if (!data || data.matches.length === 0 || !Number.isFinite(age) || age > HARD_STALE_MS) return ''
  // live first, then newest results and what's next
  const rank = { in: 0, post: 1, pre: 2 }
  const q = [...data.matches].sort((a, b) => rank[a.state] - rank[b.state]).slice(0, MAX_LINES)
  return `\nFIFA World Cup scoreboard (REAL, from ESPN as of ${ageStr(age)} — answer soccer/world cup questions from THIS ONLY; a match or team not listed here is one you don't have data on, say so, NEVER invent scores or fixtures. times are PT):\n${q.map((m) => matchLine(m, age)).join('\n')}`
}
