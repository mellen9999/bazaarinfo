// what a card ask is about, read out of chat phrasing. pure.
export const PRICE_ASK_RE = /\b(?:prices?|worth|costs?|how much|value[sd]?|sell(?:s|ing)? for|go(?:es)? for|msrp)\b/i
// "how much sleep is very good", "how much water should i drink": an amount, and no price word near it
const AMOUNT_RE = /\bhow much\s+(?:\p{L}+\s+){1,3}(?:(?:is|are)\s+(?:(?:very|too|really|actually|considered)\s+)*(?:good|enough|healthy|unhealthy|bad|ok|okay|normal|ideal|needed|recommended|perfect|safe|much|left)\b|(?:do|does|should|can|must|could)\s+(?:i|you|u|we|people|someone|a person|humans?|adults?)\s+(?:need|get|drink|eat|sleep|take|have|do|use)\b)/iu
const MONEY_RE = /\b(?:prices?|worth|costs?|value[sd]?|sell(?:s|ing)? for|go(?:es)? for|msrp|money|cash|gold|\$)\b/i
/** the ask is about what something costs, not how much of it */
export const isPriceAsk = (q: string): boolean => PRICE_ASK_RE.test(q) && !(AMOUNT_RE.test(q) && !MONEY_RE.test(q))
/** which set, which number, which rarity: the facts a card is asked for besides its price */
export const FACT_ASK_RE = /\b(?:what|which|whats)\s+(?:mtg\s+|magic\s+)?(?:sets?|expansions?)\b|\bcollector'?s?\s*(?:number|num|no)\b|\bcard\s+number\b|\b(?:re)?print(?:ed|ings?|s)\b|\brarity\b|\bmana\s+(?:cost|value)\b/i
/** asks whose answer needs the full list of sets the card is in */
export const SETS_ASK_RE = /\bsets?\b|\bexpansions?\b|\b(?:re)?print(?:ed|ings?|s)\b/i
/** the ask means a card already on the table: "how much is it", "the alliances one" */
export const POINTS_RE = /\b(?:it|its|it's|that|this|the card|ones?|version|printing|copy|edition)\b/i

const LEAD = 'what whats what\'s which is are was were does do did has have been can could you u tell me us know hey yo so and but of be card cards mtg scryfall much copy copies'
const LEAD_HARD = `${LEAD} how about would will for from in on at to by with one ones set sets it its it's that this them they right now current currently still again go i we`
// "will", "away", "again" end real names, so they are not here
const TAIL = `${LEAD} how about for from in on at to by with one ones set sets it its it's that this them they right now current currently still go i we rn today atm ever please pls plz lol lmao kekw usd dollars bucks market expansion edition version printing forget forgot idk remember think goes going sell sells selling number`
const toSet = (s: string) => new Set(s.split(' '))
const LEADS = toSet(LEAD)
const LEADS_HARD = toSet(LEAD_HARD)
const TAILS = toSet(TAIL)
const ARTICLES = new Set(['a', 'an', 'the'])
const bare = (w: string) => w.toLowerCase().replace(/’/g, "'").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')

/**
 * Drop ask words from both ends, never the middle ("force OF will" is one name). `hard` also
 * drops leading words that open real card names ("Go for the Throat", "The One Ring"), so
 * callers try the gentle reading first. a leading article stays for "the dark", which is a set.
 */
export function trimEdges(s: string, hard = false): string {
  const w = s.split(/\s+/).filter((x) => bare(x))
  const lead = hard ? LEADS_HARD : LEADS
  while (w.length && TAILS.has(bare(w[w.length - 1]))) w.pop()
  while (w.length && (lead.has(bare(w[0])) || (ARTICLES.has(bare(w[0])) && w.length > 1 && lead.has(bare(w[1]))))) w.shift()
  if (w.length === 1 && ARTICLES.has(bare(w[0]))) return ''
  return w.join(' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
}

const TAIL_NOISE = /(?:\s+(?:right now|rn|now|today|currently|atm|these days|please|pls|plz|lol|lmao|usd|again|i forget|i forgot|idk))+\s*$/i
const PRICE_TAIL = /\s(?:worth|prices?|costs?|value|(?:go(?:es|ing)?|sell(?:s|ing)?)\s+for)\s*$/i
const HOW_MUCH = /\bhow much\s+(?:money\s+)?(?:(?:is|are|does|do|would|was|were|did|for)\b)?/i
const PRICE_OF = /\b(?:prices?|costs?|value|msrp)\s+(?:of|for|on)\b/i
const FACT_WORDS = /\b(?:(?:from|in)\s+)?(?:what|which|whats)\s+(?:mtg\s+|magic\s+)?(?:sets?|expansions?)\b|\bcollector'?s?\s*(?:number|num|no)\b|\bcard\s+number\b|\brarity\b|\bmana\s+(?:cost|value)\b|\b(?:re)?print(?:ed|ings?|s)\b|\bmagic:?(?: the gathering| cards?)\b/gi

/** the ask with its question taken out: "how much is price of progress worth" → "price of progress" */
export function askText(query: string): string {
  const q = ` ${query.replace(/@\w+/g, ' ').replace(/[?!"“”`;]+|[.,:]+(?=\s|$)(?!\s+\S)/g, ' ')} `.replace(TAIL_NOISE, ' ')
  // one way of asking the price comes out ("how much … worth" is one), so a price word that is
  // part of a card name survives it
  let out = q.replace(HOW_MUCH, ' ').replace(PRICE_TAIL, ' ')
  if (out === q) out = q.replace(PRICE_OF, ' ')
  if (out === q) out = q.replace(PRICE_ASK_RE, ' ')
  return out.replace(FACT_WORDS, ' ').replace(/\s+/g, ' ').trim()
}
