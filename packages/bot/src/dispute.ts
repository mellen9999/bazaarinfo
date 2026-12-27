// a chatter saying the bot got them wrong. "i never said that" used to be argued with, out of a
// note the bot had written itself. now the reply stops coming back as history, the note it came
// from is struck off, and the answer is held to lines the chatter really typed.
import * as db from './db'
import { dropHotExchange, getHotExchanges } from './ai-cache'
import { stamp } from './chat-span'
import { stripChatMessage } from './ai-build-chat'
import { findReferencedUser } from './ai-query'
import { memoClauses, overlap, pointWords } from './people-notes'
import type { HistoryNeed, RemoteHistory } from './hslogs-context'
import { mergeHistory } from './hslogs-context'
import { log } from './log'

const RECENT_MS = 10 * 60_000

// about themselves: they know what they said, the bot only has notes
const SELF_RE = /\b(?:i (?:have |'?ve )?(?:never|didn'?t|did not|haven'?t|have not)(?: even| ever| actually| once)? (?:say|said|ask(?:ed)?|mention(?:ed)?|typed?|write|wrote|written|call(?:ed)?|tell|told|(?:do|did|done) (?:that|this|it|any of))\b|(?:that'?s|thats|it'?s|its) (?:not (?:me|my name|what i (?:said|asked|meant|typed|wrote))|a lie\b)|not what i (?:said|asked|meant|typed|wrote)|i (?:don'?t|do not) (?:remember|recall) (?:saying|asking|typing|telling|that)|(?:don'?t|do not|stop|quit) call(?:ing)? me\b|stop (?:putting words|making (?:things|stuff|shit) up about me|saying i\b)|words in my mouth|misquot|you(?:'?re| are)? (?:lying|a liar)|ur (?:lying|a liar))/i
// "show me": the claim may be right, so nothing is struck off, but it has to be shown
const PROOF_RE = /\b(?:(?:literal|actual|exact) (?:chat )?(?:logs?|lines?|quotes?|messages?)|(?:show|give|got|have|where'?s|wheres|where is|post|link)(?: me| us)?(?: the| your| some| a| any)? (?:proof|receipts?|evidence|logs?)|check (?:the |your |my )?(?:chat )?logs?|prove it|who (?:says?|said) (?:that )?i\b|when did i (?:ever )?(?:say|ask|mention|type|call|tell|do)\b)/i

export type DisputeKind = 'self' | 'proof'
export interface Dispute { kind: DisputeKind; who: string; reply: string; words: string[]; quotes: string[] }

export function disputeKind(query: string): DisputeKind | null {
  return SELF_RE.test(query) ? 'self' : PROOF_RE.test(query) ? 'proof' : null
}

const ABOUT_ASKER = /\b(?:you(?:'?ve| have| had)?|your|u|ur)\b/i

/**
 * call before the prompt is built. `wrong` = the ask is pushback of any kind ("that's wrong").
 * strikes off what the disputed reply rested on and returns what the answer must now be checked against.
 */
export function settleDispute(query: string, user: string, channel: string, wrong: boolean, now = Date.now()): Dispute | null {
  const kind = disputeKind(query)
  if (!kind && !wrong) return null
  const last = getHotExchanges(user, channel).at(-1)
  if (!last || now - last.ts > RECENT_MS) return null
  const asker = user.toLowerCase()
  if (kind === 'self' || wrong) {
    // out of the reply history for good, whoever it was about
    try { db.disputeAsk(asker, last.response) } catch (e) { log(`dispute: ${e}`) }
  }
  // "that's wrong" about a card or a price is the pushback hint's job; about the asker it is theirs to correct
  const theirs = kind === 'self' || (wrong && ABOUT_ASKER.test(last.response) && strikeNotes(asker, last.response, query, true) > 0)
  if (kind === 'self') {
    strikeNotes(asker, last.response, query, false)
    dropHotExchange(user, last, channel)
  }
  if (!kind && !theirs) return null
  const who = kind === 'proof' ? findReferencedUser(query, channel) ?? (/\bi\b|\bmy\b|\bme\b/i.test(query.replace(/\b(?:show|give) me\b/gi, '')) ? asker : findReferencedUser(last.response, channel) ?? asker) : asker
  const quotes = [...last.response.matchAll(/["“]([^"”]{3,120})["”]/g)].map((m) => m[1])
  const words = pointWords(quotes.length ? quotes.join(' ') : last.response).filter((w) => w !== who && w !== asker).slice(0, 8)
  return { kind: kind ?? 'self', who, reply: last.response, words, quotes }
}

/** strike the asker's own notes the reply (or their denial) is about. strict = the reply must carry most of the note */
function strikeNotes(user: string, reply: string, query: string, strict: boolean): number {
  const need = strict ? 0.75 : 0.5
  const hit = (note: string) => overlap(note, reply) >= need || overlap(note, query) >= need
  let struck = 0
  try {
    const notes = db.getUserNotes(user, 200).filter((n) => hit(n.fact))
    if (notes.length) db.denyUserNotes(notes.map((n) => n.id))
    struck += notes.length
    const memo = db.getUserMemo(user)
    if (memo) {
      const clauses = memoClauses(memo.memo)
      const bad = clauses.filter(hit)
      if (bad.length) {
        for (const c of bad) db.addDeniedNote(user, c, query.slice(0, 200))
        db.setUserMemoText(user, clauses.filter((c) => !bad.includes(c)).join(', '))
        struck += bad.length
      }
    }
  } catch (e) { log(`dispute: ${e}`) }
  if (struck) log(`dispute: struck ${struck} note(s) for ${user}`)
  return struck
}

/** the older history the check needs, on top of the local lines */
export function disputeNeed(d: Dispute, channel: string): HistoryNeed | null {
  if (!d.words.length) return null
  const floor = db.getOldestChatTs(channel)
  return { user: d.who, userSearch: d.words.slice(0, 5).join(' '), ...(floor ? { before: floor.replace(' ', 'T') + '.000Z' } : {}) }
}

/** the prompt section: the claim, and every line that person really typed on it, dated */
export function disputeLine(d: Dispute, query: string, channel: string, remote?: RemoteHistory | null, now = Date.now()): string {
  const fts = d.words.map((w) => `"${w.replace(/"/g, '')}"*`).join(' OR ')
  const ask = query.toLowerCase().trim()
  const need = d.words.length > 2 ? 2 : 1
  const rows = (fts ? mergeHistory(db.searchChatFTS(channel, fts, 20, d.who), remote?.userSearch) : [])
    .filter((r) => !r.message.toLowerCase().includes(ask) && r.message.toLowerCase().trim() !== ask)
    .map((r) => ({ r, n: d.words.filter((w) => overlap(w, r.message) > 0).length }))
    .filter((x) => x.n >= need)
    .sort((a, b) => b.n - a.n)
    .slice(0, 5)
  const who = d.who === '' ? '[USER]' : d.who
  const found = rows.length
    ? `lines ${who} really typed on it:\n${rows.map(({ r }) => `[${stamp(r.created_at, now)}] ${r.username}: ${stripChatMessage(r.message).slice(0, 180)}`).join('\n')}\nif one of these plainly says it, quote it with its date. if not, you were wrong`
    : remote?.unread
      ? `nothing in the last ${db.RETENTION_DAYS.chat} days, and the older logs couldn't be read right now, so you can't back it up`
      : `${who} never typed that: nothing in the chat logs. you were wrong`
  return `\nClaim check: [USER] ${d.kind === 'self' ? 'says your last reply got them wrong' : 'wants proof of your last reply'} ("${d.reply.slice(0, 160)}"). ${found}: say so in one clause and drop it. never argue it, never point at notes or memory, never say there are no logs.`
}
