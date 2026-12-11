// Path of Exile 2 trivia, generated from the real card cache — the same reason gr-trivia.ts
// and hs-trivia.ts exist, for kripp's newest game: a bare "!trivia" during a PoE2 stream
// quizzed the room on the Bazaar while everyone was looking at Wraeclast.
//
// Deterministic like the other game families: every question reads straight off the poe2
// wiki cards, so there is nothing to fact-check and nothing to hallucinate. Same quality
// bar: one crisp typeable answer, the answer (or an obvious stem of it) never visible in
// the question, and any candidate with more than one right answer is dropped rather than
// telling a correct chatter they are wrong.

import { poe2Cards, poe2Available, type Poe2Card } from './poe2'

export interface Poe2TriviaQ {
  question: string
  answer: string
  accepted: string[]
}

function pickRandom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

// a question must never contain its own answer. word-level, with a crude stem match
// ("Burning" names "Burn", "Conversion" names "Convert"): any 4+ letter word of the name
// that a word of the text equals, starts with, or shares a 5-letter prefix with is a leak
function leaksName(name: string, text: string): boolean {
  const hay = words(text)
  return words(name).some((w) => w.length > 3 && hay.some((h) => h.startsWith(w) || (w.length >= 5 && h.length >= 5 && h.slice(0, 5) === w.slice(0, 5))))
}

// the card cleaner joins wiki lines with "; ", which also lands mid-sentence where the wiki
// wrapped one ("while Off Hand is empty and you have; a One-Handed…") — read aloud that is
// a stutter. a lowercase continuation is the same sentence
const tidy = (s = ''): string => s.replace(/;\s+(?=[a-z])/g, ' ')

const MIN_TEXT = 28
const MAX_TEXT = 200

/** text that was cut off by the card cap ("…") is half a clue — never quiz on it. */
const complete = (s: string | undefined): s is string => !!s && !s.endsWith('…')

/** how many cards of this kind share a value — 1 means the answer is unique. */
function countBy(cards: readonly Poe2Card[], key: (c: Poe2Card) => string | undefined): Map<string, number> {
  const m = new Map<string, number>()
  for (const c of cards) {
    const k = key(c)
    if (k) m.set(k, (m.get(k) ?? 0) + 1)
  }
  return m
}

const textKey = (c: Poe2Card): string | undefined => c.x?.toLowerCase().replace(/\s+/g, ' ')
const loreKey = (c: Poe2Card): string | undefined => c.l?.toLowerCase().replace(/\s+/g, ' ')

// a name's chat spellings: with and without apostrophes, and a leading "The" (norm() drops
// that one itself, the apostrophe variant is for the typo-forgiving fuzzy path)
function nameAccepted(n: string): string[] {
  const alt = n.replace(/['’]/g, '')
  return alt === n ? [n] : [n, alt]
}

/** unique → its base type. many uniques share a base, which is fine for THIS direction:
 *  the question names one unique, so there is exactly one base. */
export function genPoe2BaseQuestion(): Poe2TriviaQ | null {
  const pool = poe2Cards('unique')
    .map((c) => ({ c, base: /\(([^()]+)\)\s*$/.exec(c.b ?? '')?.[1]?.trim() }))
    .filter((p): p is { c: Poe2Card; base: string } => !!p.base && !leaksName(p.base, p.c.n) && !leaksName(p.c.n, p.base))
  if (pool.length === 0) return null
  const { c, base } = pickRandom(pool)
  // a name two uniques share is two questions with different answers
  if (poe2Cards('unique').filter((o) => o.n === c.n).length > 1) return null
  return {
    question: `Which base type is the unique ${c.n} in Path of Exile 2?`,
    answer: base,
    accepted: nameAccepted(base),
  }
}

/** unique flavour text → the unique. the line that identifies it, from the in-game item. */
export function genPoe2FlavourQuestion(): Poe2TriviaQ | null {
  const all = poe2Cards('unique')
  const dup = countBy(all, loreKey)
  const pool = all.filter(
    (c) => complete(c.l) && c.l.length >= MIN_TEXT && c.l.length <= MAX_TEXT && dup.get(loreKey(c)!) === 1 && !leaksName(c.n, c.l),
  )
  if (pool.length === 0) return null
  const c = pickRandom(pool)
  if (all.filter((o) => o.n === c.n).length > 1) return null
  return {
    question: `Which Path of Exile 2 unique carries this flavour text: "${c.l}"?`,
    answer: c.n,
    accepted: nameAccepted(c.n),
  }
}

/** ascendancy → its class. an ascendancy listed under two classes is dropped. */
export function genPoe2AscendancyQuestion(): Poe2TriviaQ | null {
  const all = poe2Cards('ascendancy').filter((c) => c.b)
  const dup = countBy(all, (c) => c.n.toLowerCase())
  const pool = all.filter((c) => dup.get(c.n.toLowerCase()) === 1 && !leaksName(c.b!, c.n))
  if (pool.length === 0) return null
  const c = pickRandom(pool)
  return {
    question: `Which Path of Exile 2 class does the ${c.n} ascendancy belong to?`,
    answer: c.b!,
    accepted: nameAccepted(c.b!),
  }
}

/** skill gem description → the gem. the in-game blurb, unique across all gems or dropped. */
export function genPoe2GemQuestion(): Poe2TriviaQ | null {
  const all = [...poe2Cards('gem'), ...poe2Cards('meta')]
  const dup = countBy(all, textKey)
  const pool = all.filter(
    (c) => complete(c.x) && c.x.length >= MIN_TEXT && c.x.length <= MAX_TEXT && dup.get(textKey(c)!) === 1 && !leaksName(c.n, c.x),
  )
  if (pool.length === 0) return null
  const c = pickRandom(pool)
  // two gems sharing a NAME would each be a right answer to the other's blurb
  if (all.filter((o) => o.n === c.n).length > 1) return null
  return {
    question: `Which Path of Exile 2 gem is described as: "${tidy(c.x)}"?`,
    answer: c.n,
    accepted: nameAccepted(c.n),
  }
}

/** keystone text → the keystone. most keystone texts name their own mechanic; those are
 *  dropped by the leak guard, what survives is the genuinely recall-based set. */
export function genPoe2KeystoneQuestion(): Poe2TriviaQ | null {
  const all = poe2Cards('keystone')
  const dup = countBy(all, textKey)
  const pool = all.filter(
    (c) => complete(c.x) && c.x.length >= MIN_TEXT && c.x.length <= MAX_TEXT && dup.get(textKey(c)!) === 1 && !leaksName(c.n, c.x),
  )
  if (pool.length === 0) return null
  const c = pickRandom(pool)
  if (all.filter((o) => o.n === c.n).length > 1) return null
  return {
    question: `Which Path of Exile 2 keystone does this: "${tidy(c.x)}"?`,
    answer: c.n,
    accepted: nameAccepted(c.n),
  }
}

// the standard instruction every currency repeats ("Right click this item then left click…")
// tells you nothing about which one it is
const BOILERPLATE = /^(?:right[- ]click|can be spent|stack size)/i
// ...and the crafting-bench entries stitch several mod lines together with "; " / "Gloves or
// Boots: …" — one clean sentence is the only thing worth reading out in chat
const STITCHED = /[;:]/

/** currency description → the currency. identical descriptions across items are dropped. */
export function genPoe2CurrencyQuestion(): Poe2TriviaQ | null {
  const all = poe2Cards('currency')
  const dup = countBy(all, textKey)
  const pool = all.filter(
    (c) => complete(c.x) && c.x.length >= MIN_TEXT && c.x.length <= MAX_TEXT && !BOILERPLATE.test(c.x) && !STITCHED.test(c.x) && dup.get(textKey(c)!) === 1 && !leaksName(c.n, c.x),
  )
  if (pool.length === 0) return null
  const c = pickRandom(pool)
  if (all.filter((o) => o.n === c.n).length > 1) return null
  return {
    question: `Which Path of Exile 2 currency item does this: "${tidy(c.x)}"?`,
    answer: c.n,
    accepted: nameAccepted(c.n),
  }
}

/**
 * The universal free-win guard, same as gr-trivia's: one check over the finished pair
 * catches every leak direction the per-generator filters miss.
 */
function guard(gen: () => Poe2TriviaQ | null): () => Poe2TriviaQ | null {
  return () => {
    const q = gen()
    if (!q) return null
    const hay = q.question.toLowerCase()
    if (hay.includes(q.answer.toLowerCase())) return null
    if (q.accepted.some((a) => a.length > 3 && hay.includes(a.toLowerCase()))) return null
    return q
  }
}

/** every generator, in the order trivia.ts registers them. */
export const POE2_GENERATORS = [
  genPoe2BaseQuestion,
  genPoe2FlavourQuestion,
  genPoe2AscendancyQuestion,
  genPoe2GemQuestion,
  genPoe2KeystoneQuestion,
  genPoe2CurrencyQuestion,
].map((g) => Object.defineProperty(guard(g), 'name', { value: g.name }))

/** enough fetched cards to quiz from at all — a stale-empty cache must not dead-end a round. */
export function poe2TriviaReady(): boolean {
  return poe2Available()
}
