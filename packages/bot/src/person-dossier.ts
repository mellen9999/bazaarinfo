// what the bot really knows about one chatter, as a compact dossier: the grounding for person
// trivia and for any game that needs true things about a real person (person-facts.ts). its
// own module so both can read it without the trivia command's import graph.
import * as db from './db'
import { findEmote, isExactEmote } from './emotes'
import { userStandingLine } from './ai-build-user'
import { getChannelSnapshotLine } from './twitch-profile'
import { localTs, normText, type HistoryNeed, type RemoteHistory } from './hslogs-context'

// the emote a chatter spams most — their signature. a regular who watches them KNOWS
// this, so it makes the fairest, most-fun person-trivia question. counted exactly (the
// model can't reliably eyeball "most-used" from a sample), needs >=2 uses to be a habit.
function signatureEmote(messages: string[]): string | null {
  const counts = new Map<string, number>()
  for (const m of messages) {
    for (const tok of m.split(/\s+/)) {
      const e = findEmote(tok)
      if (e) counts.set(e, (counts.get(e) ?? 0) + 1)
    }
  }
  let best: string | null = null
  let bestN = 1 // a one-off isn't a signature
  for (const [e, n] of counts) if (n > bestN) { best = e; bestN = n }
  return best
}

// assemble what we've logged about a chatter into a compact dossier for the person-trivia
// model. only in-channel data we already store. leads with OBSERVABLE persona — signature
// emote, main item, AI-extracted facts — the things a regular who watches them could
// actually answer; hidden stats come last. returns null if the profile is too thin to make
// a fair question, so the caller misses honestly instead of inventing. gated on the message
// sample, not a users-table row, so a chat-only regular (never runs a command) still counts.
// profile + a whole-history sample always; a lapsed regular has few local lines (30d window),
// so also pull their newest older lines to ground the recent part
const SAMPLE_WANT = 80
const THIN_LOCAL = 20
const SPREAD_WANT = 20
const RECENT_KEEP = 12
const OLDER_KEEP = 15
const PEAK_MIN_LOCAL = 20
export function personNeed(user: string, channel: string): HistoryNeed {
  // always: a sample from across their whole history, not just the 30 days local keeps
  const need: HistoryNeed = { profiles: [user], user, userSpread: SPREAD_WANT }
  try {
    if (db.getUserMessages(user, channel, THIN_LOCAL).length < THIN_LOCAL) {
      const floor = db.getOldestChatTs(channel)
      need.userRecent = true
      need.userRecentLimit = SAMPLE_WANT
      if (floor) need.before = floor.replace(' ', 'T') + '.000Z'
    }
  } catch {} // a local read failing just means profile-only
  return need
}

const PERSON_ITEM_MIN_LOOKUPS = 3

// a line a question can be built on: 3+ real words, not a bare emote or zalgo noise
// (the signature emote is counted on its own, from every line)
function wordy(m: string): boolean {
  if ((m.match(/\p{M}/gu)?.length ?? 0) > m.length * 0.2) return false
  return m.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w) && !isExactEmote(w)).length >= 3
}

export function buildPersonDossier(username: string, channel: string, remote?: RemoteHistory | null): string | null {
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
  const usable = (m: string) => m.length > 0 && m.length <= 120 && !m.startsWith('!')
  const recent = msgs.map((m) => m.replace(/\n/g, ' ').trim()).filter(usable)
  // their older lines, from across their whole history, dated so a question can say "back in june"
  const recentKeys = new Set(recent.map(normText))
  const older = (remote?.userSpread ?? [])
    .filter((r) => typeof r?.message === 'string' && typeof r.timestamp === 'string')
    .map((r) => ({ at: r.timestamp.slice(0, 7), m: r.message.replace(/\n/g, ' ').trim() }))
    .filter((r) => usable(r.m) && wordy(r.m) && !recentKeys.has(normText(r.m)))
    .slice(0, OLDER_KEEP)
  const sample = recent.slice(0, older.length ? RECENT_KEEP : 25)
  const facts = db.getUserFacts(username, 6)
  if (facts.length === 0 && sample.length + older.length < 6) return null // too thin to be fair

  const lines: string[] = []
  const sig = signatureEmote(msgs)
  if (sig) lines.push(`signature emote (their most-spammed): ${sig}`)
  // the twitch record: badges (sub months, gifts, bits, roles), resubs/gifts/raids they
  // did, how long and how much they've chatted here, their own channel if fetched
  // every read here is optional colour — a missing table or a cold cache costs the line,
  // never the round
  try {
    const standing = userStandingLine(username, channel)
    if (standing) lines.push(`twitch standing: ${standing}`)
    const chat = db.getUserChatProfile(username, channel)
    // heatsync's profile spans the whole history (real first message, real count); local
    // only the retained window. without it, a first-seen near the prune horizon is the
    // horizon, not the arrival — say the window instead of a false start date.
    const rp = remote?.profiles?.get(username.toLowerCase())
    const real = rp?.exists && rp.first_seen ? rp : null
    const messages = Math.max(chat?.messages ?? 0, real?.messages ?? 0)
    if (messages > 0) {
      let span: string
      if (real) {
        const first = chat && chat.firstSeen < localTs(real.first_seen!) ? chat.firstSeen : localTs(real.first_seen!)
        span = `since ${first.slice(0, 7)}`
      } else {
        const ageDays = (Date.now() - new Date(chat!.firstSeen + 'Z').getTime()) / 86_400_000
        span = ageDays > db.RETENTION_DAYS.chat - 10 ? `in the last ${db.RETENTION_DAYS.chat} days (older lines are pruned)` : `since ${chat!.firstSeen.slice(0, 7)}`
      }
      // peak hour needs a real sample or it's noise; local only (channel-scoped — heatsync
      // deliberately exposes no peak hour)
      const peak = chat && chat.peakHourUtc !== null && chat.messages >= PEAK_MIN_LOCAL
        ? `, most active around ${String(chat.peakHourUtc).padStart(2, '0')}:00 UTC`
        : ''
      lines.push(`chat history: ${messages} messages logged here ${span}${peak}`)
    }
    const own = getChannelSnapshotLine(username)
    if (own) lines.push(`their channel: ${own}`)
    const tw = db.getCachedTwitchUser(username)
    if (tw?.account_created_at) lines.push(`twitch account ${db.formatAccountAge(tw.account_created_at)}`)
    const fol = db.getCachedFollowage(username, channel)
    if (fol?.followed_at) lines.push(`following #${channel} since ${db.formatAccountAge(fol.followed_at).replace(' old', '')}`)
  } catch {}
  const stats = db.getUserStats(username, channel)
  // one or two lookups is an accident (`!b test` fuzzy-matched an item), not a persona —
  // a question built on it is unguessable (live 2026-11-22). only habits make the dossier.
  const tops = db.getUserTopItems(username, 4, PERSON_ITEM_MIN_LOOKUPS)
  if (tops.length) lines.push(`most-looked-up item: ${tops[0]}`)
  if (tops.length > 1) lines.push(`top items: ${tops.join(', ')}`)
  if (facts.length) lines.push(`facts: ${facts.join(' | ')}`)
  if (stats) {
    const t: string[] = []
    if (stats.trivia_wins) t.push(`${stats.trivia_wins} trivia wins`)
    if (stats.trivia_best_streak) t.push(`best streak ${stats.trivia_best_streak}`)
    if (stats.trivia_points) t.push(`${stats.trivia_points} trivia points`)
    if (t.length) lines.push(`trivia (hidden stats — last resort): ${t.join(', ')}`)
  }
  // their own messages — recurring words/topics the model can spot. last so persona leads.
  if (sample.length) lines.push(`recent messages:\n${sample.map((m) => `- ${m}`).join('\n')}`)
  if (older.length) lines.push(`older messages, from across their whole history:\n${older.map((r) => `- [${r.at}] ${r.m}`).join('\n')}`)

  const text = lines.join('\n')
  return text.length >= 20 ? text : null
}
