import { randomInt } from 'node:crypto'

// dice. "roll for crit" used to be answered by the model picking a number itself: 8 of 12
// logged rolls (2026-11-29 → 12-14) came up nat 1 or nat 20, the dramatic ones. the roll is
// done here with a uniform crypto rng and handed over as the result; the model only narrates.

export interface Die {
  count: number
  sides: number
}
export interface Rolled extends Die {
  rolls: number[]
  total: number
}
export type Rng = (sides: number) => number

const SIDES = new Set([4, 6, 8, 10, 12, 20, 100])
const MAX_COUNT = 20
const MAX_RANGE = 1_000_000
const RANGE = /\b1\s*(?:-|to|through)\s*(\d{1,7})\b/i

/** marks the section; ai-verify keys its roll check off it */
export const DICE_HEAD = 'Dice (REAL'

// "reroll" is the bazaar shop, never a die
const ROLL_WORD = /\brolls?\b/gi
// a roll that isn't a die: food, music, "on a roll", "roll call", the shop, advice asks
const NOT_DICE_BEFORE = /(?:should\s+(?:i|he|she|we|they|kripp|you)|when\s+to|how\s+to|worth|don'?t|dont|free|shop|rock\s*(?:and|n|&|'?n'?)|egg|spring|cinnamon|sushi|tootsie|barrel|rick|toilet|bank|pay|honor|kaiser|drum|bread|dinner|sausage|lobster|on\s+a|what\s+a|eye)\s*$/i
const NOT_DICE_AFTER = /^\s*(?:call|out|back|over|up|eyes?|with\s+it|in\s+the\s+hay|again|the\s+(?:shop|store|merchant|vendor)|(?:for\s+)?(?:an?\s+)?(?:items?|shop|merchant|vendor)|cost)\b/i
const THROW = /\b(?:saving\s+throws?|(?:throw|toss|cast)\s+(?:the\s+|some\s+|a\s+)?(?:dice|die|bones))\b/i
const NOTATION = /(?<![\w])(\d{1,2})?\s?d(\d{1,3})(?:'?s)?\b/gi
const BARE_NOTATION = /^\s*(?:\d{1,2}\s?)?d\d{1,3}\s*[?!.]*\s*$/i

/** the chatter asked the bot to roll something */
export function isRollAsk(query: string): boolean {
  if (THROW.test(query) || BARE_NOTATION.test(query)) return true
  for (const m of query.matchAll(ROLL_WORD)) {
    const before = query.slice(Math.max(0, m.index - 20), m.index)
    const after = query.slice(m.index + m[0].length, m.index + m[0].length + 16)
    if (!NOT_DICE_BEFORE.test(before) && !NOT_DICE_AFTER.test(after)) return true
  }
  return false
}

/** the dice named in the ask ("3 d6's", "2d8", "d20"); a d20 when none are */
export function parseDice(query: string): Die[] {
  const dice: Die[] = []
  for (const m of query.matchAll(NOTATION)) {
    const sides = Number(m[2])
    const count = m[1] ? Number(m[1]) : 1
    if (!SIDES.has(sides) || count < 1 || count > MAX_COUNT) continue
    if (!dice.some((d) => d.sides === sides && d.count === count)) dice.push({ count, sides })
  }
  if (dice.length) return dice.slice(0, 4)
  // "roll 1-100", "roll 1 to 6": a die of that many sides
  const range = RANGE.exec(query)
  const top = range ? Number(range[1]) : 0
  return [{ count: 1, sides: top >= 2 && top <= MAX_RANGE ? top : 20 }]
}

/** uniform 1..sides from the os csprng (rejection-sampled, no modulo bias) */
export const cryptoRng: Rng = (sides) => randomInt(1, sides + 1)

export function rollDice(dice: Die[], rng: Rng = cryptoRng): Rolled[] {
  return dice.map((d) => {
    const rolls = Array.from({ length: d.count }, () => rng(d.sides))
    return { ...d, rolls, total: rolls.reduce((a, b) => a + b, 0) }
  })
}

function describe(r: Rolled): string {
  const name = `${r.count > 1 ? r.count : ''}d${r.sides}`
  return r.count > 1 ? `${name} → ${r.rolls.join('+')} = ${r.total}` : `${name} → ${r.total}`
}

/** the rolled result for a roll ask, '' otherwise. rolled once per ask: retries reuse it */
export function getDiceLine(query: string, rng: Rng = cryptoRng): string {
  if (!isRollAsk(query)) return ''
  const rolled = rollDice(parseDice(query), rng)
  const d20 = rolled.find((r) => r.sides === 20 && r.count === 1)
  const crit = d20
    ? ` on the d20 only a 20 is a nat 20 / crit and only a 1 is a nat 1 / crit fail — ${d20.total === 20 ? 'this one IS a nat 20' : d20.total === 1 ? 'this one IS a nat 1' : `a ${d20.total} is neither, so say the number`}.`
    : ''
  return `\n${DICE_HEAD} — the bot just rolled these with a true random roll; they ARE the result): ${rolled.map(describe).join('. ')}. state these exact numbers; never invent, change, reroll or add a roll.${crit} if [USER] isn't asking you to roll anything, ignore this.`
}

const RESULTS = /→\s*([\d+]+)(?:\s*=\s*(\d+))?/g
const NAT_CLAIM = /\bnat(?:ural)?\s*(\d{1,3})\b/gi
const ROLL_CLAIM = /\b(?:re)?(?:rolls?|rolled|rolling)\b(?:[\s.…:,-]|\b(?:a|an|the|for|my|your|his|her|their|it|up|out|in|on)\b)*(\d{1,3})\b/gi
const CRIT_HIT = /\bcrit(?:ical)?\s+(?:success|hit|confirmed)\b/i
const CRIT_FAIL = /\bcrit(?:ical)?\s+fail(?:ure|ed|s)?\b/i

/**
 * roll claims in a reply that the Dice section didn't roll: a number after "rolls", a "nat N",
 * a crit the d20 didn't land. [] when no Dice section was injected.
 */
export function findWrongRolls(reply: string, context: string): string[] {
  const at = context.indexOf(DICE_HEAD)
  if (at < 0) return []
  const end = context.indexOf('\n', at)
  const section = context.slice(at, end < 0 ? undefined : end)
  const faces = new Set<number>()
  const known = new Set<number>()
  for (const m of section.matchAll(RESULTS)) {
    for (const n of m[1].split('+')) { faces.add(Number(n)); known.add(Number(n)) }
    if (m[2]) known.add(Number(m[2]))
  }
  const d20 = /\bd20 → (\d+)\./.exec(section)?.[1]
  const text = reply.replace(NOTATION, ' ')
  const wrong: string[] = []
  for (const m of text.matchAll(NAT_CLAIM)) if (!faces.has(Number(m[1]))) wrong.push(m[0].trim())
  for (const m of text.matchAll(ROLL_CLAIM)) if (!known.has(Number(m[1]))) wrong.push(m[0].trim())
  if (d20 && d20 !== '20' && CRIT_HIT.test(text)) wrong.push(CRIT_HIT.exec(text)![0])
  if (d20 && d20 !== '1' && CRIT_FAIL.test(text)) wrong.push(CRIT_FAIL.exec(text)![0])
  return [...new Set(wrong)]
}
