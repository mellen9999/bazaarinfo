// the one way notes about a chatter are read back. the rows stay as they are; what they objected to
// since, moods that passed, dice-game moves and emotes read as titles never reach a reply.
import * as db from './db'
import { isExactEmote } from './emotes'
import { objects } from './objection'
import { cleanMemo, emoteAsWord, groundMemo, isGameMove, isPassing, overlap } from './people-notes'

const PASSING_DAYS = 2
const RECENT_ASKS = 30
const MEMO_CACHE = 300
const ms = (ts: string) => Date.parse(ts.replace(' ', 'T') + 'Z')

/** the asks of theirs that push back on what was said about them */
export const objectionsBy = (user: string): db.AskLine[] => db.getAskLines(user).filter((a) => objects(a.query))

const objectedTo = (n: { fact: string; created_at: string }, against: db.AskLine[]) =>
  against.some((a) => a.created_at > n.created_at && overlap(n.fact, a.query) >= 0.5)

/** notes that may be used, newest first */
export function usableNotes(user: string, limit = 10, now = Date.now()): db.UserNote[] {
  const notes = db.getUserNotes(user, 200)
  if (!notes.length) return []
  const against = objectionsBy(user)
  return notes.filter((n) => !objectedTo(n, against)
    && !(isPassing(n.fact) && now - ms(n.created_at) > PASSING_DAYS * 86_400_000)
    && !isGameMove(n.source)
    && !emoteAsWord(n.fact, isExactEmote)).slice(0, limit)
}

/** the same notes, as prompt text with the day and the words they were said in */
export const usableFacts = (user: string, limit = 10): string[] => usableNotes(user, limit).map(db.noteText)

/** everything they told the bot is wrong about them: struck notes, and notes a later ask objected to. one they gave again since is theirs */
export function deniedFacts(user: string): string[] {
  const against = objectionsBy(user)
  const live = db.getUserNotes(user, 200).filter((n) => !objectedTo(n, against))
  return [...db.getDeniedNotes(user), ...(against.length ? db.getAllNotes(user).filter((n) => objectedTo(n, against)).map((n) => n.fact) : [])]
    .filter((d) => !live.some((n) => overlap(d, n.fact) >= 0.5))
}

/** the lines a memo is held to: what they asked lately, and all of it plus their stored chat */
export function memoProof(user: string, channel?: string) {
  const asks = db.getAskLines(user)
  return {
    recent: asks.slice(0, RECENT_ASKS).map((a) => a.query),
    all: [...asks.map((a) => a.query), ...(channel ? db.getUserMessages(user, channel, 500) : [])],
    objections: asks.filter((a) => objects(a.query)).map((a) => a.query),
    denied: deniedFacts(user),
    isEmote: isExactEmote,
  }
}

const memos = new Map<string, string>()
/** the memo as it may be used, or '' */
export function usableMemo(user: string, channel?: string): string {
  const row = db.getUserMemo(user)
  if (!row) return ''
  const key = `${user.toLowerCase()}|${channel ?? ''}|${db.getUserAskCount(user)}|${db.getNoteStamp(user)}|${row.grounded}|${row.memo}`
  const hit = memos.get(key)
  if (hit !== undefined) return hit
  const proof = memoProof(user, channel)
  // written under the older, looser rule: one line said once could pass for a habit
  const out = row.grounded >= db.MEMO_PROVEN ? cleanMemo(row.memo, proof).join(', ') : groundMemo(row.memo, proof)
  if (memos.size >= MEMO_CACHE) memos.delete(memos.keys().next().value!)
  memos.set(key, out)
  return out
}

const NAME_NOTE = /\b(?:nick ?name|goes by|call(?:ed|s)?|name is)\b/i
/** a name they told the bot to stop using comes out of the reply; null when there is nothing to change */
export function dropRefusedNames(text: string, user: string, query: string): string | null {
  let out = text
  for (const fact of deniedFacts(user)) {
    if (!NAME_NOTE.test(fact)) continue
    const name = (/["“']([^"”']{3,30})["”']/.exec(fact)?.[1] ?? fact.split(NAME_NOTE).pop() ?? '').replace(/^[\s:]*(?:is |as )?|[\s."]+$/g, '')
    if (name.length < 3 || name.toLowerCase() === user.toLowerCase() || query.toLowerCase().includes(name.toLowerCase())) continue
    const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    out = out.replace(new RegExp(`,\\s*${n}\\b(?!['’\\w])`, 'gi'), '').replace(new RegExp(`(?<![\\w"“])${n}\\b`, 'gi'), user)
  }
  return out !== text ? out : null
}
