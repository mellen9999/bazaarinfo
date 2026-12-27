// recall blocks: stream timeline, prior-exchange FTS recall, pasta recite, and
// chat-history recall (a named chatter's messages, or content-only when none is named).
import * as db from './db'
import { getSummary } from './chatbuf'
import { formatAge } from './ai-cache'
import { etDate, parseChatSpan, parseRollingSpan, rowTs, stamp, type ChatSpan } from './chat-span'
import { overlap, pointWords } from './people-notes'
import { etClock } from './et'
import { buildFTSQuery, buildFTSQueryLoose, buildChatRecallFTS, findReferencedUser, isRecallAsk, namedChatter, ASK_WORDS, MISSED_RE, DAY_TOPIC, parseChatTimeWindow, parseChatDay } from './ai-query'
import { isPastaRecall, findChatPasta, pastaText, pastaKeywords } from './pasta'
import { stripChatMessage } from './ai-build-chat'
import { isTitleQuery } from './channel-title'
import { hslogsEnabled, BOT_LOGINS } from './hslogs'
import { mergeHistory, normText, localTs, localPastaSatisfies, type HistoryNeed, type RemoteHistory } from './hslogs-context'

// --- timeline builder ---

export function buildTimeline(channel: string): string {
  const rows = db.getLatestSummaries(channel, 3)
  if (rows.length === 0) return 'No stream history yet'

  const now = Date.now()
  const lines = rows.reverse().map((r) => {
    return `${formatAge(r.created_at, now)}: ${r.summary}`
  })

  const current = getSummary(channel)
  if (current) lines.push(`Now: ${current}`)

  return lines.join('\n')
}

// --- contextual recall ---

export function buildRecallContext(query: string, channel: string): string {
  const ftsQuery = buildFTSQuery(query)
  if (!ftsQuery) return ''

  let results = db.searchAskFTS(channel, ftsQuery, 3)
  if (results.length === 0) {
    const loose = buildFTSQueryLoose(query)
    if (loose && loose !== ftsQuery) results = db.searchAskFTS(channel, loose, 3)
  }
  // the same ask answered before adds nothing but a head count ("fourth person today to
  // run this exact diagnostic"), so identical past asks never ride along
  const norm = (q: string) => q.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const askNorm = norm(query)
  // an old title answer is only ever the answer to a title ask; for anything else it is a
  // stale stream title riding in on the word "title" ("whats the title track")
  const titleAsk = isTitleQuery(query)
  results = results.filter((r) => norm(r.query) !== askNorm && (titleAsk || !isTitleQuery(r.query)))
  if (results.length === 0) return ''

  const now = Date.now()
  const lines = results.map((r) => {
    const label = formatAge(r.created_at, now)
    const q = r.query.length > 60 ? r.query.slice(0, 60) + '...' : r.query
    const resp = r.response
      ? (r.response.replace(/---+/g, '').length > 120 ? r.response.replace(/---+/g, '').slice(0, 120) + '...' : r.response.replace(/---+/g, ''))
      : '?'
    return `> [${label}] ${r.username}: "${q}" → you: "${resp}"`
  })

  return `\nPrior exchanges:\n${lines.join('\n')}`
}

// --- chat history recall ---

const PASTA_INTENT_RE = /\b(copypasta|pasta|meme|bit|joke|rant|trend|spam(ming|med)?|chat'?s? (current|latest|recent|new))\b/i

function buildPastaRecall(query: string, channel: string, remote?: RemoteHistory | null): string {
  let hit = findChatPasta(query, channel)
  // local keeps a short window; a pasta older than that lives in heatsync. the local
  // "most repeated" fallback (coverage 0) must not shadow a remote hit that matched the ask.
  if (remote?.pasta && (!hit || hit.coverage === 0)) hit = remote.pasta
  // a keywordless ask about a window older than local: heatsync's most-repeated in that window
  const top = remote?.windowPastas?.find((p) => p && typeof p.text === 'string' && typeof p.repeats === 'number')
  if (top && (!hit || hit.coverage === 0)) hit = { message: top.text, reps: top.repeats, coverage: 0 }
  if (!hit) {
    return 'Requested pasta: NOT in chat logs. Tell [USER] plainly you don\'t have that one logged — do NOT invent a "retired/burned/not reheating" excuse. Offer to write a fresh one if they want.'
  }
  return `Requested pasta — recite this VERBATIM (exact text, no rewrite, no refusal, never call it retired/burned). Do NOT substitute or inject emotes into it:\n"${pastaText(hit)}"`
}

// Content-only recall when query references chat history with no specific user
// ("what was that copypasta from yesterday", "anything funny earlier today").
// Two paths: (1) FTS across all users when query has substantive keywords;
// (2) repeated-message detection when query asks about pastas/memes/bits
//     where the keyword "copypasta" isn't in the pasta itself.
function buildContentRecall(query: string, channel: string, timeWindow: ReturnType<typeof parseChatTimeWindow>, remote?: RemoteHistory | null): string {
  const now = Date.now()
  const label = timeWindow ? timeWindow.label.toLowerCase().replace(/'s?$/, '') : 'history'

  // Path 2: pasta/meme/bit lookup — surface most-repeated long messages in window
  if (PASTA_INTENT_RE.test(query)) {
    try {
      const since = timeWindow?.sinceExpr ?? '-2 days'
      const repeats = db.findRepeatedMessages(channel, since, 3, 80, 5)
      // heatsync's repeats from before the local window, after the local ones, deduped
      const seen = new Set(repeats.map((r) => normText(r.message)))
      for (const p of remote?.windowPastas ?? []) {
        if (repeats.length >= 5) break
        if (!p || typeof p.text !== 'string' || typeof p.repeats !== 'number' || typeof p.last_at !== 'string') continue
        const k = normText(p.text)
        if (seen.has(k)) continue
        seen.add(k)
        repeats.push({ message: p.text, count: p.repeats, created_at: localTs(p.last_at) })
      }
      if (repeats.length > 0) {
        const lines = repeats.map((r) => `[${formatAge(r.created_at, now)} ×${r.count}] ${r.message.replace(/\n/g, ' ').slice(0, 280)}`)
        let text = `Repeated chat (${label}):\n${lines.join('\n')}`
        if (text.length > 1200) text = text.slice(0, 1200)
        return text
      }
    } catch {}
  }

  // Path 1: FTS keyword search
  const ftsQuery = buildChatRecallFTS(query, '')
  if (!ftsQuery) return ''

  // the bot's own lines are in the log too, and "who said x" must never find the bot saying it
  const bot = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  const ask = query.toLowerCase().trim()
  const hits = mergeHistory(db.searchChatFTS(channel, ftsQuery, 40), remote?.content)
    .filter((h) => h.username.toLowerCase() !== bot && !BOT_LOGINS.has(h.username.toLowerCase()) && !h.message.toLowerCase().includes(ask))
  if (hits.length === 0) return ''

  let filtered = hits
  if (timeWindow?.sinceExpr) {
    const days = parseInt(timeWindow.sinceExpr.match(/-(\d+) days/)?.[1] ?? '0')
    const cutoffMs = now - days * 86_400_000 - 86_400_000
    filtered = hits.filter((h) => new Date(h.created_at + 'Z').getTime() >= cutoffMs)
    if (filtered.length === 0) return ''
  }

  const seen = new Set<string>()
  const unique: typeof filtered = []
  for (const h of filtered) {
    const key = h.message.slice(0, 80).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(h)
    if (unique.length >= 8) break
  }

  const lines = unique.map((h) => `[${stamp(h.created_at, now)}] ${h.username}: ${h.message.replace(/\n/g, ' ').slice(0, 220)}`)
  let text = `Chat ${label} (no specific user):\n${lines.join('\n')}`
  if (text.length > 1200) text = text.slice(0, 1200)
  return text
}

const FIRST_PERSON_RE = /\b(i\s|my\s|me\b|i'v?e?\b|myself)\b/i
// "tell me what happened yesterday" and "what did i miss" are not about the asker's own lines
const aboutAsker = (query: string) => !MISSED_RE.test(query) && FIRST_PERSON_RE.test(query.replace(/\b(?:tell|show|give|remind|let|fill|help|catch) (?:me|us)\b/gi, ' '))

/** whose lines an ask is after: someone named, else the asker on "i"/"my" */
function recallTarget(query: string, channel: string, asker?: string, remote?: RemoteHistory | null): string | null {
  return findReferencedUser(query, channel, remote) ?? (asker && aboutAsker(query) ? asker.toLowerCase() : null)
}

/** the stretch of time the ask names. without a person it takes a chat word ("who won yesterday" isn't one) */
function recallSpan(query: string, user: string | null): ChatSpan | null {
  if (user) return parseChatSpan(query) ?? parseRollingSpan(query)
  return DAY_TOPIC.test(query.toLowerCase()) && !PASTA_INTENT_RE.test(query) ? parseChatSpan(query) : null
}
const COUNT_INTENT_RE = /\b(how many|how often|count|times|frequently|frequency)\b/i
const WANTS_OLDEST_RE = /\b(earliest|first|oldest)\b/i
const MSG_TOTAL_RE = /\b(?:messages?|msgs?|chatted|typed|talked)\b/i
// "how long have i been chatting here", "am i a regular", "is @bob new here", "how active is bob"
const CHAT_TENURE_RE = /\b(?:how long (?:have|has|did) (?:i|@?\w+) (?:been )?(?:chatt?(?:ing|ed)|here|around|in (?:this )?chat|watching|a regular)|since when (?:have|has|did) (?:i|@?\w+) (?:been )?(?:chatt?(?:ing|ed)?|here|around)|(?:am i|is @?\w+) (?:a )?(?:regular|new (?:here|to (?:this )?chat)|newbie|lurker)|how active (?:am i|is @?\w+)(?: (?:here|in chat))?)\b/i

// a count ask with no window ("how many messages have i sent", "how often did i say kekw") is all-time
function countWindow(query: string): { sinceExpr: string | null; label: string } | null {
  const w = parseChatTimeWindow(query)
  if (w || !COUNT_INTENT_RE.test(query)) return w
  return countWord(query) || MSG_TOTAL_RE.test(query) ? { sinceExpr: null, label: 'All-time' } : null
}

/** who a tenure ask is about: an @name / known chatter, else the asker on "i"/"me" */
function tenureTarget(query: string, channel: string, asker?: string, remote?: RemoteHistory | null): string | null {
  if (!CHAT_TENURE_RE.test(query)) return null
  const at = query.match(/@([a-zA-Z0-9_]+)/)?.[1]?.toLowerCase()
  const bot = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  const user = findReferencedUser(query, channel, remote) ?? (at && at !== bot ? at : null)
  if (user) return user
  return asker && aboutAsker(query) ? asker.toLowerCase() : null
}

// how long and how much someone has chatted here: heatsync's whole history, local as the floor
function buildTenure(user: string, channel: string, remote?: RemoteHistory | null): string {
  const rp = remote?.profiles?.get(user)
  const local = db.getUserChatProfile(user, channel)
  if (rp?.exists && rp.first_seen) {
    const msgs = Math.max(rp.messages, local?.messages ?? 0)
    const last = rp.last_seen ? `, last chatted ${rp.last_seen}` : ''
    return `${user} in #${channel}'s chat (whole log history, real): first message ${rp.first_seen}, ${msgs.toLocaleString('en-US')} messages over ${rp.active_days} active days${last}. the logs only reach back so far, so a first message from when logging began may not be their true first.`
  }
  if (local) return `${user} in #${channel}'s chat: ${local.messages} messages in the last ${db.RETENTION_DAYS.chat} days, first one ${local.firstSeen.slice(0, 10)} — only the recent days could be read, so never call that their first message ever.`
  return rp && !rp.exists ? `${user} has no chat logged in #${channel} — say so plainly.` : ''
}

// "how many times did i say kekw today": the word is kekw, "today" is when
const WHEN_TAIL = /\s+(?:yesterday|today|tonight|ever|so far|here|in (?:this |the )?(?:chat|stream)|all time|last night|(?:this|last|past) (?:week|month|year|stream)|(?:in |over )?(?:the )?(?:last|past) (?:\w+ )?(?:hours?|days?|weeks?|months?|years?)|(?:\d+|an?|two|three|a few) (?:minutes?|hours?|days?|weeks?|months?|years?) ago)$/i
function countWord(query: string): string | null {
  const quoted = query.match(/"([^"]+)"/) ?? query.match(/(?:^|\s)'([^']+)'/)
  if (quoted) return quoted[1].trim() || null
  let word = query.match(/(?:say|said|type|typed|wrote|write|mention|spam)\s+([^"'?,!.]+)/i)?.[1].trim()
  while (word && WHEN_TAIL.test(word)) word = word.replace(WHEN_TAIL, '').trim()
  return word || null
}

/** the span of an asked window that local no longer holds, or undefined when local covers it */
function windowPastaNeed(query: string, channel: string): HistoryNeed['windowPastas'] {
  const w = parseChatTimeWindow(query)
  if (!w) return undefined
  const floor = db.getOldestChatTs(channel)
  const days = w.sinceExpr === null ? null : Number(w.sinceExpr.match(/-(\d+) days/)?.[1] ?? 0)
  const from = days === null ? undefined : new Date(Date.now() - (days + 1) * 86_400_000).toISOString()
  const to = floor ? floor.replace(' ', 'T') + '.000Z' : undefined
  return !to || from === undefined || from < to ? { from, to } : undefined
}

const dayAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
const isoZ = (localTs: string) => localTs.replace(' ', 'T') + '.000Z'

// "who chats the most here", "top 5 chatters this month", "biggest yapper ever"
const CHATTER_RANK_RE = /\b(?:who (?:chats|talks|types|yaps|spams|messages) the most|chattiest|most (?:active|talkative) (?:chatters?|people|viewers?)|most messages|top \d{0,2} ?(?:chatters?|yappers?)|biggest (?:chatters?|yappers?)|(?:chatters?|yappers?) leaderboard)\b/i

/** the window a chatter-ranking ask is about, in heatsync's buckets; null when it isn't one */
export function chatterRankWindow(query: string): 7 | 30 | 90 | 'all' | null {
  if (!CHATTER_RANK_RE.test(query)) return null
  const q = query.toLowerCase()
  if (/\b(?:today|tonight|this stream|(?:this|past|last) week|weekly)\b/.test(q)) return 7
  if (/\b(?:(?:this|past|last) month|monthly)\b/.test(q)) return 30
  if (/\b(?:90 days|(?:3|three) months|quarter)\b/.test(q)) return 90
  return 'all'
}

// "who said the thing about rats", "did anyone mention x"
const WHO_SAID_RE = /\b(?:who|anyone|anybody|somebody|someone)\b.{0,20}\b(?:said|say|says|saying|mention\w*|talk\w*|asked|typed|wrote)\b/i

// "how many times has chat said KEKW", "when did anyone first say lollipop"
const CHAT_WIDE_COUNT_RE = /\b(?:how (?:many times|often)|count|first (?:time )?(?:say|said|typed)|first person to (?:say|type))\b/i

const dayAgo0 = (iso: string) => new Date(Date.parse(iso) - 86_400_000).toISOString().slice(0, 10)

/**
 * what buildChatRecall would ask heatsync for, decided from the same gates, or null when
 * recall won't run / local already answers (so non-recall replies pay zero latency).
 * resolves the target optimistically: a call for an @name that turns out unknown is wasted
 * work inside the same parallel budget, never an extra round trip.
 */
export function planRecallPrefetch(query: string, channel: string, asker?: string): HistoryNeed | null {
  if (!hslogsEnabled()) return null
  if (isPastaRecall(query)) {
    // no keyword to match ("that copypasta from last month"): the window's top repeats,
    // from heatsync when the window reaches past what local keeps (a keyword search needs keywords)
    if (pastaKeywords(query).length === 0) {
      const windowPastas = windowPastaNeed(query, channel)
      return windowPastas ? { windowPastas } : null
    }
    return localPastaSatisfies(query, channel) ? null : { pasta: query }
  }

  const rank = chatterRankWindow(query)
  if (rank) return { topChatters: rank }
  const tenure = tenureTarget(query, channel, asker)
  if (tenure) return { profiles: [tenure] }

  const at = query.match(/@([a-zA-Z0-9_]+)/)?.[1]?.toLowerCase()
  const timeWindow = parseChatTimeWindow(query)
  const day = parseChatDay(query)
  const named = namedChatter(query, channel, asker)
  if (!isRecallAsk(query) && !at && !timeWindow && !day && !named) return null

  const need: HistoryNeed = {}
  const floor = db.getOldestChatTs(channel)
  if (floor) need.before = isoZ(floor) // remote only needs the days local no longer holds
  const botName = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  let user = findReferencedUser(query, channel)
  if (!user && at && at !== botName) {
    user = at
    need.profiles = [at] // existence: they may only exist in the older history
  }
  if (!user) user = named ?? recallTarget(query, channel, asker)

  // one specific day: local answers it outright unless the day is at or past its edge
  if (day) {
    if (floor && day > floor.slice(0, 10)) return null
    return { day, ...(user ? { user } : {}) }
  }
  const span = recallSpan(query, user)
  const counting = COUNT_INTENT_RE.test(query)
  if (span && !(counting && span.rolling)) {
    if (floor && rowTs(span.from) >= floor) return null
    const from = new Date(span.from).toISOString()
    const to = new Date(span.to).toISOString()
    if (!counting || !user) return { span: { from, to }, ...(user ? { user } : {}) }
    const word = countWord(query)
    // the days local no longer holds are counted by heatsync, the rest here
    return word ? { user, words: { term: word, from, to: floor && isoZ(floor) < to ? isoZ(floor) : to } } : { user, span: { from, to } }
  }

  if (!user) {
    const term = CHAT_WIDE_COUNT_RE.test(query) ? countWord(query) : undefined
    if (term) need.footprint = term
    if (PASTA_INTENT_RE.test(query)) need.windowPastas = windowPastaNeed(query, channel)
    const fts = buildChatRecallFTS(query, '')
    if (fts) need.content = fts.replace(/["()*]|\b(?:OR|AND|NOT)\b/g, ' ').replace(/\s+/g, ' ').trim()
    return need.content || need.windowPastas || need.footprint ? need : null
  }
  need.user = user

  const countWin = COUNT_INTENT_RE.test(query) ? countWindow(query) : null
  if (countWin) {
    if (countWin.sinceExpr === null) (need.profiles ??= []).push(user)
    const word = countWord(query)
    if (word) {
      const horizon = db.getUserMessagesOldest(user, channel, 1)[0]?.created_at
      const days = countWin.sinceExpr ? Number(countWin.sinceExpr.match(/-(\d+) days/)?.[1] ?? 0) : null
      const from = days === null ? undefined : dayAgo(days)
      // window reaches before the oldest local row: the remote count covers that gap only
      if (horizon && (from === undefined || from < isoZ(horizon))) {
        need.words = { term: word, from, to: isoZ(horizon) }
      } else if (!horizon) need.words = { term: word, from }
    }
    // the message total: heatsync counts the whole days before local's edge, local the rest
    if (countWin.sinceExpr !== null && floor) {
      const days = Number(countWin.sinceExpr.match(/-(\d+) days/)?.[1] ?? 0)
      const from = dayAgo(days).slice(0, 10)
      const to = dayAgo0(isoZ(floor))
      if (from <= to) need.userCount = { from, to }
    }
    return need.profiles || need.words || need.userCount ? need : null
  }

  if (WANTS_OLDEST_RE.test(query)) need.userOldest = true
  else {
    const fts = buildChatRecallFTS(query, user)
    const text = fts?.replace(/["()*]|\b(?:OR|AND|NOT)\b/g, ' ').replace(/\s+/g, ' ').trim()
    if (text) need.userSearch = text
    if (db.getUserMessagesDetailed(user, channel, 10).length < 10) need.userRecent = true // 10 local rows leave no room for older ones
  }
  return need.userOldest || need.userSearch || need.userRecent || need.profiles ? need : null
}

function buildChatterRank(window: 7 | 30 | 90 | 'all', channel: string, remote?: RemoteHistory | null): string {
  const label = window === 'all' ? 'all time' : `last ${window} days`
  const rows = remote?.topChatters?.filter((c) => c && typeof c.username === 'string' && typeof c.messages === 'number')
  if (rows?.length) {
    return `Top chatters in #${channel} (${label}, real message counts — use these, never others):\n${rows.map((c, i) => `${i + 1}. ${c.username} ${c.messages.toLocaleString('en-US')} msgs`).join('\n')}`
  }
  // heatsync unreachable: the local 30 days, said as exactly that
  const bot = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  const local = db.getChannelRegulars(channel, 15).filter((c) => c.username !== bot && !BOT_LOGINS.has(c.username)).slice(0, 10)
  if (!local.length) return `Top chatters: couldn't pull the ranking right now. say so; never make one up.`
  const scope = window === 30 ? 'last 30 days, real message counts' : `only the last 30 days could be read right now, not ${label} — say so`
  return `Top chatters in #${channel} (${scope}):\n${local.map((c, i) => `${i + 1}. ${c.username} ${c.msgs.toLocaleString('en-US')} msgs`).join('\n')}`
}

function buildChatWideCount(query: string, remote?: RemoteHistory | null): string {
  if (!CHAT_WIDE_COUNT_RE.test(query)) return ''
  const term = countWord(query)
  if (!term) return ''
  const f = remote?.footprint
  if (!f || typeof f.count !== 'number') return `Chat-wide count for "${term}": no exact number right now. say so; never guess one.`
  const firstDay = f.first_seen?.slice(0, 10)
  const first = !firstDay ? '' : firstDay === remote?.firstDay ? `, already there on ${firstDay}, the day the logs start (older use isn't logged)` : `, first on ${firstDay}`
  return `Chat-wide "${term}" (whole channel history, exact): said ${f.count.toLocaleString('en-US')} times by ${f.distinct_users.toLocaleString('en-US')} chatters${first}.`
}

const DAY_LINES = 12
const ASK_POINTS = new Set(pointWords([...ASK_WORDS].join(' ')))
/** what the ask wants the lines to be about */
const topicOf = (query: string, user: string | null) => pointWords(query.replace(/@\w+/g, ' ')).filter((w) => !ASK_POINTS.has(w) && w !== user && !(user && user.startsWith(w)))

/** lines on the topic first (most of its words, then newest), then an even spread of the rest */
function pickLines<T extends { message: string }>(rows: T[], topic: string[], max: number): { lines: T[]; matched: number } {
  const hits = topic.length
    ? rows.map((r, i) => ({ r, i, n: topic.filter((w) => overlap(w, r.message) > 0).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || b.i - a.i).slice(0, max - 4).map((x) => x.r)
    : []
  const rest = rows.filter((r) => !hits.includes(r))
  const room = max - hits.length
  const spread = rest.length <= room ? rest : Array.from({ length: room }, (_, i) => rest[Math.floor((i * rest.length) / room)])
  const keep = new Set([...hits, ...spread])
  return { lines: rows.filter((r) => keep.has(r)), matched: hits.length }
}

// chat over a stretch of time, someone's or everyone's: only lines from inside it
function buildSpanRecall(span: ChatSpan, channel: string, user: string | null, query: string, remote?: RemoteHistory | null): string {
  const bot = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  const ask = query.toLowerCase().trim()
  const local = db.getChatBetween(channel, rowTs(span.from), rowTs(span.to), user ? 5_000 : 40_000, user ?? undefined)
  const rows = mergeHistory(local, remote?.day, { oldestFirst: true })
    .filter((r) => !BOT_LOGINS.has(r.username.toLowerCase()) && r.username.toLowerCase() !== bot && !/^[!/]/.test(r.message.trim()) && r.message.trim().length >= 6 && !r.message.toLowerCase().includes(ask))
  const who = user ? ` from ${user}` : ''
  if (!rows.length) {
    const floor = db.getOldestChatTs(channel)
    const asked = !!remote?.day || (!!floor && rowTs(span.from) >= floor)
    if (remote?.firstDay && etDate(span.to) < remote.firstDay) return `Chat ${span.label}: the logs only go back to ${remote.firstDay}. say that; never invent lines.`
    return asked
      ? `Chat ${span.label}: nothing logged${who}. say you can't find anything from then; never invent lines.${user ? ` ${lastTyped(user, channel, remote)}` : ''}`
      : `Chat ${span.label}: couldn't read that far back right now. say so; never invent lines.`
  }
  const topic = topicOf(query, user)
  const { lines: pick, matched } = pickLines(rows, topic, DAY_LINES)
  const multiDay = span.to - span.from > 30 * 3_600_000
  const lines = pick.map((r) => {
    const t = Date.parse(r.created_at.replace(' ', 'T') + 'Z')
    return `[${multiDay ? `${etDate(t)} ` : ''}${etClock(t)}] ${r.username}: ${stripChatMessage(r.message).slice(0, 160)}`
  })
  const miss = topic.length && !matched ? ` none of them mentions what was asked (${topic.slice(0, 5).join(', ')}): say you can't find that.` : ''
  return clip(`Chat ${span.label}${who} (real logged lines, ${pick.length} shown of ${rows.length} logged — answer from these, never invent).${miss}\n${lines.join('\n')}`, 1400)
}

const clip = (text: string, max: number) => (text.length <= max ? text : text.slice(0, text.lastIndexOf('\n', max) > 0 ? text.lastIndexOf('\n', max) : max))

/** when they last typed here, so nobody is "gone for months" two minutes after a message */
function lastTyped(user: string, channel: string, remote?: RemoteHistory | null): string {
  const local = db.getUserMessagesDetailed(user, channel, 1)[0]?.created_at
  const old = remote?.profiles?.get(user)?.last_seen
  return local ? `last typed here ${stamp(local, Date.now())}.` : old ? `last typed here ${old.slice(0, 10)}.` : ''
}

function buildDayRecall(day: string, channel: string, user: string | null, remote?: RemoteHistory | null): string {
  const bot = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  const local = db.getChatBetween(channel, `${day} 00:00:00`, `${day} 23:59:59`, user ? 5_000 : 40_000, user ?? undefined)
  const rows = mergeHistory(local, remote?.day, { oldestFirst: true })
    .filter((r) => !BOT_LOGINS.has(r.username.toLowerCase()) && r.username.toLowerCase() !== bot && !/^[!/]/.test(r.message.trim()) && r.message.trim().length >= 6)
  const who = user ? ` from ${user}` : ''
  if (!rows.length) {
    if (remote?.firstDay && day < remote.firstDay) return `Chat on ${day}: the logs only go back to ${remote.firstDay}. say that; never invent lines.`
    const asked = remote?.day !== undefined || local.length > 0
    return asked
      ? `Chat on ${day}: nothing logged${who} that day. say so plainly; never invent lines.`
      : `Chat on ${day}: couldn't pull that day right now. say so; never invent lines.`
  }
  // spread across the day: a stream's opening minutes are not the day
  const pick = rows.length <= DAY_LINES ? rows : Array.from({ length: DAY_LINES }, (_, i) => rows[Math.floor((i * rows.length) / DAY_LINES)])
  const lines = pick.map((r) => `[${r.created_at.slice(11, 16)}] ${r.username}: ${stripChatMessage(r.message).slice(0, 160)}`)
  let text = `Chat on ${day}${who} (real logged lines, UTC, ${rows.length} read — answer from these, never invent):\n${lines.join('\n')}`
  if (text.length > 1400) text = text.slice(0, 1400)
  return text
}

export function buildChatRecall(query: string, channel: string, asker?: string, remote?: RemoteHistory | null): string {
  // recite an existing chat pasta verbatim — must run before the generic recall gate,
  // which misses "remind me of the X copypasta" (no time window / @mention / recall verb)
  if (isPastaRecall(query)) return buildPastaRecall(query, channel, remote)
  const rank = chatterRankWindow(query)
  if (rank) return buildChatterRank(rank, channel, remote)
  const tenure = tenureTarget(query, channel, asker, remote)
  if (tenure) return buildTenure(tenure, channel, remote)

  const at = query.match(/@([a-zA-Z0-9_]+)/)?.[1]?.toLowerCase()
  const hasIntent = isRecallAsk(query)
  const timeWindow = parseChatTimeWindow(query)
  // any recall signal counts as entry — time-window alone catches "yesterday's pasta"
  const named = namedChatter(query, channel, asker)
  if (!hasIntent && !at && !timeWindow && !parseChatDay(query) && !named) return ''

  const user = recallTarget(named && !query.includes('@') ? `@${named} ${query}` : query, channel, asker, remote)
  const day = parseChatDay(query)
  if (day) return buildDayRecall(day, channel, user, remote)
  const span = recallSpan(query, user)
  if (!user) {
    if (at && hasIntent && at !== (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()) {
      return `Chat history (${at}): ${remote?.unread ? `nothing in the last ${db.RETENTION_DAYS.chat} days, and the older logs couldn't be read right now` : 'nobody by that name has a line in this chat\'s logs'}. say so; never make up anything about them.`
    }
    if (span) return buildSpanRecall(span, channel, null, query, remote)
    const found = [buildChatWideCount(query, remote), buildContentRecall(query, channel, timeWindow, remote)].filter(Boolean).join('\n')
    return found || (WHO_SAID_RE.test(query) ? `Chat history: no logged line matches that${remote?.unread ? ` in the last ${db.RETENTION_DAYS.chat} days, and older logs couldn't be read right now` : ''}. say you can't find it; never name someone.` : '')
  }
  if (span && !(COUNT_INTENT_RE.test(query) && span.rolling)) {
    return COUNT_INTENT_RE.test(query) ? countInSpan(span, channel, user, query, remote) : buildSpanRecall(span, channel, user, query, remote)
  }

  const countWin = COUNT_INTENT_RE.test(query) ? countWindow(query) : null
  if (countWin) {
    const local = db.countUserMessages(user, channel, countWin.sinceExpr)
    // all-time only: the remote profile has no windowed total. never lower the local count.
    // windowed: heatsync's whole days before local's edge + local after it (no overlap)
    const totalMsgs = countWin.sinceExpr === null ? Math.max(local, remote?.profiles?.get(user)?.messages ?? 0) : local + (remote?.userCount ?? 0)
    const searchWord = countWord(query)
    // what the number covers: without heatsync's share it is this bot's own days and nothing more
    const windowDays = countWin.sinceExpr === null ? Infinity : Number(countWin.sinceExpr.match(/-(\d+) days/)?.[1] ?? 0)
    const older = windowDays > db.RETENTION_DAYS.chat
    const short = older && (searchWord ? remote?.wordCount === undefined : countWin.sinceExpr === null ? !remote?.profiles?.get(user) : remote?.userCount === undefined)
    let statsLine = `${user} stats (${short ? `ONLY the last ${db.RETENTION_DAYS.chat} days, older logs couldn't be read: say that` : countWin.label.replace(/'s?$/, '')}, counted by code — state these numbers, never others): ${totalMsgs} total messages`
    if (searchWord) {
      // remote term-count covers only the span before the oldest local row, so no overlap
      const wordCount = db.countUserWordUsage(user, channel, searchWord, countWin.sinceExpr) + (remote?.wordCount ?? 0) - askItself(query, searchWord, user, channel, asker)
      statsLine += `, "${searchWord}" appears in ${wordCount} messages`
    }
    const samples = db.getUserMessagesSince(user, channel, countWin.sinceExpr, 2000)
    if (searchWord && samples.length > 0) {
      const searchLower = searchWord.toLowerCase()
      const matching = samples.filter((m) => m.toLowerCase().includes(searchLower)).slice(-5)
      if (matching.length > 0) {
        statsLine += `\nSample matches:\n${matching.map((m) => `> ${user}: ${m.replace(/\n/g, ' ').slice(0, 200)}`).join('\n')}`
      }
    }
    return statsLine
  }

  const wantsOldest = WANTS_OLDEST_RE.test(query)
  const ask = query.toLowerCase().trim()

  const now = Date.now()
  const lines: string[] = []
  const seen = new Set<string>()

  const ftsQuery = buildChatRecallFTS(query, user)
  if (ftsQuery && !wantsOldest) {
    const hits = mergeHistory(db.searchChatFTS(channel, ftsQuery, 8, user), remote?.userSearch)
    for (const h of hits) {
      seen.add(normText(h.message))
      if (h.message.toLowerCase().includes(ask)) continue
      lines.push(`[${stamp(h.created_at, now)}] ${h.username}: ${stripChatMessage(h.message).slice(0, 220)}`)
    }
  }

  const found = lines.length
  if (lines.length < 5) {
    const detailed = wantsOldest
      ? mergeHistory(db.getUserMessagesOldest(user, channel, 10), remote?.userOldest, { oldestFirst: true })
      : mergeHistory(db.getUserMessagesDetailed(user, channel, 10), remote?.userRecent)
    for (const r of detailed) {
      if (lines.length >= 10) break
      if (seen.has(normText(r.message))) continue
      if (r.message.toLowerCase().includes(ask)) continue
      lines.push(`[${stamp(r.created_at, now)}] ${r.username}: ${stripChatMessage(r.message).slice(0, 220)}`)
    }
  }

  const self = user === asker?.toLowerCase()
  const last = self ? '' : lastTyped(user, channel, remote)
  const miss = ftsQuery && !wantsOldest && !found ? ` no line of theirs mentions ${topicOf(query, user).slice(0, 5).join(', ') || 'that'}: never say they did.` : ''
  const gap = remote?.unread ? ` older than ${db.RETENTION_DAYS.chat} days couldn't be read right now: if the answer isn't here, say that.` : ''
  if (lines.length === 0) return hasIntent ? `Chat history (${user}): no matching line logged.${gap} say you can't find it; never invent one. ${last}`.trim() : ''
  return clip(`Chat history (${user}):${last ? ` ${last}` : ''}${miss}${gap}\n${lines.join('\n')}`, 1200)
}

/** the ask being answered holds the word too ("how often did i say kekw"): it isn't one of the times */
function askItself(query: string, word: string, user: string, channel: string, asker?: string): number {
  if (user !== asker?.toLowerCase()) return 0
  const last = db.getUserMessagesDetailed(user, channel, 1)[0]?.message.toLowerCase()
  return last?.includes(query.toLowerCase().trim()) && last.includes(word.toLowerCase()) ? 1 : 0
}

function countInSpan(span: ChatSpan, channel: string, user: string, query: string, remote?: RemoteHistory | null): string {
  const rows = db.getChatBetween(channel, rowTs(span.from), rowTs(span.to), 20_000, user)
  const floor = db.getOldestChatTs(channel)
  const covered = !!floor && rowTs(span.from) >= floor
  const word = countWord(query)
  if (!word) {
    return covered
      ? `${user} stats (${span.label}, counted by code — state this number, never another): ${rows.length} messages`
      : `${user} stats (${span.label}): that far back can't be counted right now. say so; never guess a number.`
  }
  if (!covered && remote?.wordCount === undefined) return `${user} stats (${span.label}): that far back can't be counted right now. say so; never guess a number.`
  const hits = rows.filter((r) => r.message.toLowerCase().includes(word.toLowerCase()))
  const n = hits.length + (remote?.wordCount ?? 0)
  const samples = hits.slice(-4).map((r) => `[${stamp(r.created_at, Date.now())}] ${r.username}: ${stripChatMessage(r.message).slice(0, 160)}`)
  return `${user} stats (${span.label}, counted by code — state this number, never another): "${word}" is in ${n} message${n === 1 ? '' : 's'}${samples.length ? `\n${samples.join('\n')}` : ''}`
}
