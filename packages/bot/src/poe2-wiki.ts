import { log } from './log'

// poe2wiki (poe2wiki.net) cargo API → trimmed PoE2 cards. the wiki is the one keyless,
// current source with the whole game in structured tables (see docs/poe2.md). everything
// here is either pure (clean / extract — tested on fixtures, never the network) or one
// sequential, polite fetch pipeline.
//
// wiki text is untrusted input that ends up inside an LLM prompt: it arrives as wikitext
// plus entity-escaped html (tables, <br>, <hr>), so cleanWikiText strips ALL of it down to
// one line of plain text and caps the length. nothing from the wiki can carry markup, a
// newline, or a block that looks like a prompt section.

const API = 'https://www.poe2wiki.net/w/api.php'
const UA = 'bazaarinfo-bot'
const FETCH_TIMEOUT_MS = 30_000
const PAGE = 500 // cargo's max rows per query
const MAX_PAGES = 20 // a runaway pagination loop must end
const GAP_MS = 350 // sequential + a small pause: this is someone else's wiki

export type Poe2Kind = 'unique' | 'gem' | 'support' | 'meta' | 'ascendancy' | 'class' | 'keystone' | 'notable' | 'currency' | 'keyword'

/** trimmed record. short keys — the cache is written to disk on every refresh. */
export interface Poe2Card {
  n: string // name
  k: Poe2Kind
  b?: string // unique: "Belt (Heavy Belt)"; gem: attribute; ascendancy: character class; notable: its ascendancy
  x?: string // effect / description text
  r?: string // unique: required level
  t?: string // gem: tags
  l?: string // unique: flavour text (wit fodder, short)
  // keyword: n = the term ("Ignite"), x = its in-game definition
}

const BODY_CAP = 330
const LORE_CAP = 90
const GEM_CAP = 260

// --- text cleaning (pure) ---

/** lowercase, apostrophes gone, everything else non-alphanumeric → one space: the matching form of a name or query. */
export const norm = (s: string): string => s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', minus: '-',
}

function decodeEntities(s: string): string {
  // one pass: a decoded "&amp;lt;" must not be decoded a second time
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, dec, hex, name) => {
    try {
      if (dec) return String.fromCodePoint(Number(dec))
      if (hex) return String.fromCodePoint(parseInt(hex, 16))
    } catch {
      return ' '
    }
    return NAMED[String(name).toLowerCase()] ?? m
  })
}

const BLOCK_END = /<\/(?:tr|th|li|p|div|dd|dt|h\d)\s*>/gi
const BREAKS = /<(?:br|hr)\b[^>]*>/gi
const KNOWN_TAG = /<\/?(?:table|tbody|thead|tr|td|th|span|div|p|b|i|em|strong|a|ul|ol|li|small|big|sup|sub|u|s|code|abbr|font|center|nowiki|ref|noinclude|includeonly|poem|dl|dd|dt|img|h\d)\b[^<>]*>/gi

/**
 * wikitext + escaped html → one line of plain text, '' when nothing readable is left.
 * `[[Link|Label]]`→Label, `[[Rare]]`→Rare, br/hr/table rows → "; ", entities decoded,
 * `''italics''` stripped, `{{templates}}` dropped, whitespace collapsed, length capped on
 * a word boundary. `sep` joins lines: "; " between mods, " " for prose (flavour text).
 */
export function cleanWikiText(raw: unknown, cap = BODY_CAP, sep = '; '): string {
  if (typeof raw !== 'string') return ''
  let s = decodeEntities(raw)
  s = s.replace(BREAKS, sep).replace(BLOCK_END, sep).replace(KNOWN_TAG, ' ')
  // an angle-bracketed phrase that is not real markup ("<2 random radius jewel modifiers>")
  // is the game's own placeholder: keep the words, lose the brackets
  s = s.replace(/<([^<>\n]{1,100})>/g, '($1)').replace(/[<>]/g, ' ')
  for (let i = 0; i < 2; i++) s = s.replace(/\{\{[^{}]*\}\}/g, ' ')
  s = s.replace(/\[\[(?:File|Image|Category):[^\]]*\]\]/gi, ' ')
  s = s.replace(/\[\[([^\[\]|]*)\|([^\[\]]*)\]\]/g, '$2').replace(/\[\[([^\[\]]*)\]\]/g, '$1')
  s = s.replace(/\[https?:\/\/\S+\s+([^\]]*)\]/g, '$1').replace(/\[https?:\/\/\S+\]/g, ' ')
  s = s.replace(/'{2,}/g, '')
  s = s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/g, ' ')
  s = s.replace(/\s+/g, ' ').replace(/(?:\s*;\s*){2,}/g, '; ').replace(/^[\s;]+|[\s;]+$/g, '')
  if (s.length > cap) {
    const cut = s.slice(0, cap)
    const sp = cut.lastIndexOf(' ')
    s = `${(sp > cap * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s;,]+$/, '')}…`
  }
  return s
}

// --- extraction (pure) ---

export type Row = Record<string, unknown>

/** cargo returns multi-word field names with spaces ("explicit stat text"); take either. */
const get = (r: Row, k: string): string | undefined => {
  const v = r[k] ?? r[k.replace(/_/g, ' ')]
  return typeof v === 'string' && v !== '' ? v : undefined
}
const name = (r: Row): string => cleanWikiText(get(r, 'name'), 80)

export function extractUniques(rows: Row[]): Poe2Card[] {
  const seen = new Set<string>()
  const out: Poe2Card[] = []
  for (const r of rows) {
    const n = name(r)
    if (!n || seen.has(n)) continue
    seen.add(n)
    const cls = cleanWikiText(get(r, 'class'), 40)
    const base = cleanWikiText(get(r, 'base_item'), 40)
    const imp = cleanWikiText(get(r, 'implicit_stat_text'), 160)
    const exp = cleanWikiText(get(r, 'explicit_stat_text'), BODY_CAP)
    const x = [imp && `implicit ${imp}`, exp].filter(Boolean).join(' | ')
    out.push({
      n, k: 'unique',
      b: cls ? (base ? `${cls} (${base})` : cls) : base || undefined,
      r: get(r, 'required_level')?.replace(/\D/g, '') || undefined,
      x: x.length > BODY_CAP + 80 ? `${x.slice(0, BODY_CAP + 80).replace(/[\s;|,]+\S*$/, '')}…` : x || undefined,
      l: cleanWikiText(get(r, 'flavour_text'), LORE_CAP, ' ').replace(/["“”]/g, '') || undefined,
    })
  }
  return out
}

/**
 * skill / support / meta gems. the wiki lists a gem once per skill_gems row — Spark appears
 * as tier 1 (the real gem) and tier 0 (the trigger-granted copy), so one card per name,
 * keeping the highest tier.
 */
export function extractGems(rows: Row[]): Poe2Card[] {
  const best = new Map<string, { tier: number; card: Poe2Card }>()
  for (const r of rows) {
    const n = name(r)
    if (!n) continue
    const cls = get(r, 'class')
    const k: Poe2Kind = cls === 'Support Gem' ? 'support' : cls === 'Meta Skill Gem' ? 'meta' : 'gem'
    const tier = Number(get(r, 'gem_tier')) || 0
    const prev = best.get(n)
    if (prev && prev.tier >= tier) continue
    best.set(n, {
      tier,
      card: {
        n, k,
        b: cleanWikiText(get(r, 'primary_attribute'), 20) || undefined,
        t: cleanWikiText(get(r, 'gem_tags'), 80).replace(/,\s*/g, ', ') || undefined,
        x: cleanWikiText(get(r, 'gem_description'), GEM_CAP) || undefined,
      },
    })
  }
  return [...best.values()].map((v) => v.card)
}

// passive ids carry the internal class: "AscendancySorceress1Notable3" → Sorceress; the
// "Alt" prefix (AltWitch1) is a Witch ascendancy too
const ASC_ID = /^Ascendancy(?:Alt)?([A-Za-z]+?)\d/

/**
 * keystones, ascendancy notables, and — derived, not fetched — one card per ascendancy and
 * per character class. the ascendancy_classes table only has internal names ("Druid1");
 * the display names and the class link live on the passives themselves.
 */
export function extractPassives(rows: Row[]): Poe2Card[] {
  const out: Poe2Card[] = []
  const ascByClass = new Map<string, Map<string, string[]>>() // class → ascendancy → notables
  const seen = new Set<string>()
  for (const r of rows) {
    const n = name(r)
    if (!n) continue
    const asc = cleanWikiText(get(r, 'ascendancy_class'), 60)
    const x = cleanWikiText(get(r, 'stat_text'), BODY_CAP)
    const notable = get(r, 'is_notable') === '1'
    if (asc && !asc.startsWith('[')) {
      const cls = ASC_ID.exec(get(r, 'id') ?? '')?.[1]
      if (cls) {
        const byAsc = ascByClass.get(cls) ?? new Map<string, string[]>()
        const list = byAsc.get(asc) ?? []
        if (notable) list.push(n)
        byAsc.set(asc, list)
        ascByClass.set(cls, byAsc)
      }
      if (notable && x && !seen.has(`n|${n}`)) {
        seen.add(`n|${n}`)
        out.push({ n, k: 'notable', b: asc, x })
      }
    } else if (get(r, 'is_keystone') === '1' && x && !seen.has(`k|${n}`)) {
      seen.add(`k|${n}`)
      out.push({ n, k: 'keystone', x })
    }
  }
  for (const [cls, byAsc] of ascByClass) {
    out.push({ n: cls, k: 'class', x: `ascendancies: ${[...byAsc.keys()].join(', ')}` })
    for (const [asc, notables] of byAsc) {
      out.push({ n: asc, k: 'ascendancy', b: cls, x: notables.length ? `notables: ${notables.join(', ')}` : undefined })
    }
  }
  return out
}

/** currency, essences, omens… — description only; live prices come from poe.ninja. */
export function extractCurrency(rows: Row[]): Poe2Card[] {
  const best = new Map<string, Poe2Card>()
  for (const r of rows) {
    const n = name(r)
    const x = cleanWikiText(get(r, 'description'), GEM_CAP)
    if (!n || !x || best.has(n)) continue
    best.set(n, { n, k: 'currency', x })
  }
  return [...best.values()]
}

// --- keyword glossary (pure) ---

const KW_CAP = 300

/**
 * the game's own keyword text → one plain line. markup is `[Ailments|Ailment]` (label after
 * the bar), `[Cold]` (the word itself), `\r\n` paragraph breaks. whole sentences are kept
 * up to the cap — a definition cut mid-sentence reads as broken in chat; a single sentence
 * longer than the cap is cut on a word boundary. '' when nothing readable is left, or when
 * raw game markup survives (rune items ship `<<Id>><rgb(..)>{text}`): those are item text,
 * not a mechanic definition.
 */
export function cleanKeywordText(raw: unknown, cap = KW_CAP): string {
  if (typeof raw !== 'string') return ''
  const s = raw.replace(/\[(?:[^\[\]|]*\|)?([^\[\]]*)\]/g, '$1')
  if (/[<>{}\[\]]/.test(s)) return ''
  const flat = cleanWikiText(s, 100_000, ' ')
  if (flat.length <= cap) return flat
  let out = ''
  for (const sentence of flat.split(/(?<=[.!?])\s+(?=[A-Z0-9])/)) {
    const next = out ? `${out} ${sentence}` : sentence
    if (next.length > cap) break
    out = next
  }
  return out || cleanWikiText(flat, cap, ' ')
}

/**
 * RePoE keywords.min.json (`{ key: { term, definition } }`) → keyword cards. empty entries
 * are skipped (261 of the 1030 have no text). a term two entries share with different text
 * ("Arcane Surge" the buff vs the gem) is dropped entirely: an ambiguous definition printed
 * confidently is worse than none.
 */
export function extractKeywords(data: unknown): Poe2Card[] {
  if (!data || typeof data !== 'object') return []
  const byTerm = new Map<string, Poe2Card | null>()
  for (const v of Object.values(data as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue
    const e = v as { term?: unknown; definition?: unknown }
    const n = cleanWikiText(e.term, 60, ' ')
    const x = cleanKeywordText(e.definition)
    if (!n || !x) continue
    const key = n.toLowerCase()
    const prev = byTerm.get(key)
    if (prev === undefined) byTerm.set(key, { n, k: 'keyword', x })
    else if (prev && prev.x !== x) byTerm.set(key, null)
  }
  return [...byTerm.values()].filter((c): c is Poe2Card => !!c)
}

/** "RePoE - PoE2 version 0.5.5.10" out of the index page's <title>; '' when it is not there. */
export function parseRepoeVersion(html: unknown): string {
  if (typeof html !== 'string') return ''
  return /<title>[^<]*?PoE2 version ([0-9][0-9.]{0,20})\s*<\/title>/i.exec(html)?.[1] ?? ''
}

// --- fetch pipeline ---

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function cargoPage(params: Record<string, string>): Promise<Row[]> {
  const url = new URL(API)
  for (const [k, v] of Object.entries({ format: 'json', action: 'cargoquery', ...params })) url.searchParams.set(k, v)
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = await res.json() as { cargoquery?: { title?: Row }[]; error?: { info?: string } }
  if (body.error) throw new Error(`cargo: ${String(body.error.info).slice(0, 120)}`)
  if (!Array.isArray(body.cargoquery)) throw new Error('cargo: unexpected shape')
  return body.cargoquery.map((e) => e.title ?? {})
}

/** every row of a query, paged. `order_by` must be stable or pages can skip/duplicate rows. */
async function cargoAll(params: Record<string, string>): Promise<Row[]> {
  const rows: Row[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    if (page) await sleep(GAP_MS)
    const got = await cargoPage({ ...params, limit: String(PAGE), offset: String(rows.length) })
    rows.push(...got)
    if (got.length < PAGE) break
  }
  return rows
}

const LIVE = 'is_in_game=1 AND removal_version IS NULL'

async function fetchVersion(): Promise<string> {
  // newest release already out — a future-dated row (announced patch) is not "current"
  const day = new Date().toISOString().slice(0, 10)
  const rows = await cargoPage({
    tables: 'versions', fields: 'version,release_date',
    where: `release_date<="${day} 23:59:59"`, order_by: 'release_date DESC', limit: '1',
  })
  return get(rows[0] ?? {}, 'version') ?? ''
}

const gemQuery = (classes: string[]) => ({
  tables: 'items,skill_gems',
  join_on: 'items._pageID=skill_gems._pageID',
  fields: 'items.name,items.class,skill_gems.gem_tags,skill_gems.gem_description,skill_gems.gem_tier,skill_gems.primary_attribute',
  where: `items.class IN (${classes.map((c) => `"${c}"`).join(',')}) AND items.is_in_game=1 AND items.removal_version IS NULL`,
  order_by: 'items._pageID',
})

interface Part {
  kinds: Poe2Kind[]
  run: () => Promise<Poe2Card[]>
}

const PARTS: Part[] = [
  {
    kinds: ['unique'],
    run: async () => extractUniques(await cargoAll({
      tables: 'items',
      fields: 'name,class,base_item,required_level,explicit_stat_text,implicit_stat_text,flavour_text',
      where: `rarity="Unique" AND ${LIVE}`,
      order_by: '_pageID,name',
    })),
  },
  {
    kinds: ['gem', 'support', 'meta'],
    run: async () => extractGems(await cargoAll(gemQuery(['Skill Gem', 'Support Gem', 'Meta Skill Gem']))),
  },
  {
    kinds: ['ascendancy', 'class', 'keystone', 'notable'],
    run: async () => extractPassives(await cargoAll({
      tables: 'passive_skills',
      fields: 'id,name,ascendancy_class,is_keystone,is_notable,stat_text',
      where: 'is_in_game=1 AND (is_keystone=1 OR ascendancy_class IS NOT NULL)',
      order_by: 'int_id',
    })),
  },
  {
    kinds: ['currency'],
    run: async () => extractCurrency(await cargoAll({
      tables: 'items',
      fields: 'name,class,description',
      where: `class IN ("Currency Item","Omen") AND ${LIVE}`,
      order_by: '_pageID,name',
    })),
  },
]

const REPOE = 'https://repoe-fork.github.io/poe2/'

/**
 * the keyword glossary, fetched independently of the wiki: the caller keeps its previous
 * keyword cards when this throws. the version label is a cheap extra read of the index
 * page and never fails the pull. NB: RePoE tracks the game's data files and can lag the
 * live patch (it said 0.5.5.10 on 1.0.0 launch day), hence the label.
 */
export async function fetchPoe2Keywords(): Promise<{ version: string; cards: Poe2Card[] }> {
  const res = await fetch(`${REPOE}keywords.min.json`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`keywords HTTP ${res.status}`)
  const cards = extractKeywords(await res.json())
  if (cards.length === 0) throw new Error('keywords: zero usable entries')
  let version = ''
  try {
    const idx = await fetch(REPOE, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (idx.ok) version = parseRepoeVersion((await idx.text()).slice(0, 4000))
  } catch (e) {
    log(`poe2: repoe version lookup failed: ${e}`)
  }
  return { version, cards }
}

/**
 * Pull every part, sequentially. A part that fails keeps the previous cache's cards of
 * its kinds (stale beats nothing) and is logged loudly; only a refresh that ends with no
 * cards at all throws. `prev` is the last good card set.
 */
export async function fetchPoe2Wiki(prev: Poe2Card[] = []): Promise<{ version: string; cards: Poe2Card[] }> {
  const cards: Poe2Card[] = []
  let ok = 0
  let version = ''
  try {
    version = await fetchVersion()
  } catch (e) {
    log(`poe2: version lookup failed: ${e}`)
  }
  for (const part of PARTS) {
    await sleep(GAP_MS)
    try {
      const got = await part.run()
      if (got.length === 0) throw new Error('zero rows')
      cards.push(...got)
      ok++
    } catch (e) {
      const kept = prev.filter((c) => part.kinds.includes(c.k))
      log(`poe2: ${part.kinds.join('/')} fetch failed (${e}), keeping ${kept.length} cached cards`)
      cards.push(...kept)
    }
  }
  if (ok === 0) throw new Error('every wiki part failed')
  return { version, cards }
}
