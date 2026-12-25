import { cryptoRng, isRollAsk, type Rng } from './dice'

// everything chat asks to be left to chance that isn't a die (dice.ts): a coin, a number, a
// random hero / item / chatter, a pick among options they listed, the 8-ball. the model used
// to choose: "give me a random number" got 47 twice in a row, "random hero" went to whoever
// chat had been posting about. the pick is made here; the model only says it.

export interface Pools {
  heroes: () => string[]
  items: () => string[]
  /** handles that spoke in the last few minutes, bots excluded */
  chatters: () => string[]
}
export interface Draw {
  kind: string
  values: string[]
  /** the reply must say each value (the 8-ball's verdict is phrased freely) */
  checked: boolean
  /** the options a pick was drawn from */
  from?: string[]
}

/** marks the section; findWrongChance keys off it */
export const CHANCE_HEAD = 'Random (REAL'

const COIN = /\b(?:flip|toss)\s+(?:me\s+)?(?:a|the|an?\s+\w+)?\s*coins?\b|\bcoin\s*(?:flip|toss)\b|\bheads\s+or\s+tails\b/i
const NUMBER = /\b(?:random|rng|pick|choose|give\s+(?:me|us)|think\s+of|guess)\b[^.?!]{0,24}?\bnumber\b/i
const BETWEEN = /\b(-?\d{1,9})\s*(?:-|to|and|through|thru)\s*(-?\d{1,9})\b/
const POOL = /\b(?:random|rng)\b[^.?!]{0,12}?\b(heroe?s?|items?|cards?|chatters?|viewers?|persons?|people|users?|mods?)\b/i
const COUNT = /\b(\d|two|three|four|five)\s+(?:random|rng)\b/i
const NOT_ME = /\b(?:not|except|besides|other\s+than|anyone\s+but)\s+me\b|\bnot\s+me\b/i
const OPTIONS_ASK = /\b(?:randomly|at\s+random)\b|\brandom(?:ly)?\s+(?:pick|choice|choose|select)|\b(?:pick|choose|select)\s+(?:one\s+)?(?:at\s+)?random(?:ly)?\b|\brng\s+(?:pick|choose|it|between)\b/i
const OPTIONS_FROM = /(?::|\b(?:between|from|among|out\s+of)\b)\s*([^?!]+)/i
const EIGHT_BALL = /\b(?:magic\s+)?8\s*-?\s*ball\b|\beight\s*-?\s*ball\b/i

const WORD_NUM: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 }
const MAX_PICKS = 5

// the classic ball: 10 yes, 5 maybe, 5 no
const EIGHT = [...Array(10).fill('yes'), ...Array(5).fill('unclear, ask again'), ...Array(5).fill('no')] as string[]

const pick = <T>(xs: T[], rng: Rng): T => xs[rng(xs.length) - 1]

function pickMany<T>(xs: T[], n: number, rng: Rng): T[] {
  const pool = [...xs]
  const out: T[] = []
  while (out.length < n && pool.length) out.push(pool.splice(rng(pool.length) - 1, 1)[0])
  return out
}

/** a coin flip: its words ("rigged", "tails") name no card */
export const isCoinAsk = (query: string): boolean => COIN.test(query)

/** "a, b, or c" → [a, b, c]; null when it isn't a short list */
export function parseOptions(query: string): string[] | null {
  const seg = OPTIONS_FROM.exec(query)?.[1]
  if (!seg) return null
  const opts = seg
    .split(/\s*(?:,|\/|\bor\b|\band\b|\|)\s*/i)
    .map((o) => o.replace(/["“”]/g, '').replace(/^(?:either|the|a|an)\s+/i, '').replace(/[.\s]+$/, '').trim())
    .filter(Boolean)
  const uniq = [...new Set(opts.map((o) => o.toLowerCase()))]
  if (uniq.length < 2 || uniq.length > 12 || opts.some((o) => o.length > 40)) return null
  return opts.filter((o, i) => opts.findIndex((x) => x.toLowerCase() === o.toLowerCase()) === i)
}

/** every chance ask in the query, drawn */
export function drawChance(query: string, asker: string, pools: Pools, rng: Rng = cryptoRng): Draw[] {
  const draws: Draw[] = []
  if (COIN.test(query)) draws.push({ kind: 'coin', values: [rng(2) === 1 ? 'heads' : 'tails'], checked: true })
  // a roll with a number in it is a die (dice.ts) — one draw, never two different numbers
  if (NUMBER.test(query) && !isRollAsk(query)) {
    const r = BETWEEN.exec(query)
    let lo = r ? Number(r[1]) : 1
    let hi = r ? Number(r[2]) : 100
    if (lo > hi) [lo, hi] = [hi, lo]
    if (hi - lo < 1 || hi - lo > 1e9) { lo = 1; hi = 100 }
    draws.push({ kind: `number ${lo}-${hi}`, values: [String(lo - 1 + rng(hi - lo + 1))], checked: true })
  }
  const pool = POOL.exec(query)
  if (pool) {
    const noun = pool[1].toLowerCase()
    const c = COUNT.exec(query)?.[1]?.toLowerCase()
    const n = Math.min(MAX_PICKS, Math.max(1, c ? (WORD_NUM[c] ?? Number(c)) : 1))
    let xs: string[]
    let kind: string
    if (noun.startsWith('hero')) { xs = pools.heroes(); kind = 'random hero' }
    else if (noun.startsWith('item') || noun.startsWith('card')) { xs = pools.items(); kind = 'random item' }
    else {
      xs = pools.chatters()
      if (NOT_ME.test(query)) xs = xs.filter((u) => u.toLowerCase() !== asker.toLowerCase())
      kind = 'random chatter'
    }
    if (xs.length) draws.push({ kind: n > 1 ? `${kind}s` : kind, values: pickMany(xs, n, rng), checked: true })
  } else if (OPTIONS_ASK.test(query)) {
    const opts = parseOptions(query)
    if (opts) draws.push({ kind: 'random pick', values: [pick(opts, rng)], checked: true, from: opts })
  }
  if (EIGHT_BALL.test(query)) draws.push({ kind: '8-ball', values: [pick(EIGHT, rng)], checked: false })
  return draws
}

/** the drawn result for a chance ask, '' otherwise. drawn once per ask: retries reuse it */
export function getChanceLine(query: string, asker: string, pools: Pools, rng: Rng = cryptoRng): string {
  const draws = drawChance(query, asker, pools, rng)
  if (!draws.length) return ''
  const said = draws.map((d) => `${d.kind} → ${d.values.map((v) => `"${v}"`).join(', ')}${d.from ? ` (from ${d.from.join(', ')})` : ''}`).join('. ')
  return `\n${CHANCE_HEAD} — the bot just drew these with a true random draw; they ARE the result): ${said}. say exactly this result; never pick, change or redraw it yourself. an 8-ball verdict is the answer's direction — phrase it your way.`
}

const DRAW = /([\w -]+?) → ((?:"[^"]*"(?:, )?)+)/g

/** results the Chance section drew that the reply leaves out or contradicts; [] with no section */
export function findWrongChance(reply: string, context: string): string[] {
  const at = context.indexOf(CHANCE_HEAD)
  if (at < 0) return []
  const end = context.indexOf('\n', at)
  const section = context.slice(at, end < 0 ? undefined : end)
  const lower = reply.toLowerCase()
  const has = (v: string) => new RegExp(`(?<![\\w])${v.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`).test(lower)
  const wrong: string[] = []
  for (const m of section.matchAll(DRAW)) {
    const kind = m[1].trim()
    if (kind === '8-ball') continue
    const values = [...m[2].matchAll(/"([^"]*)"/g)].map((v) => v[1])
    for (const v of values) if (!has(v)) wrong.push(`${kind} should be ${v}`)
    if (kind === 'coin') {
      const faces = [...lower.matchAll(/\b(heads|tails)\b/g)].map((f) => f[1])
      if (faces.length && faces.at(-1) !== values[0]) wrong.push(`coin landed ${values[0]}, not ${faces.at(-1)}`)
    }
  }
  return [...new Set(wrong)]
}
