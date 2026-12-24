import { OTHER_GAME_RE } from './ai-query'
import { buildSets, type MtgSet } from './mtg-sets'

// the one place that talks to scryfall (free, keyless). their hard limits: 2 requests a second on
// the card endpoints, a lockout after a 429, and prices that only change once a day, so hits are
// kept 24h and a 429 stops every request for a minute. never throws: a failure is 'error'.
const API = 'https://api.scryfall.com'
const HEADERS = { 'User-Agent': 'bazaarinfo-bot/1.0', Accept: 'application/json;q=0.9,*/*;q=0.8' }
export const CARD_GAP_MS = 500
const BLOCK_MS = 60_000
const DAY = 24 * 60 * 60_000
const MISS_TTL = 10 * 60_000
const SETS_RETRY_MS = 60_000
const CACHE_MAX = 300

export type MtgCard = {
  name: string; altName: string; set: string; code: string; number: string; rarity: string; year: string; type: string
  mana: string; stats: string; text: string; artist: string; legal: string[]; token: boolean
  usd: string | null; foil: string | null; etched: string | null
}
export type MtgPrinting = { set: string; year: string }
export type Budget = { f: typeof fetch; signal: AbortSignal; until: number; left: number }

const cache = new Map<string, { at: number; value: unknown }>()
let nextAt = 0
let blockedUntil = 0
let sets: MtgSet[] = []
let setsAt = 0
let setsTriedAt = 0

/** test seam: forget everything; `preset` stands in for scryfall's set list */
export function resetMtgCache(preset: { code: string; name: string }[] = []) {
  cache.clear()
  nextAt = blockedUntil = setsTriedAt = 0
  sets = buildSets(preset)
  setsAt = preset.length ? Date.now() : 0
}

/** the set list as last loaded ([] before the first card ask) */
export const knownSets = (): MtgSet[] => sets

// fetched text is data: no quotes, brackets, newlines or control characters survive
const text = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/[^\p{L}\p{N} ,.'’:&/()!?+-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''
const money = (v: unknown): string | null => (typeof v === 'string' && /^\d{1,6}(?:\.\d{1,2})?$/.test(v) ? v : null)
const FORMATS = ['standard', 'pioneer', 'modern', 'legacy', 'vintage', 'commander', 'pauper']

function toCard(j: any): MtgCard | null {
  const name = text(j?.name, 80)
  if (j?.object !== 'card' || !name) return null
  const faces: any[] = Array.isArray(j.card_faces) ? j.card_faces : []
  const field = (k: string, max: number) => text(j[k] ?? faces.map((x) => x?.[k]).filter(Boolean).join(' / '), max)
  return {
    name, altName: text(j.flavor_name ?? j.printed_name, 80), set: text(j.set_name, 60), code: text(j.set, 8).toUpperCase(),
    number: text(j.collector_number, 8), rarity: text(j.rarity, 12), year: text(j.released_at, 4), type: text(j.type_line, 60),
    mana: field('mana_cost', 40).replace(/\s+/g, ''), text: field('oracle_text', 300), artist: text(j.artist, 40),
    stats: j.power != null && j.toughness != null ? text(`${j.power}/${j.toughness}`, 9) : '',
    legal: FORMATS.filter((x) => j.legalities?.[x] === 'legal' || j.legalities?.[x] === 'restricted')
      .map((x) => (j.legalities[x] === 'restricted' ? `${x} (restricted)` : x)),
    token: j.set_type === 'token' || j.layout === 'token',
    usd: money(j.prices?.usd), foil: money(j.prices?.usd_foil), etched: money(j.prices?.usd_etched),
  }
}

/** one throttled, cached GET on a card endpoint. null = scryfall has nothing (404) */
async function get<T>(key: string, path: string, parse: (j: any) => T | null, b: Budget): Promise<T | null | 'error'> {
  const seen = cache.get(key)
  if (seen && Date.now() - seen.at < (seen.value ? DAY : MISS_TTL)) return seen.value as T | null
  const now = Date.now()
  const wait = Math.max(0, nextAt - now)
  if (now < blockedUntil || b.left <= 0 || now + wait >= b.until) return 'error'
  b.left--
  nextAt = now + wait + CARD_GAP_MS
  if (wait) await new Promise((r) => setTimeout(r, wait))
  try {
    const res = await b.f(`${API}${path}`, { headers: HEADERS, signal: b.signal })
    if (res.status === 429) blockedUntil = Date.now() + BLOCK_MS
    if (!res.ok && res.status !== 404) return 'error'
    const value = res.ok ? parse(await res.json()) : null
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!)
    cache.set(key, { at: Date.now(), value })
    return value
  } catch {
    return 'error'
  }
}

const keyOf = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** the card a name points at, in one set when a code is given */
export function fetchCard(name: string, code: string | null, b: Budget): Promise<MtgCard | null | 'error'> {
  return get(`card|${keyOf(name)}|${code ?? ''}`, `/cards/named?fuzzy=${encodeURIComponent(name)}${code ? `&set=${code.toLowerCase()}` : ''}`, toCard, b)
}

/** every set an exact card name was printed in, oldest first */
export function fetchPrintings(name: string, b: Budget): Promise<MtgPrinting[] | null | 'error'> {
  const q = encodeURIComponent(`!"${name.replace(/"/g, '')}" game:paper`)
  return get(`prints|${keyOf(name)}`, `/cards/search?q=${q}&unique=prints&order=released&dir=asc`, (j) => {
    const out: MtgPrinting[] = []
    for (const c of Array.isArray(j?.data) ? j.data : []) {
      const set = text(c?.set_name, 60)
      if (set && !out.some((p) => p.set === set)) out.push({ set, year: text(c.released_at, 4) })
    }
    // a second page means the list is incomplete, and an incomplete list reads as "never printed in X"
    return out.length && !j.has_more ? out : null
  }, b)
}

/** the set list, refreshed daily. false when there is none to work with */
export async function ensureSets(b: Budget): Promise<boolean> {
  const now = Date.now()
  if (sets.length && now - setsAt < DAY) return true
  if (now < blockedUntil || now - setsTriedAt < SETS_RETRY_MS) return sets.length > 0
  setsTriedAt = now
  try {
    const res = await b.f(`${API}/sets`, { headers: HEADERS, signal: b.signal })
    if (res.status === 429) blockedUntil = Date.now() + BLOCK_MS
    const j = res.ok ? ((await res.json()) as any) : null
    const rows = (Array.isArray(j?.data) ? j.data : [])
      .filter((s: any) => s?.set_type !== 'token' && s?.set_type !== 'minigame')
      .map((s: any) => ({ code: text(s?.code, 8), name: text(s?.name, 60) }))
      .filter((s: any) => s.code && s.name)
    if (rows.length) {
      sets = buildSets(rows)
      setsAt = now
    }
  } catch {}
  return sets.length > 0
}

/** a different game is named, and nothing says this is about Magic */
export const namesOtherGame = (q: string): boolean => OTHER_GAME_RE.test(q.replace(/\blol\b/gi, ' ')) && !MTG_RE.test(q)
export const MTG_RE = /\b(?:mtg|magic(?: the gathering| cards?)|magic: the gathering|scryfall)\b/i
