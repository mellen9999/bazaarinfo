import { existsSync, readFileSync } from 'fs'
import { resolve } from 'path'
import { log } from './log'
import { STOP_WORDS, ENTITY_SKIP, COMMON_WORDS } from './ai-query'
import { writeAtomic } from './fs-util'
import { fetchPoe2Wiki, type Poe2Card, type Poe2Kind } from './poe2-wiki'
import { getPoe2PricesLine, isPoe2EconIntent } from './poe2-prices'

// Path of Exile 2 grounding — 1.0 launched 2026-12-11 and kripp (a famous PoE streamer)
// plays it, so chat asks about uniques, gems, ascendancies and prices constantly. the
// model's memory of PoE2 is early-access vintage at best: the 1.0 patch is newer than it
// is, so a confident answer about a unique or an ascendancy is a coin flip. the same
// failure guildrun.ts exists for, and the same fix: real data in the prompt.
//
// sources (docs/poe2.md): poe2wiki cargo API for entities (poe2-wiki.ts), poe.ninja for
// prices (poe2-prices.ts). the wiki lags brand-new content by days, so the context says so
// and a MISS adds no section at all — an unmatched poe2 ask stays eligible for web search
// (ai-search-gate.ts) instead of being told "you have the data, nothing matched".
//
// fail-soft like every live source: every export returns ''/[] on failure, a stale disk
// cache beats nothing, and an upstream outage can never crash the bot or invent a card.

const CACHE_PATH = resolve(import.meta.dir, '../../../cache/poe2.json')
const TTL_MS = 6 * 60 * 60 * 1000 // launch week: hotfixes + the wiki filling in new content outrun a daily pull
const RETRY_MS = 10 * 60 * 1000 // a failed refresh retries soon, not tomorrow
const MAX_MATCHES = 3 // a unique's block is dense; three is already a full prompt section
const CONTEXT_CAP = 1500

export type { Poe2Card, Poe2Kind }

interface Poe2Cache {
  fetchedAt: number
  version: string
  cards: Poe2Card[]
}

let cache: Poe2Cache | null = null
let refreshing: Promise<void> | null = null
let nextAttempt = 0

// --- routing ---

// names the game. "poe" alone is deliberately NOT here: it is PoE1 as often as PoE2, and a
// PoE1 answer built from PoE2 data is wrong in a new way. during a poe2 stream the live
// category covers the bare "poe".
const POE2_NAMED = /\b(?:poe ?2|path of exile ?(?:2|ii|two))\b/i
// entities that exist ONLY in PoE2, strong enough to claim an ask with no game named. every
// ordinary-english or cross-game name is left out on purpose (invoker=dota, amazon=d2,
// titan/lich/tactician/oracle/shaman=everything, deadeye+pathfinder=poe1).
const POE2_ONLY = /\b(?:stormweaver|chronomancer|infernalist|blood mage|disciple of varashta|gemling legionnaire|smith of kitava|acolyte of chayula|abyssal lich|spirit walker|huntress|conquerors of wraeclast)\b/i

export function isPoe2Query(q: string): boolean {
  return POE2_NAMED.test(q) || POE2_ONLY.test(q)
}

/** the channel's twitch category is Path of Exile 2 — NOT plain "Path of Exile". */
export function isPoe2Category(game: string | null | undefined): boolean {
  return !!game && /path of exile\s*(?:2|ii|two)\b|\bpoe\s?2\b/i.test(game)
}

// the same intent gate guildrun/hs use, for the same reason: "poe2 is so fun" is not a unique
// item question, and a name that is also an english word only counts when something is asked
const INTENT = /\b(?:what|whats|which|how|why|explain|define|tell me about|stats?|text|effect|does|do|is|are|can|worth|best|worst|good|bad|broken|op|nerf\w*|buff\w*|strong|weak|meta|build|builds|gem|gems|skill|skills|support|unique|uniques|ascendanc\w*|class|classes|keystone|notable|passive|item|items|orb|rune|currency|mods?|drop|drops|farm|level|scales?|synerg\w*|counters?)\b|\?/i
export function isPoe2Intent(q: string): boolean {
  return INTENT.test(q)
}

// --- cache ---

function loadDisk(): void {
  if (cache || !existsSync(CACHE_PATH)) return
  try {
    const parsed = JSON.parse(readFileSync(CACHE_PATH, 'utf8'))
    if (parsed && Array.isArray(parsed.cards) && typeof parsed.fetchedAt === 'number') {
      cache = { fetchedAt: parsed.fetchedAt, version: typeof parsed.version === 'string' ? parsed.version : '', cards: parsed.cards }
      buildIndex()
    }
  } catch {
    // a corrupt cache is the same as no cache — refetch, never crash on it
  }
}

async function refresh(): Promise<void> {
  try {
    const { version, cards } = await fetchPoe2Wiki(cache?.cards ?? [])
    if (cards.length === 0) {
      log('poe2: wiki produced no cards, keeping previous cache')
      return
    }
    cache = { fetchedAt: Date.now(), version, cards }
    buildIndex()
    nextAttempt = Date.now() + TTL_MS
    await writeAtomic(CACHE_PATH, JSON.stringify(cache)).catch(() => {
      // memory cache still works; disk is only a warm-start optimisation
    })
    const by = new Map<string, number>()
    for (const c of cards) by.set(c.k, (by.get(c.k) ?? 0) + 1)
    log(`poe2: ${cards.length} cards, patch ${version || '?'} (${[...by].map(([k, n]) => `${n} ${k}`).join(', ')})`)
  } catch (e) {
    log(`poe2: refresh failed, ${cache ? `serving stale cache (${cache.cards.length} cards)` : 'no cache at all'}: ${e}`)
  }
}

/** non-blocking, same contract as refreshGuildrunIfNeeded — this turn answers from what we have. */
export function refreshPoe2IfNeeded(): void {
  loadDisk()
  const now = Date.now()
  const stale = !cache || now - cache.fetchedAt >= TTL_MS
  if (!stale || refreshing || now < nextAttempt) return
  nextAttempt = now + RETRY_MS // success stretches this to a full TTL
  refreshing = refresh()
    .catch(() => {})
    .finally(() => {
      refreshing = null
    })
}

// --- name matching ---

const norm = (s: string): string => s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()
const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '')

// names that are also ordinary chat words. "rage", "spark", "grace", "chaos" pass through
// half of what anyone types around a poe2 stream — they only count when the message asks
// something (intent), never on bare mention. the type nouns of the game are listed too.
const AMBIENT_NAMES = new Set<string>([
  ...STOP_WORDS, ...ENTITY_SKIP, ...COMMON_WORDS,
  'rage', 'spark', 'grace', 'chaos', 'divine', 'fury', 'pain', 'frenzy', 'flame', 'ice', 'frost', 'shock',
  'life', 'mana', 'spirit', 'blood', 'witch', 'monk', 'ranger', 'warrior', 'druid', 'mercenary', 'sorceress',
  'titan', 'lich', 'oracle', 'shaman', 'amazon', 'tactician', 'warbringer', 'deadeye', 'invoker', 'pathfinder',
  'orb', 'rune', 'gem', 'skill', 'support', 'unique', 'ring', 'amulet', 'belt', 'helmet', 'boots', 'gloves',
  'curse', 'mark', 'minion', 'totem', 'trap', 'wave', 'smite', 'shield', 'bow', 'wand', 'staff', 'sceptre',
])

let byName = new Map<string, Poe2Card[]>()
let bySquash = new Map<string, Poe2Card[]>()

function add(map: Map<string, Poe2Card[]>, key: string, card: Poe2Card): void {
  const list = map.get(key)
  if (list) list.push(card)
  else map.set(key, [card])
}

// support gems come as "Mark for Death I/II/III" — chat says "mark for death"
const TIER_SUFFIX = / (?:i{1,3}|iv|v)$/

function buildIndex(): void {
  byName = new Map()
  bySquash = new Map()
  for (const card of cache?.cards ?? []) {
    const full = norm(card.n)
    if (!full) continue
    const names = new Set([full])
    if (card.k === 'support' && TIER_SUFFIX.test(full)) names.add(full.replace(TIER_SUFFIX, ''))
    for (const n of names) {
      add(byName, n, card)
      add(bySquash, n.replace(/ /g, ''), card)
    }
  }
}

function ensureIndex(): void {
  if (!byName.size) buildIndex()
}

// a more specific kind first: an ascendancy or class answers "stormweaver"/"witch" before
// a gem or notable that happens to share the word; then longer names
const KIND_RANK: Record<Poe2Kind, number> = {
  ascendancy: 0, class: 1, unique: 2, keystone: 3, gem: 4, meta: 5, support: 6, notable: 7, currency: 8,
}
function rank(a: Poe2Card, b: Poe2Card): number {
  return KIND_RANK[a.k] - KIND_RANK[b.k] || b.n.length - a.n.length
}

/**
 * Cards named in a query: the full name as a whole-word run, or a spacing-insensitive
 * single token of 6+ letters. Ambient-word names need `intent`. A name wholly inside a
 * longer matched name ("Spark" inside "Spark of Nova") is dropped. Pre: the caller already
 * decided the query is poe2-shaped — this never decides that.
 */
export function findPoe2Cards(query: string, intent: boolean): Poe2Card[] {
  loadDisk()
  ensureIndex()
  if (!byName.size) return []
  const n = norm(query)
  if (!n) return []
  const hits = new Map<string, Poe2Card>()
  const take = (cards: Poe2Card[] | undefined) => {
    for (const c of cards ?? []) {
      if (!intent && AMBIENT_NAMES.has(norm(c.n))) continue
      hits.set(`${c.k}|${c.n}`, c)
    }
  }
  const padded = ` ${n} `
  for (const [name, cards] of byName) {
    if (padded.includes(` ${name} `)) take(cards)
  }
  for (const t of n.split(' ')) {
    if (t.length >= 6) take(bySquash.get(t))
  }
  const all = [...hits.values()]
  return all
    .filter((c) => !all.some((o) => o !== c && o.n.length > c.n.length && norm(o.n).includes(norm(c.n))))
    .sort(rank)
    .slice(0, MAX_MATCHES)
}

/**
 * Exact-name lookup for the deterministic !b path: fires only when the WHOLE query is a
 * card's name ("!b headhunter") so a name answers free and instant, and every real
 * question ("is headhunter good") still goes to the AI with grounding.
 */
export function poe2ExactCard(query: string): Poe2Card | undefined {
  loadDisk()
  ensureIndex()
  const hits = byName.get(norm(query)) ?? bySquash.get(squash(query))
  return hits ? [...hits].sort(rank)[0] : undefined
}

/** strip the game's own name from a whole-query lookup ("headhunter poe2" → "headhunter"). */
export function stripPoe2Name(q: string): string {
  return q.replace(/\b(?:in\s+)?(?:poe ?2|path of exile ?(?:2|ii|two))\b/gi, '').replace(/[?!.]+$/, '').replace(/\s+/g, ' ').trim()
}

// --- context ---

const KIND_LABEL: Record<Poe2Kind, string> = {
  unique: 'unique', gem: 'skill gem', support: 'support gem', meta: 'meta gem', ascendancy: 'ascendancy',
  class: 'class', keystone: 'keystone', notable: 'ascendancy notable', currency: 'currency item',
}

export function describePoe2Card(c: Poe2Card): string {
  const bits: string[] = []
  if (c.k === 'unique' && c.b) bits.push(c.b)
  if (c.k === 'unique' && c.r && c.r !== '0') bits.push(`req lvl ${c.r}`)
  if (c.k === 'ascendancy' && c.b) bits.push(`${c.b} ascendancy`)
  if (c.k === 'notable' && c.b) bits.push(c.b)
  if ((c.k === 'gem' || c.k === 'support' || c.k === 'meta') && c.b) bits.push(c.b)
  if (c.t) bits.push(c.t)
  const head = `${c.n} — poe2 ${KIND_LABEL[c.k]}${bits.length ? `, ${bits.join(', ')}` : ''}`
  const body = c.x ? `: ${c.x}` : ''
  const lore = c.l ? ` Lore: "${c.l}"` : ''
  return `${head}${body}${lore}`
}

export interface Poe2Ctx {
  /** the entity section ('' when nothing matched) */
  text: string
  /** the live prices line ('' unless this is an econ ask and the market has data) */
  prices: string
  /** true only when real data went into the prompt — what licenses the stat guards to relax */
  grounded: boolean
}

/**
 * Grounding for a poe2-shaped ask. Both parts are '' on a miss: no "data loaded but
 * nothing matched" line like guildrun's, because a poe2 ask we could not resolve should be
 * answered by a web search, and any section would tell the search gate it is grounded.
 */
export function poe2Context(query: string): Poe2Ctx {
  loadDisk()
  ensureIndex()
  const prices = isPoe2EconIntent(query) ? getPoe2PricesLine(query) : ''
  let text = ''
  const cards = findPoe2Cards(query, isPoe2Intent(query))
  if (cards.length) {
    const head = `PoE2 data (poe2wiki${cache?.version ? `, patch ${cache.version}` : ''}; relay it, never invent stats or effects; the wiki lags new 1.0 content, so absent is not nonexistent; (a-b) = roll range):`
    text = `${head}\n${cards.map(describePoe2Card).join('\n')}`.slice(0, CONTEXT_CAP)
  }
  return { text, prices, grounded: !!(text || prices) }
}

/** test seam — load a card set without touching the network or disk */
export function __setPoe2Cards(cards: Poe2Card[], version = '1.0.0'): void {
  cache = { fetchedAt: Date.now(), version, cards }
  nextAttempt = Date.now() + TTL_MS
  buildIndex()
}
