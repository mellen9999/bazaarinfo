// pre-send grounding check.
//
// every existing stat guard (STAT_FACT / STAT_BARE / ITEM_IDENTITY_CLAIM) is gated on
// !hasGameData — they catch the model inventing numbers out of thin air. the inverse case
// was unguarded: when a card IS in context, nothing compared the numbers in the reply to
// the numbers in the card. that is the one class of claim the bot is supposed to be
// authoritative about, and the only one with an in-process source of truth.
//
// deterministic on purpose. a second model call cannot verify open-domain claims (amiga
// prices, art history) — it shares the same knowledge and the same failure modes — and it
// would put an API round-trip in front of every reply, which the freshness gate then drops.
// so: check what is checkable, in microseconds, and leave the rest to the prompt.

import { CLOCK_HEAD, CLOCK_NOTE, ET_TAIL, parseClockTimes } from './clock'
import { STAT_WORDS } from './stat-words'

// a number is only a claim when it sits against a stat word. "season 2", "$20", "day 5 of
// the run" and "2 items" must all survive — the bot talks about numbers constantly.
const STAT_WORD = STAT_WORDS
// verb + plural forms matter — the model writes "heals 85" far more often than "heal 85"
const STAT = `(?:${STAT_WORD})(?:e?s|ed|ing)?`
const CLAIM_AFTER = new RegExp(`\\b(\\d+(?:\\.\\d+)?)\\s*%?\\s*${STAT}\\b`, 'gi')
const CLAIM_BEFORE = new RegExp(`\\b${STAT}\\s*(?:of|is|at|to|for)?\\s*(\\d+(?:\\.\\d+)?)`, 'gi')
// a game with its own vocabulary (poe2) widens the claim words for that check only
function claimRes(extraWords?: string): RegExp[] {
  if (!extraWords) return [CLAIM_AFTER, CLAIM_BEFORE]
  const stat = `(?:${STAT_WORD}|${extraWords})(?:e?s|ed|ing)?`
  return [
    new RegExp(`\\b(\\d+(?:\\.\\d+)?)\\s*%?\\s*${stat}\\b`, 'gi'),
    new RegExp(`\\b${stat}\\s*(?:of|is|at|to|for)?\\s*(\\d+(?:\\.\\d+)?)`, 'gi'),
  ]
}

// numbers that are never stat claims even when a stat word is nearby
const NEVER_A_STAT = /^(?:19|20)\d\d$/

/**
 * numbers the reply asserts as game stats that appear nowhere in the injected context.
 *
 * the grounded set is the WHOLE user message, not just the Game data block — the query, the
 * standings, the patch notes and chat all carry legitimate numbers, and a false positive
 * here costs a good answer. precision over recall by design.
 */
// a reply citing a source it never had: "the data shows", "according to my database" with
// no Game data section in the prompt. catches both "the data shows X" and "X is in the data
// pull alongside Y". a REAL web search is the one exception — "according to my search" is
// then the truth, so only that alternative is waived, never "the data says".
export const FAKE_DATA_PATTERN = /\b(game data|the data|the db|the database|the wiki|the tooltip|in my data|in the data|the data pull|in the data pull)\b.{0,30}\b(has|says?|shows?|contains?|literally|includes|lists|reads?|exactly|hints?|points? to|under|tagged|listed|labeled|marked|categor\w*)\b|\b(has|says?|shows?|reads?|listed|tagged|appears?|found|showed up|popped up|just (showed|popped|appeared))\b.{0,40}\b(in (?:the )?(?:game )?data(?: pull)?|in the (?:db|database|wiki|tooltip))\b|\b(based on|according to|looking at)\s+(the|my)\s+(data|records|stats|search|database)\b|\bitems?\s+tagged\b|\btagged\s+(as|in)\s+["“]?\w/i
const REAL_SEARCH_REF = /\b(based on|according to|looking at)\s+(the|my)\s+search(?:es| results?)?\b/gi

export function hasFabricatedDataRef(text: string, hasGameData: boolean, searched = false): boolean {
  if (hasGameData) return false
  const t = searched ? text.replace(REAL_SEARCH_REF, '') : text
  return FAKE_DATA_PATTERN.test(t)
}

export function findUngroundedStats(reply: string, context: string, extraWords?: string): string[] {
  const grounded = new Set((context.match(/\d+(?:\.\d+)?/g) ?? []))
  const bad = new Set<string>()
  for (const re of claimRes(extraWords)) {
    re.lastIndex = 0
    for (const m of reply.matchAll(re)) {
      const n = m[1]
      if (NEVER_A_STAT.test(n) || grounded.has(n)) continue
      // a tenth that rounds onto a grounded whole ("7.5s" off a "7" cooldown) is derived,
      // not invented — the model does unit math and we are not here to police arithmetic.
      if (n.includes('.') && grounded.has(n.split('.')[0])) continue
      bad.add(n)
    }
  }
  return [...bad]
}

// denying it can see the board. same doctrine as SCHEDULE_DENIAL: only a lie when the
// capability is actually present, so the caller checks this ONLY when a live board was
// injected. with no board in context "i only see chat" is the honest answer and must ship.
export const BOARD_DENIAL = /\b(?:i\s+(?:can'?t|cannot|don'?t)\s+(?:actually\s+)?see\s+(?:your|his|her|their|the|any)\s+(?:board|screen|build|run|stream|game)|(?:i\s+)?only\s+see\s+(?:the\s+)?chat|(?:i\s+)?just\s+see\s+chat|no\s+(?:eyes|view|read)\s+on\s+(?:the|his|her|their|your)\s+(?:board|screen|run|stream)|not\s+connected\s+(?:enough\s+)?to\s+see|someone\s+with\s+eyes\s+on\s+the\s+stream)\b/i

export function deniesBoardSight(reply: string): boolean {
  return BOARD_DENIAL.test(reply)
}

/**
 * the live-board line as the model actually received it, or '' when it didn't.
 *
 * read back out of the assembled context rather than trusted from the builder: the ambient
 * section is evictable, and a board the budget dropped is a board the model never saw. both
 * framings (direct and ambient) start the line with "Live board".
 */
export function extractBoardLine(context: string): string {
  return /^Live board[^\n]*$/m.exec(context)?.[0] ?? ''
}

const TIER = 'bronze|silver|gold|diamond|legendary'

/**
 * a tier or enchantment pinned to a card that is on the live board.
 *
 * the companion's frames carry card NAMES and nothing else — the game log has never
 * exposed live tiers or enchantments. so any "his skirt is gold by now" is invention
 * dressed as observation, which is the most credible kind of wrong the bot can produce.
 *
 * only meaningful when no card data was injected: a chatter asking "what does diamond
 * pumpkin do" gets a real card block, and answering from it is correct even mid-run.
 */
export function findLiveTierClaims(reply: string, boardLine: string): string[] {
  if (!boardLine) return []
  // card names off the injected line: everything before the trailing honesty sentence,
  // minus the "Live board (...)" header and the "xN" duplicate markers.
  const body = boardLine.split('. Card names are real')[0].replace(/^[^:]*:/, '')
  const names = body
    .split(/[,;.]/)
    .map((n) => n.replace(/\bx\d+\b/g, '').replace(/^\s*(?:skills|opponent this fight)\s*:?/i, '').trim())
    .filter((n) => n.length > 3)
  const hits = new Set<string>()
  for (const name of names) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // tier within a short window either side of the card name — "gold skirt", "skirt is gold".
    // the window cannot cross a comma or clause break: "LICK the tour bus, LICK diamond" is
    // two separate targets, and reading it as a tier claim cost a retry on a real reply.
    const near = new RegExp(`(?:\\b(?:${TIER})\\b[^.!?,;—]{0,20}${esc}|${esc}[^.!?,;—]{0,20}\\b(?:${TIER})\\b)`, 'i')
    if (near.test(reply)) hits.add(name)
  }
  return [...hits]
}

// --- sounding human ---
//
// measured over 2500 shipped replies: 46.6% contained an em-dash and 43% were the exact
// same sentence shape — a clause, an em-dash, a second clause. a quarter of all replies sat
// inside a run of three or more in a row, and the longest run was SEVENTEEN. no regular in a
// twitch chat writes seventeen messages with identical punctuation; the metronome is the
// tell, far more than any individual word choice.
//
// the em-dash itself is fine — deadpan understatement leans on it. the STREAK is the defect,
// so that is what's measured, and the model is asked to vary before the call rather than
// after (a nudge costs nothing, a retry costs a round-trip).
// both glyphs: shipped replies carry " - " since the em-dash became keyboard-plain
// (ai-sanitize plainDashes), and the streak is the same shape either way.
const DASH_CLAUSE = /^(?:[^—]{10,},?\s*—\s*.{10,}|(?:(?!\s-\s).){10,}\s-\s.{10,})$/

export function isDashClause(text: string): boolean {
  return DASH_CLAUSE.test(text.trim())
}

/** how many of the most recent replies in a row share that one shape. `recent` is oldest-first. */
export function monotonyStreak(recent: string[]): number {
  let n = 0
  for (let i = recent.length - 1; i >= 0; i--) {
    if (!isDashClause(recent[i])) break
    n++
  }
  return n
}

// --- clock times ---

/**
 * times of day in the reply that appear nowhere in the context, checked only when a Clock
 * section was injected. every time it states is computed, so a reply time with no source is
 * the model doing timezone math again. lenient on purpose: anything near ANY context time
 * passes (15 min, an hour for a bare "2pm"), so a rounded or relayed time never retries.
 *
 * a Clock note (no section) means the zone asked about is unknown, and the only clock in the
 * context is ET. live 2026-12-12 "what time is it for mellen?" got "10:54am" — the ET clock,
 * three hours off. there a time passes only when it is tagged ET or the asker typed it.
 */
export function findWrongClockTimes(reply: string, context: string, query = ''): string[] {
  const noted = !context.includes(CLOCK_HEAD) && context.includes(CLOCK_NOTE)
  if (!noted && !context.includes(CLOCK_HEAD)) return []
  const known = parseClockTimes(noted ? query : context).flatMap((t) => t.mins)
  const near = (a: number, b: number, tol: number) => {
    const d = Math.abs(a - b) % 1440
    return Math.min(d, 1440 - d) <= tol
  }
  return parseClockTimes(reply)
    .filter((t) => !(noted && ET_TAIL.test(reply.slice(t.end))))
    .filter((t) => !t.mins.some((m) => known.some((k) => near(m, k, t.hourOnly ? 60 : 15))))
    .map((t) => t.raw.trim())
}

const WEEKDAYS = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday'
// only an assertion about TODAY. "next stream is wednesday" is a different sentence and
// must stay legal — the schedule line is allowed to name any day it likes.
const TODAY_CLAIM = new RegExp(`\\b(?:today\\s+is|today'?s|it\\s+is|it'?s)\\s+(?:a\\s+|another\\s+)?(${WEEKDAYS})\\b`, 'i')
const CLOCK_LINE = new RegExp(`Right now:\\s*(${WEEKDAYS})`, 'i')

/**
 * repair a reply that claims today is the wrong weekday, in place.
 *
 * the rewrite is surgical — only the day inside the today-claim moves. "next stream is
 * thursday, and today's monday" must not have its thursday rewritten, so this cannot be
 * done with a replace of the first weekday it finds.
 *
 * returns the corrected reply and the day it was corrected to, or null when nothing is wrong.
 */
export function correctClockClaim(reply: string, context: string): { text: string; day: string } | null {
  const claim = TODAY_CLAIM.exec(reply)
  if (!claim) return null
  const now = CLOCK_LINE.exec(context)
  if (!now) return null
  const day = now[1].toLowerCase()
  if (claim[1].toLowerCase() === day) return null
  // claim.index + the offset of the day WITHIN the matched phrase — the phrase is what was
  // matched, so its own last occurrence of the wrong day is the one to swap.
  const at = claim.index + claim[0].lastIndexOf(claim[1])
  return { text: reply.slice(0, at) + day + reply.slice(at + claim[1].length), day }
}

// --- hero item claims ---
//
// "mak - proboscis, stelle - telescope, jules - kindling" shipped to kripp's chat: proboscis is
// a Common card, the other two don't exist. the numbers guards can't see it (no numbers), and
// a multi-hero ask resolves to one hero's data at most, so the model filled the rest from
// memory. the dump knows every card's owners, so ownership is checkable — check it.

export interface CardLookup {
  /** exact card title (case-insensitive) → its owners, or undefined */
  find: (name: string) => { Title: string; Heroes: string[] } | undefined
  /** a hero name or alias → canonical hero */
  hero: (word: string) => string | undefined
  /** a word the game itself uses (tag, keyword, hero) — never an invented card name */
  isTerm: (word: string) => boolean
}

// openers that make the phrase a description, not a card: "karnok - any cheap weapon"
const GENERIC_LEAD = /^(?:any|anything|all|every|most|some|whatever|whichever|cheap|small|big|early|late|nothing|none|same|just|mostly|their|his|her|its)\b/
// hedges the model trails after a name: "mak - proboscis obviously"
const TRAILING_FILLER = /\s+(?:obviously|probably|maybe|tbh|imo|honestly|easily|too|for sure|items?|cards?)$/
const LEAD_ARTICLE = /^(?:the|a|an)\s+/
// an item-shaped ask — the only time an unknown name in a hero list is a claimed card
const ITEM_ASK = /\b(?:items?|itempool|item pool|cards?|picks?|pool)\b/i

function cardFromStart(words: string[], look: CardLookup) {
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    const c = look.find(words.slice(0, n).join(' '))
    if (c) return c
  }
}

function cardFromEnd(words: string[], look: CardLookup) {
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    const c = look.find(words.slice(-n).join(' '))
    if (c) return c
  }
}

function owns(card: { Heroes: string[] }, hero: string): boolean {
  return card.Heroes.some((h) => h.toLowerCase() === hero.toLowerCase())
}

function wrongOwner(card: { Title: string; Heroes: string[] }, hero: string): string {
  const real = card.Heroes.filter((h) => h !== '???')
  const who = real.length === 0 ? 'no hero' : real.includes('Common') ? 'Common (any hero)' : real.join('/')
  return `${card.Title} is ${who}, not ${hero}`
}

/**
 * item→hero claims in a reply that the card dump contradicts. three shapes:
 *   list  — "mak - proboscis", "stelle: telescope"
 *   label — "proboscis is a mak item"
 *   owner — "mak's proboscis"
 * a known card under the wrong hero always counts. an unknown name only counts in the list
 * shape, on an item-shaped ask, with two or more list entries — that is a roster of cards,
 * and "vanessa - aggro" in a playstyle answer is not.
 */
export function findHeroItemClaims(reply: string, query: string, heroWords: string[], look: CardLookup): string[] {
  if (heroWords.length === 0) return []
  const alt = heroWords.map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const text = reply.toLowerCase()
  const bad = new Set<string>()

  const list = [...text.matchAll(new RegExp(`\\b(${alt})\\s*(?:[-–—:]|items?:)\\s*([^,;.()\\n!?]+)`, 'g'))]
  const roster = list.length >= 2 && ITEM_ASK.test(query)
  for (const m of list) {
    const hero = look.hero(m[1])
    if (!hero) continue
    let phrase = m[2].trim().replace(LEAD_ARTICLE, '')
    while (TRAILING_FILLER.test(phrase)) phrase = phrase.replace(TRAILING_FILLER, '')
    if (!phrase || GENERIC_LEAD.test(phrase)) continue
    const words = phrase.split(/\s+/)
    const card = cardFromStart(words, look)
    if (card) {
      if (!owns(card, hero)) bad.add(wrongOwner(card, hero))
    } else if (roster && words.length <= 3 && !words.some((w) => look.isTerm(w) || look.hero(w))) {
      bad.add(`"${phrase}" is not a Bazaar item`)
    }
  }

  for (const m of text.matchAll(new RegExp(`\\b([a-z][a-z' -]{2,40}?)\\s+(?:is|are|'s)\\s+(?:an?\\s+)?(${alt})(?:'s?)?\\s+(?:items?|cards?|exclusive)\\b`, 'g'))) {
    const hero = look.hero(m[2])
    const card = hero && cardFromEnd(m[1].trim().split(/\s+/), look)
    if (hero && card && !owns(card, hero)) bad.add(wrongOwner(card, hero))
  }

  for (const m of text.matchAll(new RegExp(`\\b(${alt})(?:'s|')\\s+([a-z][a-z' -]{2,40})`, 'g'))) {
    const hero = look.hero(m[1])
    const card = hero && cardFromStart(m[2].trim().split(/\s+/), look)
    if (hero && card && !owns(card, hero)) bad.add(wrongOwner(card, hero))
  }

  return [...bad]
}

// --- false denials ---
//
// "flying carpets aren't an item, no" shipped while Magic Carpet sat in the dump. saying a
// card doesn't exist is a claim the dump can check. a single word counts when it IS a card's
// title ("gold isn't an item, it's a resource" stays legal). a 2-3 word nickname counts only
// when a card sharing its head noun was in the injected context — "runic glaive is not a
// card" is true, and Plague Glaive existing elsewhere doesn't make it a denial.
const DENIAL = /\b((?:[a-z]+ ){0,2}[a-z]+) (?:isn'?t|aren'?t|is not|are not) (?:a |an )?(?:real |actual )?(?:bazaar )?(?:items?|cards?)\b|\bno such (?:item|card) (?:as |called )?(?:an? )?((?:[a-z]+ ){0,2}[a-z]+)/g
const DENIAL_STOP = new Set(['that', 'it', 'this', 'there', 'those', 'these', 'which', 'what', 'one', 'thing', 'things', 'he', 'she', 'they', 'you', 'i'])

/** real cards the reply says don't exist, as "Magic Carpet is a real card" lines */
export function findFalseDenials(reply: string, context: string, cardsWithWord: (w: string) => string[], isCard: (name: string) => boolean): string[] {
  const ctx = context.toLowerCase()
  const out = new Set<string>()
  for (const m of reply.toLowerCase().matchAll(DENIAL)) {
    const ws = (m[1] ?? m[2]).split(' ').filter((w) => !DENIAL_STOP.has(w))
    if (ws.length === 0) continue
    if (ws.length === 1) {
      if (isCard(ws[0])) out.add(`${ws[0]} is a real card`)
      continue
    }
    for (const t of cardsWithWord(ws[ws.length - 1].replace(/s$/, ''))) if (ctx.includes(t.toLowerCase())) out.add(`${t} is a real card`)
  }
  return [...out]
}

// --- phrase fixation ---

// a bit the bot latched onto: the same two-word phrase in reply after reply that nobody asked
// for ("Dooley build" in 10 of 12 replies, live 2026-12-22). the prompt already forbids reusing a
// phrase from the recent replies; prose doesn't hold, so this finds it. 3.4% of replies carried
// one over 90 days. only content words count, so "it's still" never trips it.
const FIX_STOP = new Set('the and but for its you your are not was with this that from like what who how get got does dont can will just still all out one has have had they them their there here then than now about over into some any too very really been being would could should when where why which while also only even much more most well back off yeah yes nah lol'.split(' '))
const FIX_RECENT = 5
const FIX_MIN_PRIOR = 2

export function contentBigrams(text: string): string[] {
  const w = text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).map((x) => x.replace(/^'+|'+$/g, '').replace(/'s$/, '')).filter(Boolean) // "build's" is "build"
  const out: string[] = []
  for (let i = 0; i + 1 < w.length; i++) {
    const a = w[i], b = w[i + 1]
    if (a.length < 3 || b.length < 3 || FIX_STOP.has(a) || FIX_STOP.has(b)) continue
    out.push(`${a} ${b}`)
  }
  return out
}

const stemPair = (g: string) => g.split(' ').map((w) => w.slice(0, 5)).join(' ')
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

// edit distance under a small cap: "don blob" is dongblob's nickname, not a tic
function near(a: string, b: string, cap = 2): boolean {
  if (Math.abs(a.length - b.length) > cap) return false
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length] <= cap
}

/**
 * a phrase the draft repeats from 2+ of the last few channel replies when neither the asker nor
 * live chat is saying it — then it's the bot's tic, not the topic. every one found, [] when none.
 * `recent` is oldest-first (getChannelRecentResponses); `chat` is the room's recent lines and
 * `names` the logins in play (asker + recent chatters). never flags a chatter's name, a counted
 * fact ("56 min left") or a recited quote/title — those repeat because the answer does.
 */
export function fixatedPhrases(draft: string, recent: string[], query: string, chat: string[], names: string[] = []): string[] {
  const prior = recent.slice(-FIX_RECENT).map((r) => new Set(contentBigrams(r)))
  if (prior.length < FIX_MIN_PRIOR) return []
  const out: string[] = []
  const topic = new Set([query, ...chat].flatMap(contentBigrams).map(stemPair))
  const lower = draft.toLowerCase()
  const quotedWords = new Set([...lower.matchAll(/["“]([^"”]+)["”]/g)].flatMap((m) => m[1].replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/)).filter((w) => w.length >= 3))
  const logins = names.map(squash).filter((n) => n.length >= 4)
  for (const g of new Set(contentBigrams(draft))) {
    if (prior.filter((s) => s.has(g)).length < FIX_MIN_PRIOR) continue
    if (topic.has(stemPair(g))) continue
    if (g.split(' ').some((w) => quotedWords.has(w))) continue // touches a recited quote/title
    if (new RegExp(`\\d\\s+${g}\\b`).test(lower)) continue // bigrams are [a-z0-9'] only: nothing to escape
    if (/\d/.test(g)) continue // "d20 nat", a count: data, not a bit
    if (logins.some((n) => near(squash(g), n) || g.split(' ').some((w) => w.length >= 4 && n.includes(squash(w))))) continue
    out.push(g)
  }
  return out
}
