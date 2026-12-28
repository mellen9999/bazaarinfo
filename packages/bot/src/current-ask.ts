import { ARITHMETIC_RE, EXCLAIM_RE, FACT_PHRASE_RE, OPINION_RE, QUESTION_RE } from './ask-shape'

// is this a question whose answer can change: a price, a score, a release, the news, a patch,
// a date, who holds a title now? those are looked up before the model may answer, always. until
// 2026-12-24 "search first" was only advice, and in four days the model took it 16 times out of 55.
const PRICE = /\b(?:prices?|worth|costs?|how much (?:is|are|does|do|for)|msrp|sell(?:s|ing)? for|go(?:es|ing)? for|on sale|discount(?:ed)?|in stock|exchange rate|free to play|f2p|(?:is|are) (?:\S+ ){0,5}(?<!\bfor )free)\b/i
const EVENT = /\b(?:release(?:d|s| date)?|com(?:es?|ing) out|came out|out yet|launch(?:es|ed|ing)?|scores?|who won|who'?s winning|did .{2,40} win|news|headlines|standings|nominees?|nominated|announced|delayed|cancell?ed|shut(?:ting)? down|maintenance|servers? down|outage|premieres?|air(?:s|ing) (?:on|next)|tour dates?|election|trailer|who will win|what'?s new (?:with|in|on|about|for)|(?:happening|going on|up) with|is there (?:a |an |any )?new|any (?:word|updates?) (?:on|about)|any (?:new )?infos? on (?:the )?(?:next|new|upcoming))\b/i
// a promo, a tie-in, a limited menu item: here for a few weeks, in some countries. live 2026-12-27
// "does mcdonalds have a spy x family promo going on in america" was answered "can't confirm" unsearched
const PROMO = new RegExp([
  String.raw`\b(?:promos?|promotions?|promotional|coupons?|vouchers?|bogo|happy meals?|giveaways?|collabs?|collaborations?|tie[- ]?ins?|limited[- ]time|pop[- ]?up (?:shop|store|cafe)|black friday|cyber monday|twitch drops)\b`,
  String.raw`\b(?:any|good|best|have|having|has|a|the) (?:\S+ ){0,3}(?:deals|sales?) (?:on|at|for|in|going|right now|rn|today)\b`,
  String.raw`\b(?:on|off) the menu\b`,
  String.raw`\b(?:does|do|did|is|are) (?!(?:you|u|he|she|they|we|i|it|that|this|anyone|anybody)\b)\S.{1,40}? (?:have|has|got|sell(?:ing)?|serv(?:e|ing)|carry(?:ing)?|offer(?:ing)?|giving (?:out|away)|give (?:out|away)|doing|do) .{0,50}\b(?:meals?|menu|merch|freebies?)\b`,
  String.raw`\b(?:is|are) (?!(?:he|she|it|they|you|u|that|this|your|ur|my)\b)\S.{1,40} back (?:at|in stores|on the menu|for (?:a )?limited)\b`,
].join('|'), 'i')
const PATCH = /\b(?:patch(?:es|ed)?|hotfix|nerf(?:s|ed)?|buff(?:s|ed)?|update[sd]?|(?:latest|current|newest) version|meta|tier ?list|season|expansion|dlc|roadmap|promo codes?)\b/i
const NOW = /\b(?:current(?:ly)?|right now|rn|today|tonight|tomorrow|yesterday|this (?:week|weekend|month|year|season)|last (?:night|week|month|game|match)|recent(?:ly)?|latest|newest|upcoming|nowadays|these days|at the moment|as of|so far|any ?more|still|yet|new .{1,30} (?:called|named)|how long has)\b/i
const HOLDER = /\b(?:president|prime minister|ceo|chancellor|pope|king of|queen of|champions?|world record|record holder|richest|most (?:popular|played|watched|viewed|subscribed|streamed|expensive)|top (?:\d+|five|ten)|number one|how old is|how many (?:people|players|subs|subscribers|followers|viewers|employees|world cups|titles|championships|trophies|rings)|net worth|population|(?:is|are) .{2,40} (?:alive|dead|married|open|closed|down|available|banned|playable)|did .{2,40} (?:die|pass away|break up|divorce|retire)|(?:has|have) .{2,40} (?:died|released|launched|retired))\b/i
const WHEN = /^\s*(?:so\s+|and\s+|hey\s+)?(?:when(?:'?s| is| are| does| do| will| did| can)|how long (?:till|until|til|before|is left)|how many days (?:till|until|til)|what (?:day|date|time) (?:is|does|do|are))\b/i

// not the world: this chat, its people, the bot, and the asker's own life
const HERE = /\b(?:chat(?:ters?)?|kripp\w*|krip|mellen|streams?|streaming|vods?|emotes?|trivia|leaderboard|my (?:points|score|rank)|channel points|shirt|run|board|overlay|vegan|this bot|the bot)\b/i
const SELF = /\b(?:are|r|do|did|can|could|would|will|were|have|should|if)\s+(?:you|u|ya)\b(?!\s+(?:know|have|tell|look|check|find|search|see if|got|think))|\b(?:your|ur|yourself|you'?re|youre)\b/i
const MINE = /\b(?:i|i'?m|im|my|me|we|us|our)\b/i
const ASKS_BOT = /\b(?:do|can|could|would)\s+(?:you|u)\s+(?:know|have|tell|look|check|find|search|see|got)\b|\btell me\b/i
const HYPOTHETICAL = /\b(?:would you rather|let'?s say|imagine|if (?:i|you|we|he|she|they|kripp)|pretend|what if|write|make a|say something|haiku|poem|pasta|clankers?|take over|still (?:the )?(?:good|op|strong|best\w*|broken|viable))\b/i

// a fact ask that opens with no question word: "any news on X", "latest episode of X"
const OPENER = /^\s*(?:(?:hey|yo|so|ok|and)\s+)?(?:any(?:thing)?|latest|newest|current|last|next)\s+\S+/i

// the words of an ask that name no subject: strip them and what is left is what it is about
const FILLER = new Set(('any anything new news newest latest current next last upcoming recent live active update updates info infos word patch patches notes note hotfix version event events season seasons hero heroes '
  + 'content expansion expedition change changes changed drop drops dropping release releases releasing released land lands landing come comes coming out end ends start starts started begin begins happening going whats whos what is are was the a an this that these it its in on for of to with about and or do does did will when where who which how long till until '
  + 'there here now rn right today tonight yet still so far hey yo bro man dude ok okay please pls plz lol lmao tell me you u know we i can get got have has be been up game games bazaar the thing things winning wins win won leading leader first top score scores points trivia').split(' '))

/** the ask is about something the bot's own sections don't cover: "news on clint eastwood", not "any news" */
export function namesSomethingElse(query: string, known: (w: string) => boolean = () => false): boolean {
  return query.replace(/[’']s\b/g, '').split(/[^\p{L}\p{N}]+/u).some((w) => w.length > 2 && !/^\d+$/.test(w) && !FILLER.has(w.toLowerCase()) && !known(w))
}

/** what makes an ask's answer go out of date; null when a memory answer is fine */
export type CurrentKind = 'price' | 'event' | 'promo' | 'holder' | 'patch' | 'now' | 'when'

export const isCurrentAsk = (query: string): boolean => currentKind(query) !== null

export function currentKind(query: string): CurrentKind | null {
  const q = query.trim()
  if (q.split(/\s+/).length < 2 || q.length > 220 || ARITHMETIC_RE.test(q) || EXCLAIM_RE.test(q)) return null
  if (!(QUESTION_RE.test(q) || FACT_PHRASE_RE.test(q) || OPENER.test(q))) return null
  if (HYPOTHETICAL.test(q) || OPINION_RE.test(q) || HERE.test(q) || SELF.test(q)) return null
  if (EVENT.test(q)) return 'event'
  if (PROMO.test(q)) return 'promo'
  if (/^\s*why\b/i.test(q)) return null // a reason, not a fact that moves
  if (PRICE.test(q)) return 'price'
  if (HOLDER.test(q)) return 'holder'
  if (MINE.test(q.replace(ASKS_BOT, ' '))) return null
  return PATCH.test(q) ? 'patch' : NOW.test(q) ? 'now' : WHEN.test(q) ? 'when' : null
}
