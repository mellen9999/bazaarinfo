// one chatter's own lines as a compact sample: their newest local lines plus dated older ones
// from across their whole heatsync history. shared by the person dossier (trivia, facts games)
// and the memo writer, so both read the same person the same way. a leaf: db + text helpers.
import * as db from './db'
import { isExactEmote } from './emotes'
import { normText, type RemoteHistory } from './hslogs-context'

export const SAMPLE_WANT = 80
export const THIN_LOCAL = 20
const OLDER_KEEP = 15

// a line worth reading: 3+ real words, not a bare emote or zalgo noise
export function wordy(m: string): boolean {
  if ((m.match(/\p{M}/gu)?.length ?? 0) > m.length * 0.2) return false
  return m.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w) && !isExactEmote(w)).length >= 3
}

const usable = (m: string) => m.length > 0 && m.length <= 120 && !m.startsWith('!')

export interface ChatSample {
  msgs: string[] // every raw line read (local, topped up from heatsync when local is thin)
  recent: string[] // usable newest lines, newest first
  older: { at: string; m: string }[] // wordy lines from across their history, oldest first, at = YYYY-MM
}

export function chatSample(username: string, channel: string, remote?: RemoteHistory | null): ChatSample {
  const msgs = db.getUserMessages(username, channel, SAMPLE_WANT)
  // thin local sample: top up with older remote lines (local first, deduped by text)
  if (msgs.length < THIN_LOCAL && remote?.userRecent) {
    const seen = new Set(msgs.map(normText))
    for (const r of remote.userRecent) {
      if (msgs.length >= SAMPLE_WANT) break
      if (typeof r?.message !== 'string') continue
      const k = normText(r.message)
      if (!k || seen.has(k)) continue
      seen.add(k)
      msgs.push(r.message)
    }
  }
  const recent = msgs.map((m) => m.replace(/\n/g, ' ').trim()).filter(usable)
  const recentKeys = new Set(recent.map(normText))
  const older = (remote?.userSpread ?? [])
    .filter((r) => typeof r?.message === 'string' && typeof r.timestamp === 'string')
    .map((r) => ({ at: r.timestamp.slice(0, 7), m: r.message.replace(/\n/g, ' ').trim() }))
    .filter((r) => usable(r.m) && wordy(r.m) && !recentKeys.has(normText(r.m)))
    .slice(0, OLDER_KEEP)
  return { msgs, recent, older }
}
