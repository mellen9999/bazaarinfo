import { existsSync, readFileSync } from 'fs'
import { resolve } from 'path'
import { log } from './log'
import { writeAtomic } from './fs-util'
import { STOP_WORDS } from './ai-query'
import { norm } from './poe2-wiki'

// PoE2 patch-note grounding. "was spark nerfed in 1.0" is a question about a patch newer
// than the model: memory answers it with early-access balance, confidently wrong. so the
// official notes go in the prompt — the lines about what was asked, never the whole post.
//
// source (docs/poe2.md): GGG's own community API, the JSON behind pathofexile2.com's
// forum. a post's body is a rich-text document tree (headings, bullet lists, spoilers) —
// flattened here to one line per bullet, each remembering the headings above it.
// everything below the fetch is pure and tested on fixtures; nothing here hits the
// network from a test.
//
// fail-soft like every live source: '' on any failure, a stale disk cache beats nothing,
// and an upstream outage can never crash the bot. a MISS is '' too — no "notes loaded,
// nothing matched" line, so an unmatched ask stays eligible for web search.

const CACHE_PATH = resolve(import.meta.dir, '../../../cache/poe2-patch.json')
const API = 'https://pathofexile2.com/internal-api/community/posts?limit=5&offset=0&sort=new&tags%5B%5D=patch-notes'
const UA = 'bazaarinfo-bot'
const FETCH_TIMEOUT_MS = 30_000
const MAX_BYTES = 8 * 1024 * 1024
const TTL_MS = 60 * 60 * 1000 // launch week: GGG edits the notes in place and posts hotfixes by the hour
const RETRY_MS = 5 * 60 * 1000 // a failed refresh retries soon, not in an hour
const MAX_POSTS = 5
const MAX_LINES_PER_POST = 6000 // a runaway document must end
const STORE_CAP = 400 // per stored line
const LINE_CAP = 220 // per rendered line
const PARENT_CAP = 100 // the parent bullet a nested line is shown under
const SECTION_CAP = 1200

/** one bullet (or short paragraph). `h` = headings above it, " > "-joined; `p` = its parent bullet. */
export interface PatchLine {
  h: string
  t: string
  p?: string
}

export interface PatchPost {
  id: number
  v: string // "1.0.0", "1.0.0b hotfix 2" — from the title
  d: string // "2026-12-08" — when GGG posted it
  title: string
  lines: PatchLine[]
}

interface PatchCache {
  fetchedAt: number
  posts: PatchPost[]
}

// --- routing ---

// "what changed" shaped: a balance word, a patch word, or the version. the section only
// builds on these — "poe2 spark is so fun" must not drag a patch-note dump into the prompt.
const PATCH_INTENT = /\b(?:nerf(?:ed|s|ing)?|buff(?:ed|s|ing)?|chang(?:e|ed|es|ing)|patch(?:ed|es)?|notes?|rework(?:ed|s)?|hotfix(?:es|ed)?|updat(?:e|ed|es)|adjust(?:ed|ments?)?|balanc(?:e|ed|ing)|what'?s new|whats new)\b|\b1\.0(?:\.\d+)?[a-z]?\b/i
export function isPoe2PatchIntent(q: string): boolean {
  return PATCH_INTENT.test(q)
}

// --- document → lines (pure) ---

interface DocNode {
  type?: unknown
  text?: unknown
  attrs?: { level?: unknown }
  content?: unknown
}

const asNode = (n: unknown): DocNode | null => (n && typeof n === 'object' ? (n as DocNode) : null)
const kids = (n: DocNode): DocNode[] => (Array.isArray(n.content) ? n.content.map(asNode).filter((x): x is DocNode => !!x) : [])

/**
 * Untrusted text → one safe line: control + zero-width characters gone, whitespace
 * collapsed, angle brackets turned into look-alikes (nothing here can form a tag), capped
 * on a word boundary.
 */
export function cleanPatchText(raw: unknown, cap = STORE_CAP): string {
  if (typeof raw !== 'string') return ''
  let s = raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/g, ' ').replace(/</g, '‹').replace(/>/g, '›')
  s = s.replace(/\s+/g, ' ').trim()
  if (s.length > cap) {
    const cut = s.slice(0, cap)
    const sp = cut.lastIndexOf(' ')
    s = `${(sp > cap * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s;,:]+$/, '')}…`
  }
  return s
}

function textOf(n: DocNode, depth = 0): string {
  if (depth > 12) return ''
  if (n.type === 'text') return typeof n.text === 'string' ? n.text : ''
  if (n.type === 'hardBreak') return ' '
  return kids(n).map((k) => textOf(k, depth + 1)).join('')
}

interface WalkState {
  heads: string[] // heading text by level (index = level)
  date: string // a "Updates for 8th December" label that introduces the next spoiler
  sub: string // a short label paragraph that introduces the list under it
  out: PatchLine[]
}

const pathOf = (st: WalkState): string =>
  [...st.heads.filter((h, i) => i >= 2 && h), st.date, st.sub].filter(Boolean).slice(-3).join(' > ').slice(0, 120)

const isList = (n: DocNode | undefined): boolean => n?.type === 'bulletList' || n?.type === 'orderedList'

function emit(st: WalkState, t: string, p?: string): void {
  if (!t || st.out.length >= MAX_LINES_PER_POST) return
  const line: PatchLine = { h: pathOf(st), t }
  if (p) line.p = cleanPatchText(p, PARENT_CAP)
  st.out.push(line)
}

function walkList(list: DocNode, st: WalkState, parent: string | undefined, depth: number): void {
  if (depth > 8) return
  for (const item of kids(list)) {
    const own = cleanPatchText(kids(item).filter((k) => k.type === 'paragraph').map((k) => textOf(k)).join(' '))
    emit(st, own, parent)
    for (const k of kids(item)) if (isList(k)) walkList(k, st, own || parent, depth + 1)
  }
}

function walkBlocks(nodes: DocNode[], st: WalkState, depth: number): void {
  if (depth > 8) return
  nodes.forEach((n, i) => {
    const next = nodes[i + 1]
    if (n.type === 'heading') {
      const level = Math.min(Math.max(Number(n.attrs?.level) || 2, 1), 6)
      st.heads.length = level
      st.heads[level] = cleanPatchText(textOf(n), 120)
      st.date = ''
      st.sub = ''
    } else if (isList(n)) {
      walkList(n, st, undefined, 0)
    } else if (n.type === 'paragraph') {
      const t = cleanPatchText(textOf(n))
      if (!t) return
      // a short paragraph that introduces a spoiler ("Updates for 8th December") or a list
      // ("Gemling Legionnaire") is a label for what follows, not a line of its own
      if (next?.type === 'spoiler' && t.length <= 80) {
        st.date = t
        st.sub = ''
      } else if (isList(next) && t.length <= 80) {
        st.sub = t
      } else {
        emit(st, t)
      }
    } else if (n.type !== 'image') {
      // spoiler and any other container: same rules inside, labels do not leak out
      const sub = st.sub
      walkBlocks(kids(n), st, depth + 1)
      if (n.type === 'spoiler') st.sub = sub
    }
  })
}

/** a post's rich-text document → lines. Never throws; junk in → []. */
export function docToLines(doc: unknown): PatchLine[] {
  const root = asNode(doc)
  if (!root) return []
  const st: WalkState = { heads: [], date: '', sub: '', out: [] }
  try {
    walkBlocks(root.type === 'doc' ? kids(root) : [root], st, 0)
  } catch {
    // a malformed document keeps whatever was read before it
  }
  return st.out
}

// "Content Update 1.0.0 — Path of Exile 2: Full Release" → "1.0.0"; "1.0.0b Hotfix 2" → "1.0.0b hotfix 2"
export function versionOf(title: string): string {
  const v = /\b\d+\.\d+(?:\.\d+)?[a-z]?\b/i.exec(title)?.[0]
  if (!v) return cleanPatchText(title, 40)
  const hot = /\bhotfix\s*(\d+)\b/i.exec(title)
  return hot ? `${v} hotfix ${hot[1]}` : v
}

/** the API's post list → posts, newest first. Anything that is not a readable post is skipped. */
export function parsePatchPosts(json: unknown): PatchPost[] {
  const data = (json as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return []
  const posts: PatchPost[] = []
  for (const raw of data) {
    const p = raw as { id?: unknown; title?: unknown; createTime?: unknown; content?: unknown; locale?: unknown } | null
    if (!p || typeof p.id !== 'number' || typeof p.title !== 'string') continue
    if (typeof p.locale === 'string' && !/^en/i.test(p.locale)) continue // translated copies of the same notes
    const lines = docToLines(p.content)
    if (!lines.length) continue
    const title = cleanPatchText(p.title, 120)
    posts.push({ id: p.id, v: versionOf(title), d: typeof p.createTime === 'string' ? (/^\d{4}-\d{2}-\d{2}/.exec(p.createTime)?.[0] ?? '') : '', title, lines })
  }
  return posts.sort((a, b) => (b.d < a.d ? -1 : b.d > a.d ? 1 : b.id - a.id)).slice(0, MAX_POSTS)
}

// --- cache ---

let cache: PatchCache | null = null
let refreshing: Promise<void> | null = null
let nextAttempt = 0

// the matching form of any text: "Lich's" and "Lich" are the same word, "Sparks" and "Spark" are not
const fold = (s: string): string => norm(s.replace(/['’]s\b/gi, ''))

interface Row {
  post: number // index into cache.posts (0 = newest)
  li: number // line index within the post
  nested: boolean // a child bullet — equal score, the top-level line reads first
  path: string[] // headings, normalized
  hay: string // " normalized parent + line "
  own: string // " normalized line "
}
let rows: Row[] = []

function buildIndex(): void {
  rows = []
  cache?.posts.forEach((post, pi) => {
    post.lines.forEach((l, li) => {
      rows.push({
        post: pi,
        li,
        nested: !!l.p,
        path: l.h ? l.h.split(' > ').map(fold).filter(Boolean) : [],
        hay: ` ${fold(`${l.p ?? ''} ${l.t}`)} `,
        own: ` ${fold(l.t)} `,
      })
    })
  })
}

function validPosts(raw: unknown): PatchPost[] {
  if (!Array.isArray(raw)) return []
  const out: PatchPost[] = []
  for (const p of raw as PatchPost[]) {
    if (!p || typeof p.id !== 'number' || typeof p.v !== 'string' || !Array.isArray(p.lines)) continue
    const lines = p.lines.filter((l) => l && typeof l.h === 'string' && typeof l.t === 'string' && (l.p === undefined || typeof l.p === 'string'))
    out.push({ id: p.id, v: p.v, d: typeof p.d === 'string' ? p.d : '', title: typeof p.title === 'string' ? p.title : p.v, lines })
  }
  return out.slice(0, MAX_POSTS)
}

function loadDisk(): void {
  if (cache || !existsSync(CACHE_PATH)) return
  try {
    const parsed = JSON.parse(readFileSync(CACHE_PATH, 'utf8'))
    if (parsed && typeof parsed.fetchedAt === 'number') {
      cache = { fetchedAt: parsed.fetchedAt, posts: validPosts(parsed.posts) }
      buildIndex()
    }
  } catch {
    // a corrupt cache is the same as no cache — refetch, never crash on it
  }
}

export async function fetchPoe2Patch(): Promise<PatchPost[]> {
  const res = await fetch(API, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const len = Number(res.headers.get('content-length'))
  if (Number.isFinite(len) && len > MAX_BYTES) throw new Error(`too large (${len} bytes)`)
  const body = await res.text()
  if (body.length > MAX_BYTES) throw new Error(`too large (${body.length} chars)`)
  return parsePatchPosts(JSON.parse(body))
}

async function refresh(): Promise<void> {
  try {
    const posts = await fetchPoe2Patch()
    if (!posts.length && cache?.posts.length) {
      // an answer with no readable posts is more likely a changed shape than a deleted patch
      log('poe2-patch: fetch returned no readable posts, keeping previous cache')
      return
    }
    cache = { fetchedAt: Date.now(), posts }
    buildIndex()
    nextAttempt = Date.now() + TTL_MS
    await writeAtomic(CACHE_PATH, JSON.stringify(cache)).catch(() => {
      // memory cache still works; disk is only a warm-start optimisation
    })
    log(`poe2-patch: ${posts.length} posts (${posts.map((p) => `${p.v}: ${p.lines.length} lines`).join(', ') || 'none'})`)
  } catch (e) {
    log(`poe2-patch: refresh failed, ${cache ? `serving stale cache (${cache.posts.length} posts)` : 'no cache at all'}: ${e}`)
  }
}

/** non-blocking, same contract as refreshPoe2IfNeeded — this turn answers from what we have. */
export function refreshPoe2PatchIfNeeded(): void {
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

// --- matching + section ---

// words that frame the question rather than name what it is about
const GENERIC = new Set([
  'patch', 'patches', 'patched', 'notes', 'note', 'change', 'changed', 'changes', 'changing', 'nerf', 'nerfed', 'nerfs', 'buff',
  'buffed', 'buffs', 'rework', 'reworked', 'hotfix', 'hotfixes', 'update', 'updated', 'updates', 'adjusted', 'balance', 'balanced',
  'whats', 'new', 'release', 'full', 'version', 'poe', 'poe2', 'path', 'exile', 'ascendancy', 'ascendancies', 'class', 'classes',
  'gem', 'gems', 'skill', 'skills', 'support', 'supports', 'unique', 'uniques', 'item', 'items', 'passive', 'passives', 'tree',
  'keystone', 'notable', 'game', 'happen', 'happened', 'different', 'anything', 'something', 'recent', 'recently', 'latest',
  'weaker', 'stronger', 'lower', 'higher', 'affect', 'affected', 'since', 'after', 'before', 'again', 'ever', 'ago', 'yet',
  // the game's own structure words and opinion words: rare in the notes, but never what a change ask is ABOUT
  'act', 'acts', 'boss', 'bosses', 'area', 'areas', 'map', 'maps', 'quest', 'quests', 'league', 'campaign', 'atlas', 'endgame',
  'monster', 'monsters', 'enemy', 'enemies', 'player', 'players', 'flask', 'flasks', 'build', 'builds', 'meta', 'good', 'bad',
  'best', 'worst', 'strong', 'weak', 'broken', 'damage', 'drop', 'drops',
])

const hasWord = (hay: string, term: string): boolean => hay.includes(` ${term} `)
// a heading names its subject at the tail: "Abyssal Lich" is about "lich"; "Witch Hunter" is not about "witch"
const headMatches = (path: string[], term: string): boolean => path.some((h) => h === term || h.endsWith(` ${term}`))

interface Term {
  t: string
  w: number
  // specific enough to BE the subject (few lines; for a loose word, also a structural spot).
  // a section needs one — loose words only ever add score, so "was the act 5 boss nerfed"
  // matches nothing
  strong: boolean
}

// how specific a term is, by how many lines it touches: a name that lands on a handful
// of lines (≤25) is the subject; one that lands on hundreds ("damage") is noise, not a match.
const WEIGHTS: [number, number][] = [[25, 3], [70, 2], [160, 1]]

function termsFor(query: string, cardNames: string[]): { names: Set<string>; tokens: Set<string> } {
  const names = new Set<string>()
  const inNames = new Set<string>()
  for (const n of cardNames) {
    const t = fold(n).replace(/ (?:i{1,3}|iv|v)$/, '') // support gems come as "Mark for Death II"; notes say "Mark for Death"
    if (t.length < 3) continue
    names.add(t)
    for (const w of t.split(' ')) inNames.add(w)
  }
  const tokens = new Set<string>()
  for (const w of fold(query).split(' ')) {
    if (w.length < 3 || /\d/.test(w) || STOP_WORDS.has(w) || GENERIC.has(w) || inNames.has(w)) continue
    tokens.add(w)
  }
  return { names, tokens }
}

const STRONG = 3

function weigh(rs: Row[], term: string): number {
  let df = 0
  for (const r of rs) if (hasWord(r.hay, term) || headMatches(r.path, term)) df++
  if (!df) return 0
  return WEIGHTS.find(([max]) => df <= max)?.[1] ?? 0
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** a line capped for the prompt; when the match sits past the cap the window moves to it, so the cut never hides why the line was chosen */
function clip(text: string, terms: Term[]): string {
  if (text.length <= LINE_CAP) return text
  let from = 0
  for (const { t } of terms) {
    const at = new RegExp(`\\b${t.split(' ').map(esc).join('[^a-z0-9]+')}`, 'i').exec(text)?.index ?? -1
    if (at >= LINE_CAP - 40) {
      from = Math.max(0, at - 50)
      break
    }
  }
  const sp = from ? text.indexOf(' ', from) : 0
  const body = from ? text.slice(sp > 0 && sp < from + 20 ? sp + 1 : from) : text
  const head = from ? '…' : ''
  if (body.length + head.length <= LINE_CAP) return head + body
  const cut = body.slice(0, LINE_CAP - head.length - 1)
  return `${head}${cut.replace(/\s+\S*$/, '')}…`
}

function pickTerms(query: string, cardNames: string[]): Term[] {
  const { names, tokens } = termsFor(query, cardNames)
  const terms: Term[] = []
  for (const t of names) {
    const w = weigh(rows, t)
    if (w) terms.push({ t, w: w * 1.25, strong: w >= STRONG }) // a recognised entity name outranks a loose word
  }
  for (const t of tokens) {
    if (names.has(t)) continue
    const w = weigh(rows, t)
    // a loose word is only the subject if the notes treat it as one: a line that opens with
    // it ("Parry: …") or a heading about it. a word the notes merely mention is not.
    if (w) terms.push({ t, w, strong: w >= STRONG && rows.some((r) => r.own.startsWith(` ${t} `) || headMatches(r.path, t)) })
  }
  return terms
}

/** every line that touches a term, best first; among equals: newest post, top-level before nested, document order */
function scoreRows(terms: Term[]): { r: Row; s: number }[] {
  const scored: { r: Row; s: number }[] = []
  for (const r of rows) {
    let s = 0
    let strong = false
    for (const { t, w, strong: sure } of terms) {
      const text = hasWord(r.hay, t)
      // under a heading about the thing ("### Abyssal Lich") beats a passing mention
      const head = headMatches(r.path, t)
      if (text) s += w + (r.own.startsWith(` ${t} `) ? w * 0.5 : 0)
      if (head) s += w * 1.5
      if (sure && (text || head)) strong = true
    }
    if (strong) scored.push({ r, s })
  }
  return scored.sort((a, b) => b.s - a.s || a.r.post - b.r.post || +a.r.nested - +b.r.nested || a.r.li - b.r.li)
}

interface Group {
  best: number
  post: number
  where: string
  lines: { li: number; text: string }[]
}

/**
 * The patch-note lines about what the query names, or '' (no patch intent, no data, no
 * line about it). `cardNames` are the poe2 entities already matched in the query (the
 * caller owns the wiki index); any other distinctive word of the query counts too, so
 * "witch" or "lich" matches even when no card carries exactly that name. Most relevant
 * first, newest post first among equals, capped at SECTION_CAP.
 */
export function poe2PatchSection(query: string, cardNames: string[] = []): string {
  if (!isPoe2PatchIntent(query)) return ''
  loadDisk()
  if (!cache?.posts.length) return ''
  if (!rows.length) buildIndex()
  const terms = pickTerms(query, cardNames)
  if (!terms.some((t) => t.strong)) return ''
  const posts = cache.posts
  const lineOf = (r: Row): PatchLine => posts[r.post].lines[r.li]

  let scored = scoreRows(terms)
  // a short parent bullet is printed in front of its children anyway — it is not also a line
  const shownParents = new Set(scored.filter(({ r }) => lineOf(r).p).map(({ r }) => `${r.post}|${lineOf(r).h}|${lineOf(r).p}`))
  scored = scored.filter(({ r }) => !(!lineOf(r).p && lineOf(r).t.length <= PARENT_CAP && shownParents.has(`${r.post}|${lineOf(r).h}|${lineOf(r).t}`)))
  if (!scored.length) return ''

  const head = `PoE2 patch notes (GGG; ${posts.slice(0, 3).map((p) => `${p.v}${p.d ? ` posted ${p.d}` : ''}`).join('; ')}): relay these lines exactly; a thing with no line is unknown, never "unchanged"; older patches are not covered:`
  const multi = new Set(scored.slice(0, 12).map(({ r }) => r.post)).size > 1
  let budget = SECTION_CAP - head.length
  // lines that share a place share its heading, paid for once; groups print best-first
  const groups = new Map<string, Group>()
  for (const { r, s } of scored) {
    if (budget < 40) break
    const pl = lineOf(r)
    const text = clip(pl.t, terms)
    const key = `${r.post}|${pl.h}|${pl.p ?? ''}`
    const known = groups.get(key)
    const g: Group = known ?? {
      best: s,
      post: r.post,
      where: `[${multi ? `${posts[r.post].v} ` : ''}${pl.h.split(' > ').slice(-2).join(' > ')}]${pl.p ? ` ${pl.p} »` : ''}`,
      lines: [],
    }
    const cost = text.length + 3 + (known ? 0 : g.where.length + 1)
    if (cost > budget) continue
    groups.set(key, g)
    g.lines.push({ li: r.li, text })
    budget -= cost
  }
  if (!groups.size) return ''
  const body = [...groups.values()]
    .sort((a, b) => b.best - a.best || a.post - b.post)
    .map((g) => `${g.where} ${g.lines.sort((a, b) => a.li - b.li).map((l) => l.text).join(' | ')}`)
  return `${head}\n${body.join('\n')}`.slice(0, SECTION_CAP)
}

/** test seam — load posts without touching the network or disk */
export function __setPoe2Patch(posts: PatchPost[]): void {
  cache = { fetchedAt: Date.now(), posts }
  nextAttempt = Date.now() + TTL_MS
  buildIndex()
}
