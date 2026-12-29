// is a looked-up name what the asker meant? a card lookup is loose on purpose (typos, half names),
// which is wrong for a plain question: "what are shaders" was answered "did you mean: Knightshade's
// Package?" and "what is steam" with Steam Ladle (live 2026-12-29). pure.
import { distance } from './mtg-sets'

const LEAD = String.raw`^(?:(?:so|ok|okay|hey|yo|wait|um+|uh+|but|and|bro|dude)[\s,]+)*`
const WHAT_IS = new RegExp(LEAD + String.raw`(?:(?:what|wat|wut|wtf)(?:\s+(?:exactly|even|the (?:hell|fuck|heck)))?(?:['’]?s|['’]?re|\s+(?:is|are|r|was|were))\s|define\s|(?:the\s+)?(?:meaning|definition) of\s|tell me about\s)|\s(?:meaning|definition)[?!. ]*$`, 'i')
const ASKS = new RegExp(LEAD + String.raw`(?:is|are|was|were|do|does|did|can|could|will|would|should|has|have|why|how|who|whos|when|which)\s+\S+\s+\S`, 'i')
// said outright: the game's own words around a name mean the card, however the ask is put
const CARD_WORDS = /\b(?:bazaar|items?|cards?|skills?|monsters?|mobs?|merchants?|events?|encounters?|enchant(?:s|ed|ments?)?)\b/i

/** "what is X", "define X": answered by a card only when X is that card's name */
export const asksWhatItIs = (q: string): boolean => WHAT_IS.test(q) && !CARD_WORDS.test(q)
/** "is coffee a drug", "why do cats purr": a card's text line never answers these */
export const asksAbout = (q: string): boolean => ASKS.test(q) && !CARD_WORDS.test(q)

const words = (s: string): string[] => s.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/['’]s\b/g, 's').replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w && !/^(?:a|an|the|of)$/.test(w))
const maxSlips = (n: number): number => (n < 5 ? 0 : n < 7 ? 1 : 2)
// one slip per typed word at most two, and the first letter is nearly always right
const typo = (typed: string, name: string): boolean => typed[0] === name[0] && Math.abs(typed.length - name.length) <= 2 && distance(typed, name) <= maxSlips(typed.length)

/** the whole name (or two words of it and more), plural or spaced differently. `slips` also allows a typo */
export function namesTitle(query: string, title: string, slips = true): boolean {
  const q = words(query)
  const t = words(title)
  if (!q.length || !t.length) return false
  const [a, b] = [q.join(''), t.join('')]
  if (a === b || a === `${b}s` || `${a}s` === b) return true
  if (slips && typo(a, b)) return true
  return q.length > 1 && q.every((w) => t.some((x) => w === x || `${w}s` === x || w === `${x}s` || (slips && typo(w, x))))
}

/** every word of the name is in the ask: "where is the runic axe sold" */
export function saysTitle(query: string, title: string): boolean {
  const q = words(query)
  return words(title).every((w) => q.some((x) => x === w || `${w}s` === x || typo(x, w)))
}

/** worth a "did you mean": a slip of the name, or a word of it cut short ("boat" for Rowboat) */
export function couldMean(query: string, title: string): boolean {
  if (namesTitle(query, title)) return true
  const q = words(query)
  const t = words(title)
  if (query.length >= 6 && distance(q.join(''), t.join('')) <= 1) return true
  return q.length > 0 && q.every((w) => t.some((x) => typo(w, x) || (w.length >= 3 && x.startsWith(w)) || (w.length >= 4 && x.endsWith(w)) || (q.length > 1 && x.startsWith(w))))
}
