// last look at a finished reply before it goes out: what it says a chatter said, how often and how
// long ago, against the lines that chatter really typed. "you said", "N times" and "N days ago" were
// where the bot was wrong most. code only, no model: a claim with no line behind it is cut.
import * as db from './db'
import { getRecent } from './chatbuf'
import { COMMON_WORDS, STOP_WORDS } from './ai-query'
import { normText } from './hslogs-context'
import { overlap, pointWords } from './people-notes'
import { stamp } from './chat-span'

export interface HistoryCheck { text: string; query: string; asker: string; channel: string; context: string; now?: number }
export const NOT_FOUND = "can't find that in the chat logs, so i won't claim it"

const VERB = 'said|says|mentioned|asked|told|typed|wrote|claimed|admitted|called|posted|spammed|swore|promised|confessed|bragged|taught|brought up|saying|asking|calling|typing|posting|spamming'
const ADVERBS = "(?:'ve|'d| have| had| has| just| literally| once| already| also| even| legit| actually| always| keep| kept| keeps| were| was| are| is)*"
const CLAIM = new RegExp(String.raw`(?:(\b[\w']+)[ ,]+)?@?\b([a-z0-9_]{1,25})\b(${ADVERBS}) (${VERB})\b([^.!?;\n]*)`, 'gi')
// "what you said", "if you asked", "did you say": no claim that they did
// "bob asking the real questions": a picture of the chat, not a claim about what was typed, unless it quotes
const GERUND = /ing$/i
// words that say nothing about what was said ("asked the same thing again")
const EMPTY = new Set(['same', 'real', 'question', 'answer', 'number', 'row', 'again', 'twice', 'second', 'first', 'last', 'whole', 'nicely', 'straight', 'before', 'earlier', 'already', 'time', 'while', 'bot', 'chat', 'right', 'something', 'anything', 'ago', 'reason'])
const NOT_A_CLAIM = /^(?:what|whatever|how|if|unless|until|when|whenever|did|do|does|would|should|could|hope|wish|like|as|anything|everything|than|nobody|never|before|after|or|why|who|where)$/i
const UNITS: Record<string, number> = { min: 1 / 60, minute: 1 / 60, hour: 1, hr: 1, day: 24, week: 168, month: 720, year: 8760 }
const NUMS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, twenty: 20, thirty: 30, fifty: 50, hundred: 100 }
const NUM = String.raw`\d[\d,]*|${Object.keys(NUMS).join('|')}`
const SPAN = new RegExp(String.raw`\b(${NUM})\s+(min|minute|hour|hr|day|week|month|year)s?\b`, 'i')
const AGO = new RegExp(String.raw`${SPAN.source}\s+(?:ago|back|earlier)\b`, 'i')
const TIMES = new RegExp(String.raw`\b(${NUM})\s+(?:\w+\s+)?times\b|\b(twice|thrice)\b|\b(\d+)(?:st|nd|rd|th) time\b|\b(second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth) time\b`, 'i')
const ORDINALS = ['', '', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth']
// a quote pinned on someone without a "said": `your "sore throat"`, `past "peak split era" and you're
// still fine with it`, `"whos stupid", your line`. any other quote is a title or a turn of phrase
const PINNED = /(?:\b(your|[a-z0-9_]{3,25}'s)\s+(?:own\s+|whole\s+|old\s+|famous\s+)?["“]([^"”]{4,120})["”])|["“]([^"”]{4,120})["”](?=\s*(?:,|-|—)?\s*(?:(?:and|but|yet)\s+(?:you(?:'?re|'?ve| are| were| have| still)\b)|(?:that'?s |is |was )?your (?:line|words|quote)\b))/gi
const EVERY_TIME = /\bevery time (?:you|\w+)(?:'ve| have|'s| has)? (?:say|said|ask|asked|type|typed|mention|mentioned)s?\b/i
const ABSENT = /\b(?:gone|absent|missing|away|vanished|disappeared|hiding|(?:hasn'?t|haven'?t) (?:been|typed|chatted|shown|said|posted)|last (?:seen|typed|chatted|showed|posted|spoke|message))\b/i
const NO_LOGS = /\b(?:(?:there(?:'s| is| are)|i(?:'ve| have)?(?: got)?|we(?:'ve| have)?(?: got)?|got|have) (?:no|zero)|no|(?:don'?t|do not|doesn'?t) (?:actually |really )?(?:have|keep|store|save|log)|(?:can'?t|cannot|can not) (?:actually |really )?(?:see|access|read|check|open|pull up|look at)|(?:don'?t|do not) have access to)\s+(?:any |the |your |a |per-?user |literal |actual |individual |personal |past |old |full |chat |user )*(?:logs?|chat ?history|message history|chat records?)\b(?! (?:for|from|of|on) )/i
const UNKNOWN_WHO = /\b(?:never heard of|(?:don'?t|dont) know (?:who|any|anyone called|a)|no idea who|(?:never|haven'?t) seen(?: any| a| anyone called)?|no (?:record|sign|trace) of|nobody (?:named|called)|no one (?:named|called)|who(?:'s| is| tf is| the hell is))\s+(?:an? )?@?([a-z0-9_]{3,25})\b/gi
const MAKE_UP = /\b(?:gonna|would|might|imagine|pretend|predict|what if|impersonate|in the (?:style|voice) of|as if)\b/i
const NAME_ASK = /\b(?:say|what(?:'?s| is)|whats|guess|do you know|u know|remember)\s+my (?:user)?name\b|\bwho am i\b/i

/** the bot's own words out of the context: an old reply is never proof of what a chatter said */
function evidenceLines(context: string): string[] {
  const out: string[] = []
  let own = false
  for (const raw of context.split('\n')) {
    if (/^Your recent responses\b/.test(raw)) { own = true; continue }
    if (own && /^- "/.test(raw)) continue
    own = false
    if (/^BURNED\b|^> you:|^Claim check:/.test(raw)) continue
    out.push(raw.replace(/ → (?:you: )?"[^|]*/g, ''))
  }
  return out
}

const SPOKEN = /^(?:> |\[[^\]]*\] |- )?@?([A-Za-z0-9_]{2,25})(?: \[[^\]]*\])*: (.*)$/
const plain = (s: string) => normText(s).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean)
const num = (s: string) => (/^\d/.test(s) ? +s.replace(/,/g, '') : NUMS[s.toLowerCase()] ?? NaN)

/** the reply with every unbacked claim about a chatter cut out, or null when there is nothing to cut */
export function verifyHistory(c: HistoryCheck): { text: string; faults: string[] } | null {
  const now = c.now ?? Date.now()
  const asker = c.asker.toLowerCase()
  const bot = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  const ring = getRecent(c.channel).filter((e) => e.kind !== 'event' && e.user.toLowerCase() !== bot)
  const context = evidenceLines(c.context)
  const spoken = new Map<string, string[]>()
  const loose: string[] = []
  const add = (u: string, m: string) => { const k = u.toLowerCase(); spoken.set(k, [...(spoken.get(k) ?? []), m]) }
  for (const e of ring) add(e.user, e.text)
  for (const l of context) {
    const m = SPOKEN.exec(l)
    if (m && (l.startsWith('>') || l.startsWith('['))) add(m[1], m[2])
    else if (l.trim()) loose.push(l)
  }
  add(asker, c.query)

  const chatted = (n: string) => spoken.has(n) || db.userHasChatted(n, c.channel)
  /** the chatter a word in the reply names, or null when it's just a word */
  const person = (w: string): string | null => {
    const n = w.toLowerCase()
    if (n === 'you' || n === 'u') return asker
    if (n.length < 3 || n === bot || n === c.channel.toLowerCase() || STOP_WORDS.has(n) || COMMON_WORDS.has(n)) return null
    const seen = spoken.has(n) || /[\d_]/.test(n) || new RegExp(`\\b${n}\\b`, 'i').test(c.query)
    return seen && chatted(n) ? n : null
  }
  // what they typed to the bot is kept longer than chat is, so an old line of theirs still counts
  const asks = new Map<string, string[]>()
  const asked = (who: string): string[] => {
    if (!asks.has(who)) asks.set(who, db.getAskLines(who).map((a) => a.query))
    return asks.get(who)!
  }
  const lines = (who: string, words: string[]): string[] => {
    const fts = words.slice(0, 10).map((w) => `"${w.replace(/"/g, '')}"*`).join(' OR ')
    const stored = fts ? db.searchChatFTS(c.channel, fts, 40, who).map((r) => r.message) : []
    return [...(spoken.get(who) ?? []), ...stored, ...asked(who), ...loose]
  }

  // what's wrong with one stretch of the reply, or null
  const fault = (s: string): string | null => {
    const quotes = [...s.matchAll(/["“]([^"”]{4,200})["”]/g)].map((m) => m[1]).filter((q) => plain(q).length >= 2)
    for (const m of s.matchAll(CLAIM)) {
      const [, before, subject, adverbs, verb, rest] = m
      const who = person(subject)
      if (!who || (before && NOT_A_CLAIM.test(before))) continue
      const quote = quotes.find((q) => { const at = rest.indexOf(q); return at >= 0 && at <= 30 })
      if (quote) {
        const want = plain(quote)
        const ok = lines(who, pointWords(quote)).some((l) => { const have = new Set(plain(l)); return want.filter((w) => have.has(w)).length / want.length >= 0.8 })
        if (!ok) return `"${quote}" isn't in ${who}'s lines`
      }
      const claim = rest.replace(/["“][^"”]*["”]/g, ' ').split(/[,:(]| - | — | but | so | and (?:then|i|got|now|here) | because | when | while | after | before /i)[0]
      const words = pointWords(claim).filter((w) => w !== who && !/^\d+$/.test(w) && !/^(?:sec|min|hour|hr|day|week|month|year)(?:ut|ond)?s?$/.test(w) && !EMPTY.has(w))
      const support = words.length ? lines(who, words).filter((l) => overlap(words.join(' '), l) >= (words.length > 5 ? 0.34 : 0.5)).length : 0
      if (GERUND.test(verb)) continue
      if (!quote && words.length >= 2 && !support) return `${who} never typed "${claim.trim()}"`
      const t = TIMES.exec(s)
      if (t) {
        const n = t[1] ? num(t[1]) : t[2] ? (/twice/i.test(t[2]) ? 2 : 3) : t[3] ? +t[3] : ORDINALS.indexOf(t[4]!.toLowerCase())
        const counted = context.some((l) => /stats \(|×|Chat-wide|\bmsgs\b/.test(l) && new RegExp(`\\b${n.toLocaleString('en-US')}\\b|\\b${n}\\b`).test(l))
        if (n > 1 && !counted && (support < n || !words.length)) return `nothing counts ${n} times for ${who}`
      }
      const ago = AGO.exec(s)
      if (ago && !aged(num(ago[1]) * UNITS[ago[2].toLowerCase()], who, words)) return `no line from ${who} is ${ago[0]}`
      if (/keep|kept|always/.test(adverbs) && words.length >= 2 && support < 2) return `${who} did that once at most`
    }
    for (const m of s.matchAll(PINNED)) {
      const quote = m[2] ?? m[3]
      const who = m[1] && !/^your$/i.test(m[1]) ? person(m[1].slice(0, -2)) : asker
      const want = plain(quote)
      if (!who || want.length < 2) continue
      const near = (l: string) => { const have = new Set(plain(l)); return want.filter((w) => have.has(w)).length / want.length >= 0.8 }
      if (!lines(who, pointWords(quote)).some(near)) return `"${quote}" isn't in ${who}'s lines`
    }
    if (EVERY_TIME.test(s)) {
      const words = pointWords(s.slice(EVERY_TIME.exec(s)!.index).replace(EVERY_TIME, ' '))
      const who = person(/every time (\w+)/i.exec(s)![1]) ?? asker
      if (words.length && lines(who, words).filter((l) => overlap(words.join(' '), l) >= 0.5).length < 3) return `${who} doesn't keep saying that`
    }
    const gone = ABSENT.test(s) ? SPAN.exec(s) : null
    if (gone) {
      const who = s.split(/[^\w]+/).map(person).find(Boolean)
      const last = who ? db.getUserMessagesDetailed(who, c.channel, 50).find((r) => now - ms(r.created_at) > (who === asker ? 30 * 60_000 : 0)) : undefined
      const claimed = num(gone[1]) * UNITS[gone[2].toLowerCase()]
      if (last && claimed > ((now - ms(last.created_at)) / 3_600_000) * 1.5 + 2) return `${who} typed ${stamp(last.created_at, now)}`
    }
    if (NO_LOGS.test(s) && !/nothing logged|couldn't (?:read|be read|pull)|only go back/.test(c.context)) return 'there are chat logs'
    return null
  }
  /** a line that old: in the context's own labels, or the chatter's stored lines on it */
  function aged(hours: number, who: string, words: string[]): boolean {
    const near = (h: number) => Math.abs(h - hours) <= Math.max(1, hours * 0.35)
    const labels = [...context.join('\n').matchAll(/\b(\d+)([mhd]) ago\b/g)].map((m) => +m[1] * { m: 1 / 60, h: 1, d: 24 }[m[2] as 'm' | 'h' | 'd'])
    if (labels.some(near)) return true
    const fts = words.slice(0, 10).map((w) => `"${w}"*`).join(' OR ')
    const rows = fts ? db.searchChatFTS(c.channel, fts, 40, who) : db.getUserMessagesDetailed(who, c.channel, 200)
    return rows.some((r) => near((now - ms(r.created_at)) / 3_600_000)) || ring.some((e) => e.user.toLowerCase() === who && near((now - e.ts) / 3_600_000))
  }

  // "what would bob say": the answer is made up on request
  if (MAKE_UP.test(c.query)) return null
  if (NAME_ASK.test(c.query)) {
    const said = c.text.toLowerCase()
    const other = [...new Set(said.match(/[a-z0-9_]{4,25}/g) ?? [])].find((w) => w !== asker && (/[\d_]/.test(w) || !COMMON_WORDS.has(w)) && !STOP_WORDS.has(w) && spoken.has(w))
    if (other && !said.includes(asker)) return { text: c.asker, faults: [`${other} isn't the asker's name`] }
  }
  for (const m of c.text.matchAll(UNKNOWN_WHO)) {
    const who = person(m[1])
    const last = who && who !== asker ? db.getUserMessagesDetailed(who, c.channel, 1)[0] : undefined
    if (last) return { text: `${m[1]} chats here, last typed ${stamp(last.created_at, now)}`, faults: [`${who} is a known chatter`] }
  }

  const faults: string[] = []
  const kept: string[] = []
  for (const s of c.text.split(/(?<=[.!?]["”)]?)\s+/)) {
    const why = fault(s)
    if (!why) { kept.push(s); continue }
    faults.push(why)
    // the claim is often the tail of a good sentence: keep what stands in front of it
    const parts = s.split(/(?=, | - | — |; )/)
    let head = ''
    for (const p of parts) { if (fault(head + p)) break; head += p }
    if (head && head !== s && plain(head).length >= 4) kept.push(head.replace(/[\s,;—-]+$/, ''))
  }
  if (!faults.length) return null
  const text = kept.join(' ').trim()
  // what's left has to stand on its own: "that's the whole saga" with the saga cut out doesn't
  const dangling = !c.text.startsWith(text.slice(0, 12)) && (text.length < 40 || /^(?:that|this|it|its|so|and|but|not|just|i just|which|then|same|hence)\b/i.test(text))
  return { text: plain(text).length >= 3 && !dangling ? text : NOT_FOUND, faults }
}

const ms = (ts: string) => Date.parse(ts.replace(' ', 'T') + 'Z')
