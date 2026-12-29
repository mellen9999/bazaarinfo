// what an ask is about. the bot carries deep Bazaar data and used to read every ask through it: a
// single shared word ("use", "rare", "family") attached Bazaar cards, closed the web search and had
// the model answer "that's not a Bazaar card" about somebody's Magic pull (live 2026-12-29).
// one reading, shared by the prompt builder, the lookups, the search gate and the reply check. pure.
import { ENTITY_SKIP, GAME_TERMS, OTHER_GAME_RE, STOP_WORDS } from './ai-query'
import { REFERENT_RE } from './ai-referent'
import { distance } from './mtg-sets'
import * as store from './store'

/** bazaar = clearly the Bazaar. open = could be. game = another game or card game. world = anything else */
export type Topic = 'bazaar' | 'open' | 'game' | 'world'

const BAZAAR_RE = /\b(?:baz+a+r\w*|deadzaar|bzdb|multicast|pyg|pygmy|karnok)\b/i
// paper and digital card games, by the words only they use. ripping packs is one of them
const CARD_GAME_RE = /\b(?:p?tcgp?|ccg|mtg|mtga|magic (?:cards?|the gathering|arena|sets?|player)|scryfall|planeswalkers?|edh|precons?|cedh|pauper|hybrid mana|(?:mono|simic|dimir|golgari|azorius|orzhov|izzet|rakdos|gruul|selesnya|boros)(?: (?:deck|control|aggro|tempo|midrange))?|booster (?:packs?|box(?:es)?|drafts?)|boosters|lorcana|yu-?gi-?oh|flesh and blood|gym leader challenge|surveil|(?:fetch|shock|dual|surveil) ?lands?|foil(?:s|ed)?|psa ?\d+|secret lair|card ?market|tcg ?player)\b|\b(?:rip+(?:ed|ing|s)?|crack(?:ed|ing|s)?|open(?:ed|ing|s)?|pull(?:ed|ing|s)?)\b.{0,40}\b(?:packs?|booster|box)\b|\bpack (?:opening|pulls?)\b/i
const MORE_GAMES_RE = /\b(?:pok[eé]mon|pokemon\w*|scarlet.?violet|nintendo|playstation|ps[45]|xbox|steam deck|silksong|hollow knight|arc raiders|expedition 33|clair obscur|helldivers|left 4 dead|l4d2?|half.?life|portal 2|risk of rain|dead cells|isaac|noita|monster train|inscryption|tekken|smash bros|civ(?:ilization)? ?[4-7]|age of empires|aoe ?[24]|rimworld|valheim|borderlands|mass effect|dragon age|resident evil|silent hill|assassin'?s creed|call of duty|cod|battlefield|fifa|eu4|crusader kings|total war|warhammer|roblox|among us|geoguessr|jeopardy)\b/i
export const namesOther = (s: string): boolean => OTHER_GAME_RE.test(s.replace(/(?<!\b(?:in|play|playing|on|of)\s)\blol\b/gi, ' ')) || CARD_GAME_RE.test(s) || MORE_GAMES_RE.test(s)
export const isCardGame = (s: string): boolean => CARD_GAME_RE.test(s) || /\b(?:pok[eé]mon|hearthstone)\b.{0,30}\b(?:cards?|decks?|packs?)\b/i.test(s)

// its own vocabulary: one of these keeps an ask open to the Bazaar however many other words it has
const CORE_RE = /\b(?:win ?rates?|enchant(?:ment|ed|ments|s)?|hero(?:es)?|patch(?: ?notes)?|enraged?|item ?pools?|pygs?|catal[iy]\w*|reagents?|lifesteal|burn|poison|haste|regen|ammo|legendary|flying|expeditions?|(?:small|medium|large) (?:items?|friends?|weapons?)|chests?|items?|merchants?|rerolls?)\b/i

// words that say nothing about the subject, on top of the stop words
const FILLER = new Set(('whats hows whos wheres there their theirs here now rn today tonight yet ever never always again actually yo hey bro man dude ok okay pls plz please lol lmao kekw thanks thx one ones two thing things something anything nothing everything someone anyone '
  + 'roast use used using uses play plays played playing game games win wins won winning lose lost go goes going gone run runs running want wants need needs say said says mean means see look looks looking feel try got getting give gives put let lets say make makes made take takes do doing done work works working '
  + 'good better best bad worse worst great nice cool op strong weak viable worth fun hard easy right wrong sure real really pretty super most more less least much many lot lots few other another same different new old big small high low full long short early late '
  + 'against vs versus into onto off out over under up down through between without within because cause while until during since per via instead only even just both either every each all any no not dont doesnt isnt arent cant wont didnt yes yeah nah '
  + 'when where why which who whom whose how what card cards item items hero heroes monster monsters mob mobs skill skills build builds deck decks set sets tier tiers list rank ranking ranked level levels stat stats number numbers effect effects synergy synergies combo combos start starts end ends turn turns round rounds time times point points '
  + 'explain show tell find name names called call describe compare rate recommend suggest think thoughts opinion opinions favorite favourite people person guys player players chat bot stream kripp').split(' '))
const wordsOf = (q: string) => q.toLowerCase().replace(/@\w+/g, ' ').replace(/['’]s\b/g, '').replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** a Bazaar name of two words or more, or a hero, written in the ask */
function namesBazaarThing(words: string[]): { strong: boolean; used: Set<number> } {
  const used = new Set<number>()
  let strong = false
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      if (used.has(i)) continue
      const phrase = words.slice(i, i + n).join(' ')
      if (n === 1 && (phrase.length < 3 || STOP_WORDS.has(phrase) || ENTITY_SKIP.has(phrase) || FILLER.has(phrase))) continue
      const hero = n === 1 && phrase !== 'mac' && !!store.findExactHero(phrase)
      // the whole title, never a part of one: "the 12 apostles" is not a monster
      const whole = [store.exact(phrase), store.findMonsterExact(phrase), store.findEventExact(phrase)].some((c) => !!c && wordsOf(c.Title).join(' ') === phrase)
      if (!hero && !whole && !(n === 1 && store.findTagName(phrase))) continue
      if (hero || n > 1) strong = true
      for (let j = i; j < i + n; j++) used.add(j)
    }
  }
  return { strong, used }
}

/** a two-word card or monster name typed with a slip ("security blanked") */
function nearlyNames(words: string[]): boolean {
  const titles = store.getAllTitles()
  for (let i = 0; i + 2 <= words.length; i++) {
    const [a, b] = [words[i], words[i + 1]]
    if (a.length + b.length < 9 || STOP_WORDS.has(a) || STOP_WORDS.has(b) || FILLER.has(a) || FILLER.has(b)) continue
    const phrase = `${a} ${b}`
    if (titles.some((t) => t[0].toLowerCase() === a[0] && Math.abs(t.length - phrase.length) <= 1 && t.includes(' ') && distance(t.toLowerCase(), phrase) <= 1)) return true
  }
  return false
}

/** the words of an ask the Bazaar has no reading for: what is left names some other subject */
export function strangeWords(query: string): string[] {
  const words = wordsOf(query)
  const { used } = namesBazaarThing(words)
  return words.filter((w, i) => !used.has(i) && w.length >= 3 && !/^\d+$/.test(w) && !STOP_WORDS.has(w) && !FILLER.has(w) && !GAME_TERMS.test(w) && !store.isDynamicGameTerm(w))
}

const pointer = (q: string) => REFERENT_RE.test(q) && q.trim().split(/\s+/).length <= 9

/**
 * `lines`: the chat lines the ask points at (ai-referent.ts), [] when it carries its own subject.
 * `onBazaar`: the stream is on the Bazaar, where a shared word most likely means the game.
 */
export function askTopic(query: string, lines: string[] = [], onBazaar = false): Topic {
  if (BAZAAR_RE.test(query)) return 'bazaar'
  const words = wordsOf(query)
  const { strong, used } = namesBazaarThing(words)
  if (strong) return 'bazaar'
  if (namesOther(query)) return 'game'
  // two bare words, one of them out of a card title: most likely a card by a name it doesn't have
  if (store.isMissingCardName(query) || (words.length === 2 && !query.includes('?') && words.some((w) => w.length >= 5 && !FILLER.has(w) && !STOP_WORDS.has(w) && store.cardsWithWord(w).length > 0))) return 'open'
  const strange = strangeWords(query)
  if (pointer(query) && lines.length && !strange.length) {
    const said = lines.join(' \n ')
    if (BAZAAR_RE.test(said) || lines.some((l) => namesBazaarThing(wordsOf(l)).strong)) return 'bazaar'
    if (namesOther(said)) return 'game'
  }
  if (pointer(query) && !strange.length) return 'open'
  const gameish = used.size > 0 || CORE_RE.test(query) || GAME_TERMS.test(query) || store.isDynamicGameTerm(query)
  if (!gameish) return 'world'
  return strange.length >= (onBazaar ? 4 : 2) && !CORE_RE.test(query) && !nearlyNames(words) ? 'world' : 'open'
}

export const offBazaar = (t: Topic): boolean => t === 'game' || t === 'world'

const BAZAAR_LINES = new RegExp(`^(?:The Bazaar|The Dragons|Instrument|Karnok|Vanessa|Dooley|Pygmalien|Mak|Jules|Stelle)\\b`)
/** background lines that still belong beside an ask about something else: people, not Bazaar heroes */
export const otherKnowledge = (lines: string[]): string[] => lines.filter((l) => !BAZAAR_LINES.test(l))

/** the prompt line that says what the ask is about. '' when it is the Bazaar, or could be */
export function topicLine(t: Topic, lines: string[]): string {
  if (t !== 'game') return ''
  return lines.length
    ? '\nTopic: another game, the one chat was just talking about (see Referent). Answer about that.'
    : '\nTopic: another game. Answer about that game.'
}

// --- the reply: no Bazaar brought into an answer about something else ---

const SITE = String.raw`(?:bazaardb(?:\.gg)?|bzdb(?:\.to)?)`
const NO = String.raw`(?:not|isn'?t|aren'?t|ain'?t|wasn'?t|no|never|zero|nothing|outside|beyond|won'?t|doesn'?t|don'?t|can'?t|cannot)`
// "that's not a Bazaar card", "no bazaar data fixes that", "zero synergy with anything in this game"
const DENIES = new RegExp(String.raw`\b${NO}\b(?:(?! - )[^.!?;—–]){0,30}\bbazaar\b(?!\s+(?:today|tonight|right now|stream))|\b(?:no|zero)\b[^.!?;,]{0,30}\bsynerg(?:y|ies)\b|\b(?:not|isn'?t|outside)\s+(?:really\s+)?my\s+(?:lane|territory)\b`, 'i')
const SITE_RE = new RegExp(String.raw`\b${SITE}`, 'i')
const ABOUT_BOT_RE = /\b(?:you|u|ur|your|yourself|bot)\b.*\b(?:data\w*|source|info|made|built|build|works?|api|site|website|links?|code|get)\b|\b(?:links?|website|url)\b/i
// the thing itself: an ask that might be about a card, told it is no question for this bot
const NOT_A_QUESTION = /\b(?:not|isn'?t)\s+(?:a\s+|an\s+)?bazaar\s+(?:question|thing|topic|fact|matter)\b/i

// what the streamer plays is a true answer that names the Bazaar
const ABOUT_STREAM_RE = /\b(?:kripp\w*|krip|stream\w*|he|she|they|mellen|play(?:s|ing|ed)?)\b/i

function strays(clause: string, t: Topic, said: string): boolean {
  if (!offBazaar(t)) return NOT_A_QUESTION.test(clause)
  return DENIES.test(clause) || SITE_RE.test(clause) || (t === 'game' && !ABOUT_STREAM_RE.test(said) && /\bbazaar\b/i.test(clause))
}

/**
 * The reply without the clauses that drag the Bazaar in, or null when it has none. `said` is the ask
 * and the lines it points at: when they bring the Bazaar up, so may the reply.
 */
export function withoutBazaar(reply: string, t: Topic, said: string): string | null {
  if (BAZAAR_RE.test(said) || ABOUT_BOT_RE.test(said) || !strays(reply, t, said)) return null
  const parts = reply.split(/((?<=[.!?])\s+|\s*[—–]\s*|\s+-+\s+|;\s+|,\s+(?=(?:and|but|so|no|not|zero|just|that'?s|it'?s|this|which|bazaardb|bzdb|don'?t|doesn'?t|isn'?t|otherwise)\b))/i)
  let out = ''
  let cut = false
  for (let i = 0; i < parts.length; i += 2) {
    // what hangs off a cut clause by a comma goes with it ("not a Bazaar card, that's TCG pulls")
    cut = strays(parts[i], t, said) || (cut && parts[i - 1].startsWith(','))
    if (!cut) out += parts[i] + (parts[i + 1] ?? '')
  }
  const kept = out.trim().replace(/(?:\s*[-,;—–])+$/, '').replace(/^(?:and|but|so)\s+/i, '').trim()
  // somebody was given a crisis line: never trade that for a tidier reply
  return /\b988\b|\b(?:crisis|suicide) (?:line|hotline)|\bhotline\b/i.test(reply) && !stillAnswers(kept, reply) ? null : kept
}
/** enough of the answer is left to post it as it is */
export const stillAnswers = (kept: string, reply: string): boolean => kept.length >= 30 && kept.length >= reply.length * 0.45

export const OFF_BAZAAR_HINT = 'This ask is not about The Bazaar. Answer the thing they asked about, from what you know for certain or what is in context. Leave The Bazaar, its heroes and its card site out entirely: no "not a Bazaar card", no comparison. If you do not know, say "not sure" about that thing itself.'
