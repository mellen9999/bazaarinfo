import * as db from './db'
import { fortniteContext } from './fortnite'
import { isGameActive } from './trivia'
import { getPatchInfo } from './patch'
import { getOfficialEventLine } from './official-posts'
import { OVERLAY, isOverlayFresh, resolvePatch, selectNotes, patchScope, newCardNote } from './patch-notes'
import { exact, isMissingCardName, getHeroNames, getItems } from './store'
import { getWorldCupLine, nextCupLine } from './worldcup'
import { isHsRatingQuery, extractSubject, hsContext } from './hs'
import { isHsCardQuery, isHsCardIntent, isHearthstoneCategory, hsCardContext } from './hs-cards'
import { isGrQuery, isGrIntent, isGuildrunCategory, grContext, grKeywordCard } from './guildrun'
import { getGrNewsLine } from './guildrun-news'
import { isPoe2Query, isPoe2Category, poe2Context } from './poe2'
import { getGameDossierLine, isUngroundedGame, canonicalGameName } from './game-dossier'
import { getWeatherLine } from './weather'
import { clockHomes, clockThread, getClockLine, parseClockTimes, type ClockCtx, type Instant } from './clock'
import { getShirtLine } from './shirt'
import { getDiceLine } from './dice'
import { getChanceLine, isCoinAsk } from './chance'
import { quoteGameLine } from './chat-quote'
import { factsGameLine } from './person-facts'
import { BOT_LOGINS } from './hslogs'
import { lookedUpLine } from './ask-subject'
import { META_QUERY_RE } from './intents'
import { isPastaRecall } from './pasta'
import { getTopicalDigest } from './topical'
import { getActivityFor } from './activity'
import { getRecent, getActiveThreads } from './chatbuf'
import { formatEmotesForAI, getEmotesForChannel, isExactEmote, botOwnsHsEmote } from './emotes'
import { getDescriptions, lookupEmote, emoteGloss } from './emote-describe'
import { getChannelStyle, getChannelVoiceContext } from './style'
import { getHotExchanges, getChannelRecentResponses, getRecentEmotes, isChannelLive, isLiveStateKnown, getChannelGame, getStreamInfo } from './ai-cache'
import { snapshotSchedule, resolveScheduleChannel } from './schedule-query'
import {
  isScheduleQuery,
  isPastStreamQuery,
  isScheduleMethodQuery,
  scheduleContext,
  lastStreamContext,
  SCHEDULE_METHOD,
  TITLE_SCHEDULE_RE,
} from './schedule'
import { getCachedChannelTitle, isTitleQuery, displayTitle } from './channel-title'
import { isBoardQuery, getBoardLine } from './board'
import { isHsBoardQuery, getHsBoardLine, HS_NO_BOARD } from './hs-board'
import type { AiContext } from './ai'
import {
  extractEntities,
  RECALL_INTENT, STOP_WORDS,
  REMEMBER_RE, OWN_LINES_RE, isAboutOtherUser, isNoise, parseChatTimeWindow,
  OTHER_GAME_RE,
} from './ai-query'
import { randomPastaExamples } from './ai-prompt'
import { directiveHint } from './directives'
import { toneHint } from './tone'
import { suppressHint } from './suppress'
import { relayState } from './relay'
import { SELF_STATE_RE, botStateReport } from './bot-state'
import { DEFINITIONAL_INTENT } from './glossary'
import { recordGap } from './gap-watch'
import { monotonyStreak } from './ai-verify'
import { isRngAsk, selfContext } from './self'
import { buildGameContext } from './ai-build-game'
import { buildUserContext, buildAboutUserLine } from './ai-build-user'
import { buildRoastAmmoLine } from './roast-ammo'
import { etParts } from './et'
import { buildTimeline, buildRecallContext, buildChatRecall } from './ai-build-recall'
import type { RemoteHistory } from './hslogs-context'
import { disputeLine } from './dispute'
import { referentLines, referentSection } from './ai-referent'
import { askTopic, offBazaar, otherKnowledge, topicLine } from './ask-topic'
import { buildChattersContext, buildChatStr, buildOwnLines, fitToBudget } from './ai-build-chat'

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

// the wall clock, injected fresh on every request. ET to match schedule.ts (via et.ts), the
// only other place the bot states a time — two clocks in two zones would contradict inside
// one answer ("streams wednesday" / "today is tuesday").
export function nowLine(at: Date = new Date()): string {
  const p = etParts(at)
  const hh = String(p.hour).padStart(2, '0')
  const mm = String(p.minute).padStart(2, '0')
  const stamp = `${WEEKDAYS[p.weekday]} ${p.day} ${MONTHS[p.month]} ${p.year}, ${hh}:${mm} ET`
  return `\nRight now: ${stamp}. day/date/time/"what day is it" asks: answer straight from this line. never guess a weekday, never dodge to a schedule or a calendar app. times are ET: say "ET", never UTC, never as a chatter's own local time.\n`
}

/** what the chat around an ask tells the clock: is the time on topic, and which words are chatters */
export function clockCtx(ctx: { user: string; channel: string }): ClockCtx {
  const asker = ctx.user.toLowerCase()
  const bot = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  const recent = getRecent(ctx.channel, 25)
  const chatted = new Map<string, boolean>()
  // the model is shown its last 8 replies however old they are: a time in one of them keeps the
  // clock on topic for it long after the ask has left the chat window (a quiet pre-stream chat)
  const saidTime = getChannelRecentResponses(ctx.channel).slice(-8).some((r) => parseClockTimes(r).length > 0)
  return {
    thread: saidTime || clockThread(recent),
    homes: clockHomes(recent),
    asker,
    // one ask checks the same name a few times over: look each up once
    isPerson: (name, tagged) => {
      if (name === bot) return false
      if (tagged || name === asker) return true
      if (!chatted.has(name)) chatted.set(name, db.userChattedSince(name, ctx.channel))
      return chatted.get(name)!
    },
  }
}

// the stream's ET instants, for the Clock section to restate in the asker's zone: the live
// start when live, the last start on a past-stream ask, otherwise the prediction.
function clockInstants(channel: string, sched: ReturnType<typeof snapshotSchedule> | null, past: boolean): Instant[] {
  if (!sched) return []
  if (sched.live.isLive) return sched.live.liveSince ? [{ label: `${channel} went live`, at: sched.live.liveSince }] : []
  if (past) {
    const last = sched.sessions.at(-1)
    return last ? [{ label: `${channel}'s last stream started`, at: last.startedAt }] : []
  }
  return 'at' in sched.pred ? [{ label: `${channel}'s predicted next stream`, at: sched.pred.at }] : []
}

// whether the channel is live, which every other viewer in chat can see at a glance. the
// bot polls Helix for it once a minute and still told chat "i only see this chat, not his
// — check nl_kripp directly". silent until the first poll lands: an empty live set at boot
// means "not asked yet", and a confident "he's offline" over a live stream is worse than
// saying nothing.
// the title is deliberately NOT here. as an always-present line it was a standing invitation:
// the bot opened an answer to "explain what this is plz" with it, handed one streamer's title
// to another, and quoted it at a question about a title TRACK — a prose "only if asked" clause
// did not hold (probe 2026-09-20). the title reaches the model through the gated sections that
// exist for it — channelTitle on a title ask, the schedule override on a schedule ask — and
// nowhere else, so there is nothing ambient to reach for.
export function streamLine(channel: string, at = Date.now()): string {
  if (!isLiveStateKnown()) return ''
  if (!isChannelLive(channel)) {
    return `\nStream: ${channel} is offline right now.\n`
  }
  const info = getStreamInfo(channel)
  const bits = [`${channel} is LIVE right now`]
  const game = getChannelGame(channel)
  if (game) bits.push(`playing ${game}`)
  if (info?.startedAt) bits.push(`live for ${uptime(at - info.startedAt)}`)
  if (typeof info?.viewers === 'number') bits.push(`${formatViewers(info.viewers)} watching`)
  // the viewer count is the one field that can be turned into a weapon ("only 4k today").
  // it is public and chat can see it, so refusing to state it would be a lie; commenting on
  // which way it is moving is what the punch-at-nobody rule forbids.
  return `\nStream: ${bits.join(', ')}. Every viewer can see all of this, so state any of it plainly when asked. Never editorialise the viewer count or compare it to another day.\n`
}

function uptime(ms: number): string {
  if (ms < 0) return 'a moment'
  const mins = Math.floor(ms / 60_000)
  const h = Math.floor(mins / 60)
  return h > 0 ? `${h}h${String(mins % 60).padStart(2, '0')}m` : `${mins}m`
}

function formatViewers(v: number): string {
  return v >= 10_000 ? `${(v / 1000).toFixed(0)}k` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v)
}

// break a punctuation streak before it happens. the standing "vary structure every response"
// rule in the system prompt demonstrably does not hold — 43% of shipped replies were the same
// clause—clause shape and one run went seventeen deep — because the model has no way to notice
// its own rhythm. handing it the count is what makes the instruction actionable, and it costs
// nothing: this is context, not a second call.
export function shapeLine(recent: string[]): string {
  const streak = monotonyStreak(recent)
  if (streak < 2) return ''
  return `\n⚠ SHAPE: your last ${streak} replies were all "<clause> — <clause>". Break the pattern here. No em-dash this time. A plain sentence, a short fragment, or a question all work. Same voice, different rhythm.\n`
}
// --- user message builder ---

export interface UserMessageResult { text: string; owningGame: 'poe2' | null; hasGameData: boolean; isPasta: boolean; isCreative: boolean; isContinuation: boolean; isRememberReq: boolean; hasStats: boolean; contextSections: { name: string; len: number }[] }
// A budget-managed context section. `base` sets default priority (lower = kept
// first); `boost` lifts it when the query makes it relevant; `trunc` allows a
// newline-bounded partial include instead of dropping wholesale when budget is tight.
interface Sec { name: string; text: string; base: number; boost?: number; trunc?: boolean; prio?: number }

// fires when a chatter references the just-played trivia round ("fact check that answer",
// "was that right", "the answer was wrong", "last trivia question") so the round's real
// Q+A gets injected and the bot stops deflecting ("WHAT trivia answer? catch me up").
// fires when a chatter references the just-played trivia round so the real Q+A is injected.
// every alternative requires an explicit trivia/round anchor — generic doubt phrases like
// "is that real" or "that question about builds" must NOT match and inject stale context.
// "you're wrong" aimed at the bot. strong shapes fire whenever the bot has a recent line in
// the transcript; soft shapes (a bare "it doesnt have stun", "are you sure") only when the
// exchange is with the bot (see buildUserMessage) — they are ordinary chat otherwise.
export const PUSHBACK_RE = /\b(?:(?:you'?re|youre|ur|u r|that'?s|thats|this is|it'?s|its)\s+(?:wrong|incorrect|not\s+(?:right|true|correct|a\s+thing|real)|made\s+up|bs)|(?:nobody|no\s*one)\s+(?:said|mentioned|asked|brought\s+up)|stop\s+making\s+(?:mistakes|(?:stuff|things|shit)\s+up)|(?:you|u)\s+(?:made|make)\s+(?:that|this|it)\s+up|making\s+(?:stuff|things|shit)\s+up|(?:you\s+)?(?:dont|don'?t)\s+make\s+sense|makes\s+no\s+sense|hallucinat|wrong\s+game)\b/i
export const PUSHBACK_SOFT_RE = /\b(?:(?:doesn'?t|does\s+not|don'?t|dont)\s+(?:exist|have\s+(?:a\s+|an\s+)?\w+|do\s+that|work\s+like\s+that)|i\s+(?:dont|don'?t)\s+think\s+(?:there'?s|theres|that'?s|thats|it|he|she|they)|are\s+(?:you|u)\s+sure|(?:you|u)\s+sure\?|source\?|not\s+(?:in|a)\s+(?:the\s+)?bazaar\b)/i

// what the bot itself said, not a chatter
const BOT_SAID_RE = /\b(?:(?:you|u) (?:said|told|say|tell|call(?:ed)?|mention(?:ed)?|promised?|recommend(?:ed)?|suggest(?:ed)?|answered|wrote|made)|your (?:last|earlier|old|previous) (?:answer|reply|take|pick|bit|joke)s?)\b/i

export const TRIVIA_REF_RE = /\b(fact[\s-]?check\s+(?:that|the|this)?\s*(?:trivia\s+)?(?:answer|question|round)|(?:that|the|your|last|previous|prior)\s+trivia\s+(?:answer|question)|trivia\s+(?:answer|question|round)|(?:last|previous)\s+(?:trivia\s+)?round|(?:trivia\s+)?answer\s+(?:was|is)\s+(?:right|wrong|correct|true|legit))\b/i

// trivia standings intent — fires when any part of the query mentions standings/leaderboard/ranking
// or first-person count/comparison asks. unanchored (\b) — whole-query routing uses BARE_STANDINGS_RE.
// "trivia about winning" does NOT match (no leaderboard/ranking/who/my/how-many keyword present).
export const STANDINGS_RE = /\b(leaderboard|leaderboards|standings|scoreboard|rankings?|ranked|top\s+(?:players?|scorers?|winners?)|who(?:'?s|\s+is|\s+are)?\s+(?:winning|leading|ahead|on\s+top|in\s+(?:the\s+)?lead|first|number\s*one|no\.?\s*1)|am\s+i\s+(?:winning|leading|first|ahead|on\s+top)|where\s+(?:am\s+i|do\s+i\s+(?:rank|stand|place))|my\s+(?:trivia\s+)?(?:rank|ranking|standing|place|points?|score|streak|wins?|stats?)|who(?:\s+has|\s+got|'s\s+got)\s+(?:the\s+)?(?:most|highest|best|top)\s+(?:wins?|points?|scores?)|(?:points?|scores?|wins?)\s+leader|lead(?:er|ing)\s+in\s+(?:points?|wins?|scores?)|how\s+many\s+(?:trivia\s+|my\s+)?(?:wins?|points?|scores?)\s+(?:(?:do|have|got)\s+)?i\b|(?:more|fewer|higher|better)\s+(?:trivia\s+)?(?:wins?|points?|scores?)\s+than)\b/i

// third-person stats ask — "how many points does sourlemonz82 have", "@bob's trivia wins".
// deliberately narrow: only wins/points/streak wording, never "X's stats" or "where does X
// rank", which read as the streamer's in-game rating and would drag the trivia board into an
// answer about hearthstone. STANDINGS_RE only covers first-person ("my points", "how many wins
// do i have"), so a named-chatter ask injected NOTHING and the bot deflected ("no standings
// loaded for X") while that chatter's real row sat in the DB. capture groups hold the name.
const TARGET_NAME = '@?([a-z0-9_]{2,25})'
export const TARGET_STATS_RE = new RegExp(
  `\\bhow\\s+many\\s+(?:trivia\\s+)?(?:wins?|points?|scores?)\\s+(?:does|has|did)\\s+${TARGET_NAME}\\b` +
  `|\\bdoes\\s+${TARGET_NAME}\\s+have\\s+(?:any\\s+)?(?:trivia\\s+)?(?:wins?|points?|scores?)\\b` +
  `|\\b${TARGET_NAME}['\u2019]s\\s+(?:trivia\\s+)?(?:wins?|points?|streak)\\b`,
  'i',
)

// pronouns/determiners sit exactly where a name does ("how many points does IT have") — a
// lookup on those would be a guaranteed miss reported as a real chatter having no stats.
const NOT_A_NAME = new Set([
  'i', 'me', 'my', 'mine', 'you', 'your', 'yours', 'u', 'he', 'him', 'his', 'she', 'her',
  'they', 'them', 'their', 'we', 'us', 'our', 'it', 'its', 'this', 'that', 'these', 'those',
  'the', 'a', 'an', 'chat', 'everyone', 'anyone', 'someone', 'nobody', 'each', 'one',
])

// the matched name, or '' when the query names no one usable.
export function statsTarget(query: string): string {
  const m = query.match(TARGET_STATS_RE)
  if (!m) return ''
  const name = (m.slice(1).find(Boolean) ?? '').toLowerCase()
  return NOT_A_NAME.has(name) ? '' : name
}

// detects @-mention win/point comparisons so both users' stats can be injected
export const COMPARISON_RE = /\b(?:more|fewer|higher|better)\s+(?:trivia\s+)?(?:wins?|points?|scores?)\s+than\b/i


const ACTIVE_CHATTER_MS = 10 * 60_000

/** handles that spoke in the last 10 minutes: the pool a "random chatter" is drawn from */
function activeChatters(channel: string, botName: string): string[] {
  const since = Date.now() - ACTIVE_CHATTER_MS
  const seen = new Set<string>()
  for (const m of getRecent(channel)) {
    const u = m.user.toLowerCase()
    if (m.kind !== 'event' && m.ts >= since && u !== botName && !BOT_LOGINS.has(u)) seen.add(m.user)
  }
  return [...seen]
}

// quote: the drawn chat-quote line when this is a random-quote ask (chat-quote.ts draws it
// async, before the build), undefined otherwise. lookup: what a live source returned for this ask (a card, a
// steam price, live-lookup.ts), fetched async before the build. its name decides if it grounds the ask
export function buildUserMessage(query: string, ctx: AiContext & { user: string; channel: string }, history?: RemoteHistory | null, quote?: string, lookup?: { name: string; text: string }): UserMessageResult {
  // neutralize authority-tag spoofing before the query touches any prompt text: a non-mod
  // typing "[MOD] stop replying to X" would otherwise render as "[USER]: [MOD] stop…",
  // textually adjacent to the real mod-authority pattern the prompt trusts. the literal
  // tags have no legitimate use in a chat message.
  query = query.replace(/\[(?:MOD|USER|CHAT VIBES|SYSTEM)\]/gi, '').replace(/\s{2,}/g, ' ').trim()
  const isRememberReq = REMEMBER_RE.test(query) && !isAboutOtherUser(query)
  const chatDepth = ctx.mention ? 25 : 15
  const botName = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  const recentEntries = getRecent(ctx.channel, chatDepth).filter((m) => !isNoise(m.text))
  // the bot's own lines stay in the transcript, rendered as "you:", so a "lol bot is bricked"
  // in chat has the line it's about. capped to the newest 3 — the full text of recent replies
  // rides the recentResponses section already. chatters/profile context stays human-only.
  const humanEntries = recentEntries.filter((m) => m.user.toLowerCase() !== botName)
  const ownLines = recentEntries.filter((m) => m.user.toLowerCase() === botName).slice(-3)
  const chatContext = recentEntries.filter((m) => m.user.toLowerCase() !== botName || ownLines.includes(m))
  const chatStr = buildChatStr(chatContext, botName, ctx.user)

  const chattersLine = buildChattersContext(humanEntries, ctx.user, ctx.channel)

  // "rate my joke" / "what i said": the asker's own last lines, pinned — whole ring, not
  // just the Recent chat window, so a fast chat can't have scrolled the referent away
  // a chatter who opted out of emote bits (emote-optout.ts), named in an ask the AI handles
  const optedOut = db.emoteOptedOutAmong(query.match(/\w{3,25}/g) ?? []).filter((n) => n !== ctx.user.toLowerCase())
  const optOutLine = optedOut.length ? `\n${optedOut.slice(0, 3).join(', ')} opted out of emote bits aimed at them: aim any at the asker instead, and never make fun of the opt-out.` : ''
  const cardMissLine = isMissingCardName(query)
    ? `\nCard lookup: no Bazaar card or skill is named "${query.trim().slice(0, 40)}". If they mean a card, say there isn't one by that name (bazaardb.gg has the full list) — never describe it as one. If they mean anything else, answer that and leave The Bazaar out.`
    : ''
  const ownLinesLine = OWN_LINES_RE.test(query) ? buildOwnLines(getRecent(ctx.channel), ctx.user, botName, query) : ''

  // "how much is that worth": the pronoun resolves from the lines just above, from the same ring
  const pointsAt = referentLines(query, getRecent(ctx.channel, 8), { botName, isEmote: isExactEmote })
  const referentLine = referentSection(pointsAt)
  const topic = ctx.topic ?? askTopic(query, pointsAt, /\bbazaar\b/i.test(getChannelGame(ctx.channel) ?? '') && isChannelLive(ctx.channel))

  const styleLine = getChannelStyle(ctx.channel)
  const contextLine = styleLine ? `\nChannel: ${styleLine}` : ''

  const timeline = buildTimeline(ctx.channel)
  const timelineLine = timeline !== 'No stream history yet' ? `\nStream timeline:\n${timeline}` : ''

  const threads = getActiveThreads(ctx.channel)
  const threadLine = threads.length > 0
    ? `\nActive convos: ${threads.map((t) => `${t.users.join('+')} re: ${t.topic}`).join(' | ')}`
    : ''

  // pre-resolved game data + knowledge (extractEntities also detects game queries)
  const entities = extractEntities(query)
  // about something else: a Bazaar card that shares a word with it is noise, and it used to shut the
  // web search and steer the answer back to the Bazaar. people it knows about stay
  const elsewhere = offBazaar(topic)
  const sharedWord = elsewhere && entities.isGame
  if (elsewhere) {
    Object.assign(entities, { cards: [], monsters: [], events: [], hero: undefined, tag: undefined, glossary: [], knowledge: otherKnowledge(entities.knowledge), isGame: false })
  }

  // shared keywords (burn, poison, shield, crit…) exist in BOTH games with different
  // rules. while guildrun is on screen — or the question names it — the guildrun rule
  // is the one being asked about, so the bazaar glossary's line is dropped from the
  // prompt before it can answer with the wrong game's mechanics. the bazaar takes the
  // term back the moment the asker says "bazaar".
  const grLive = isGuildrunCategory(getChannelGame(ctx.channel))
  const grOwnsKeyword = (grLive || isGrQuery(query)) && !/\bbazaar\b/i.test(query) && !!grKeywordCard(query)
  if (grOwnsKeyword) entities.glossary = []

  // path of exile 2: the ask names it (or an entity only it has), or the channel is live on
  // it. poe2 owns the ask unless it names the bazaar / hearthstone / guildrun, or — live
  // only — a real Bazaar entity matched and poe2 matched nothing (the home game wins a
  // collision that poe2 itself can't claim). when poe2 owns, the Bazaar's data is dropped
  // BEFORE the prompt is built: "rage" is Karnok's glossary line and a PoE2 mechanic, and
  // two games' rules for one word in one prompt is the mixing both dumps forbid.
  const poe2Named = isPoe2Query(query)
  const poe2Asked = (poe2Named || isPoe2Category(getChannelGame(ctx.channel)))
    && !/\bbazaar\b/i.test(query) && !isHsCardQuery(query) && !isGrQuery(query)
  const poe2 = poe2Asked ? poe2Context(query) : { text: '', prices: '', patch: '', grounded: false }
  const poe2Owns = poe2Asked && (poe2Named || poe2.grounded
    || !(entities.cards.length > 0 || entities.monsters.length > 0 || !!entities.hero))
  if (poe2Owns) {
    entities.cards = []
    entities.monsters = []
    entities.events = []
    entities.hero = undefined
    entities.tag = undefined
    entities.glossary = []
    // only the kripp and poe2 lines survive ("rage" must not pull in the Karnok entry)
    entities.knowledge = entities.knowledge.filter((k) => /^(?:Kripp|PoE2)\b/.test(k))
  }
  // "do you have an rng generator" / "coin flip heads= this is rigged": the words are about the draw,
  // not the monster or skill that shares one
  const askRecent = getRecent(ctx.channel, 6).map((m) => m.text)
  if (isRngAsk(query, askRecent) || isCoinAsk(ctx.displayQuery ?? query)) {
    Object.assign(entities, { cards: [], monsters: [], events: [], hero: undefined, tag: undefined, glossary: [], knowledge: [], isGame: false })
  }
  const poe2Line = poe2Owns && poe2.text ? `\n${poe2.text}` : ''
  const poe2PricesLine = poe2Owns && poe2.prices ? `\n${poe2.prices}` : ''
  const poe2PatchLine = poe2Owns && poe2.patch ? `\n${poe2.patch}` : ''

  // channel voice — how chat actually talks (compact for game Qs, full for banter)
  const voiceLine = getChannelVoiceContext(ctx.channel, entities.isGame)
  const voiceBlock = voiceLine ? `\n${voiceLine}` : ''

  // chat culture lessons — skip for game queries (saves tokens)
  let lessonsLine = ''
  if (!entities.isGame) {
    try {
      const lessons = db.getTopChatLessons(5)
      if (lessons.length > 0) {
        lessonsLine = `\nChat culture:\n${lessons.map((l) => `- ${l.lesson}`).join('\n')}`
        setImmediate(() => {
          for (const l of lessons) db.bumpChatLesson(l.id)
        })
      }
    } catch {}
  }

  // live board (companion frame via EBS), two lanes: a board-shaped ask rides inside
  // Game data — it's the direct answer, licensing the game token budget + stat guards
  // like a dump lookup. any OTHER query gets it as a separate ambient section below,
  // which deliberately does NOT set hasGameData: the board carries no numbers, so the
  // fabricated-stats guard must stay armed while the model banters over it.
  // questions about the bot itself. costs nothing on every other message: empty unless asked.
  const selfLine = selfContext(query, askRecent)

  const boardShaped = isBoardQuery(query)
  const boardLine = boardShaped ? getBoardLine(ctx.channel) : ''
  const ambientBoardLine = !boardShaped ? getBoardLine(ctx.channel, true) : ''
  let gameBlock = ''
  let hasGameData = false
  if (entities.isGame || boardLine || poe2Owns) {
    const knowledge = entities.knowledge.length > 0
      ? `\nContext:\n${entities.knowledge.join('\n')}`
      : ''
    // poe2 owns the ask → the Bazaar's roster / card / keyword blocks stay out of the prompt
    const gameData = [poe2Owns ? '' : buildGameContext(entities, ctx.channel), boardLine].filter(Boolean).join('\n')
    // on a poe2-owned ask the knowledge line is a fact anchor, not data: only real poe2
    // cards / prices (set below) license the stat guards to relax
    hasGameData = !!(gameData || (knowledge && !poe2Owns))
    gameBlock = [
      knowledge,
      gameData ? `\nGame data:\n${gameData}` : '',
    ].filter(Boolean).join('')
  }

  const aside = sharedWord && !gameBlock ? entities.knowledge : []

  // bot stats injection
  const BOT_STATS_RE = /\b(how many|how much|queries|requests|usage|analytics|traffic|stats|popular|users?|commands?)\b.*\b(you|bot|bazaarinfo|per (min|hour|day)|get|have|serve|handle)\b/i
  let statsLine = ''
  if (BOT_STATS_RE.test(query) || /\b(per (min|hour|day)|qpm|queries per)\b/i.test(query)) {
    try {
      const s = db.getBotStats()
      statsLine = `\nBot stats: ${s.totalUsers} users lifetime, ${s.totalCommands} commands + ${s.totalAsks} AI chats total. Today: ${s.todayCommands} commands, ${s.todayAsks} AI chats, ${s.uniqueToday} unique users.`
    } catch {}
  }

  // trivia standings injection — the bot tracks a per-channel TRIVIA leaderboard + each
  // chatter's wins/points/streak/last-result. without this the model assumed "leaderboard"
  // meant the streamer's unseeable in-game ranked ladder and deflected ("not something i can
  // see"). fire on any standings / ranking / "who's winning" / "my points" intent and hand it
  // the real rows so it answers from data, in voice. mirrors the BOT_STATS_RE injection above.
  // STANDINGS_RE is defined at module level (exported for tests).
  let standingsLine = ''
  const statsTargetUser = statsTarget(query)
  if (STANDINGS_RE.test(query) || statsTargetUser) {
    try {
      const board = db.getTriviaLeaderboard(ctx.channel, 5)
      if (board.length === 0) {
        standingsLine = `\nTrivia standings: no trivia has been played in this channel yet — there is no leaderboard to show (you track a TRIVIA leaderboard, NOT the streamer's in-game ranked ladder — never claim to see that).`
      } else {
        const rows = board.map((l, i) => `${i + 1}. ${l.username} (${l.points}pts)`).join(' | ')
        const parts = [`Trivia standings (this channel — REAL data, answer from this; it's YOUR trivia leaderboard, NOT the streamer's in-game rank, which you can't see):\n${rows}`]
        const me = db.getUserStats(ctx.user, ctx.channel)
        if (me && me.trivia_wins > 0) {
          const rank = board.findIndex((l) => l.username.toLowerCase() === ctx.user.toLowerCase())
          const place = rank >= 0 ? `, #${rank + 1}` : ', outside top 5'
          const streak = me.trivia_best_streak ? `, best streak ${me.trivia_best_streak}` : ''
          parts.push(`${ctx.user}'s trivia: ${me.trivia_wins} wins, ${me.trivia_points}pts${streak}${place}`)
        } else {
          parts.push(`${ctx.user} has no trivia wins yet`)
        }
        // named-chatter ask ("how many points does sourlemonz82 have") — inject THEIR real
        // row so the answer comes from the DB. an unknown name is said plainly; the model is
        // told not to guess a number, because a made-up score is worse than "no record".
        if (statsTargetUser && statsTargetUser !== ctx.user.toLowerCase()) {
          const t = db.getUserStats(statsTargetUser, ctx.channel)
          const tRank = board.findIndex((l) => l.username.toLowerCase() === statsTargetUser)
          parts.push(
            t && (t.trivia_wins > 0 || t.trivia_points > 0)
              ? `${statsTargetUser}: ${t.trivia_wins} wins, ${t.trivia_points}pts${tRank >= 0 ? `, #${tRank + 1}` : ', outside top 5'}`
              : `${statsTargetUser}: no trivia wins or points on record — say that plainly, never guess a number`,
          )
        }
        // @-mention comparison ("do i have more wins than @bob") — inject target's stats
        // using "you: N wins" form so STAT_LEAK ("you have N wins") does NOT blank it.
        const atTarget = query.match(/@([a-zA-Z0-9_]+)/)
        if (COMPARISON_RE.test(query) && atTarget) {
          const targetUser = atTarget[1].toLowerCase()
          const target = db.getUserStats(targetUser, ctx.channel)
          const aWins = me?.trivia_wins ?? 0
          const aPoints = me?.trivia_points ?? 0
          const targetStr = target
            ? `${targetUser}: ${target.trivia_wins} wins ${target.trivia_points}pts`
            : `${targetUser}: no trivia stats`
          parts.push(`comparison: you: ${aWins} wins ${aPoints}pts, ${targetStr}`)
        }
        // getLastTriviaResult returns the NEWEST round, and createTriviaGame inserts at round
        // START — so during a live round it's the in-flight answer. never surface it mid-round.
        const last = isGameActive(ctx.channel) ? null : db.getLastTriviaResult(ctx.channel)
        if (last) parts.push(last.winner ? `last round: ${last.winner} won (answer: ${last.answer})` : `last round: nobody got it (answer: ${last.answer})`)
        standingsLine = `\n${parts.join('\n')}`
      }
    } catch {}
  }

  // trivia-round reference injection — when a chatter says "fact check that trivia answer",
  // "was that right", "the answer was wrong" etc. right after a round, the model had ZERO
  // memory of the round it just ran and deflected ("WHAT trivia answer? catch me up"). the
  // round's question+answer live in the DB (getLastTriviaResult); hand them over so the bot
  // resolves "that answer" to the real round instead of asking the chatter to re-explain.
  // gated to !standingsLine so we don't double-inject the last result (standings already has it).
  // never inject during a live round — createTriviaGame inserts the answer at round START,
  // so getLastTriviaResult would hand a chatter the in-flight answer ("!b fact check that").
  let triviaRefLine = ''
  if (!standingsLine && !isGameActive(ctx.channel) && TRIVIA_REF_RE.test(query)) {
    try {
      const last = db.getLastTriviaResult(ctx.channel)
      if (last) {
        const outcome = last.winner ? `${last.winner} got it` : 'nobody got it'
        triviaRefLine = `\nMost recent trivia round (REAL — this is the round the chatter means by "that"/"the" answer; answer or fact-check from THIS, never ask which round):\nQ: ${last.question}\nA: ${last.answer} (${outcome})`
      }
    } catch {}
  }

  // a chatter disputing the bot's last line. live 2026-09-07 (mcginnis): told it was wrong,
  // the model agreed by INVENTING a replacement fact ("my mistake, she's a Bazaar hero") and a
  // reason ("my brain went to overwatch"), three replies running. the hint names the two
  // honest paths — data-backed claim: hold it; memory claim: concede and stop asserting — and
  // fires only when there IS a bot line to dispute. soft shapes ("it doesnt have stun") need
  // the exchange to actually be with the bot: its line is the newest in the transcript, or
  // the ask is a reply/@mention to it.
  const lastIsBot = recentEntries.length > 0 && recentEntries[recentEntries.length - 1].user.toLowerCase() === botName
  const talkingToBot = lastIsBot || !!ctx.mention || ctx.replyParent?.login?.toLowerCase() === botName
  const pushback = ownLines.length > 0 && !triviaRefLine && (PUSHBACK_RE.test(query) || (talkingToBot && PUSHBACK_SOFT_RE.test(query)))
  const disputed = ctx.dispute ? disputeLine(ctx.dispute, ctx.displayQuery ?? query, ctx.channel, history) : ''
  const pushbackLine = disputed ? disputed : pushback
    ? '\nPUSHBACK: [USER] disputes your previous line ("you:" in Recent chat). Claim came from a context section (Game data/Live board/Recent chat/etc)? hold it, restate once. From memory, or you cant tell? concede in one clause, then ONLY what you are certain of. Never invent a replacement fact, a reason, or an excuse to agree.'
    : ''

  // activity context
  const activityLine = getActivityFor(query)
  const activityBlock = activityLine ? `\nActivity: ${activityLine}` : ''

  // live patch/event awareness — authoritative from bazaardb patchnotes (fail-soft: getPatchInfo
  // returns null on any fetch/parse failure or stale cache, so we inject nothing and never
  // hallucinate a patch). only on a meta "what's new / is there an event" query.
  // "whats new in yourself" is about the bot: the game's patch line beside it became the answer
  const isMetaQuery = META_QUERY_RE.test(query) && (!selfLine || /\b(?:patch|bazaar|game|event)\b/i.test(query))
  const patch = isMetaQuery ? resolvePatch(getPatchInfo()).info : null
  const size = patch?.sizeBadge ? `, size ${patch.sizeBadge}` : ''
  // bazaardb's patchnotes only names an event once it lists one; the devs' own steam
  // announcement lands first. when that exists, "none" would be a lie.
  const officialEvent = isMetaQuery ? getOfficialEventLine() : ''
  const noEvent = officialEvent ? 'see the official announcement below' : 'none — no special limited-time event is running right now'
  const patchLine = patch
    ? `\nCurrent game patch (authoritative — answer "what's new / is there an event" from THIS, don't deflect): ${patch.latestPatch} (${patch.patchDate}${size}); active event: ${patch.activeEvent ?? noEvent}.`
    : ''
  const officialEventLine = officialEvent ? `\n${officialEvent}` : ''
  // hand-grounded notes for the newest patch — the only source of "what actually changed",
  // since the dump carries current stats but no deltas. query-ranked, capped at 3, so the
  // scope line carries the real totals — three bullets must never read as the whole patch.
  const fresh = isOverlayFresh()
  const notes = isMetaQuery && fresh ? selectNotes(query) : []
  const scope = notes.length ? patchScope() : null
  const scopeLine = scope
    ? `\nscope: ${scope.newCards.length} new cards/skills${scope.newCards.length ? ` (${scope.newCards.join(', ')})` : ''}, ${scope.changed} existing cards changed. the bullets below are a sample, not the full list.`
    : ''
  // a brand-new card asked by name before the card database has it — ground it from the notes
  const newNote = !notes.length && fresh ? newCardNote(query, (n) => !!exact(n)) : null
  const notesLine = notes.length
    ? `\nPatch ${OVERLAY.version} "${OVERLAY.name}" notes (real, from the official notes — use these, don't invent others):${scopeLine}\n- ${notes.join('\n- ')}`
    : newNote
      ? `\nNew in patch ${OVERLAY.version} (official notes; the card database hasn't added it yet — use this, don't invent stats):\n- ${newNote}`
      : ''

  // next-stream schedule — the command layer answers most "when's the stream?" asks
  // deterministically, but a conversationally-phrased one can slip through to AI. inject the
  // real prediction so the model relays actual numbers (or "not enough data"), never invents a
  // time. scheduleContext itself carries the "do not guess" instruction. fail-soft: '' otherwise.
  // also fires when a RECENT CHAT line is schedule-shaped and the query merely relays it
  // ("do you have an answer for @X?") — the model can see the question in chat context, so
  // it needs the real numbers there too, or it deflects with "i don't track schedules".
  const askedSchedule = isScheduleQuery(query)
  const schedShaped = askedSchedule || getRecent(ctx.channel, 6).some((m) => isScheduleQuery(m.text))
  // the ask may name another tracked channel ("when kripp getting on" in #mellen)
  const schedTarget = schedShaped ? resolveScheduleChannel(query, ctx.channel) : ctx.channel
  const sched = schedShaped ? snapshotSchedule(schedTarget, Date.now()) : null
  // streamer-stated schedule in the title outranks the stats — surface it when it
  // looks schedule-shaped (title prefetched by ai.ts; cached getter is sync-safe here)
  // only for someone who actually asked about the schedule. the title carries an imperative
  // ("relay the title's plan"), and a title matching TITLE_SCHEDULE_RE on the bare word "back"
  // had the bot relaying it to people who said "you ok?" (live 2026-09-19).
  // a past-stream ask ("when was last stream") is about history; a title is about plans.
  const schedTitle = askedSchedule && sched && !sched.live.isLive && !isPastStreamQuery(query) ? displayTitle(getCachedChannelTitle(schedTarget)) : null
  const titleLine = schedTitle && TITLE_SCHEDULE_RE.test(schedTitle)
    ? ` ${schedTarget}'s CURRENT TITLE: "${schedTitle}" — if the title states when the stream returns, that OVERRIDES the prediction; relay the title's plan.`
    : ''
  // asked HOW the prediction is made, not when — ground the method too. a bare sample
  // count once read to the model as "a rolling window of 15 starts, oldest drops off",
  // which it then explained to a mod as fact. costs nothing on a normal schedule ask.
  const methodLine = sched && isScheduleMethodQuery(query) ? `\n${SCHEDULE_METHOD}` : ''
  // pulled in by a chat line rather than the ask itself: real numbers for a relay, but the
  // model must not answer a question nobody put to it.
  const schedBackground = sched && !askedSchedule
    ? ' (background — a chat line asked this, [USER] did not; use it only if it answers them.)'
    : ''
  const scheduleLine = sched
    ? `\n${isPastStreamQuery(query) ? lastStreamContext(schedTarget, sched.sessions, Date.now(), sched.live) : scheduleContext(schedTarget, sched.pred, Date.now(), sched.live)}${titleLine}${methodLine}${schedBackground}`
    : ''

  // live world cup scores — real ESPN data, injected only on world-cup-shaped queries
  // (fail-soft: '' on missing/stale cache or off-topic query, so nothing to hallucinate
  // from). the fetch itself is refreshed in doAiCall before this builder runs.
  const worldCupLine = getWorldCupLine(query)
  const fortniteLine = fortniteContext(query, Date.now())

  // live local weather — real Open-Meteo data, injected only on weather-shaped queries
  // (fail-soft: honest "lookup down / place not found / which city?" lines on partial
  // failure, '' otherwise — nothing to hallucinate from). refreshed in doAiCall.
  const cx = clockCtx(ctx)
  const weatherLine = getWeatherLine(query, Date.now(), cx.isPerson)

  // the time somewhere else, or one of our ET times in their zone — computed, never the
  // model's own arithmetic off the ET clock line. geocode warmed in doAiCall.
  const clockLine = getClockLine(query, {
    ...cx,
    schedAsked: askedSchedule,
    instants: clockInstants(schedTarget, sched, isPastStreamQuery(query)),
    said: ownLines.at(-1)?.text,
  })

  // the channel title, when that is what they asked for. the Stream line carries it too, but a
  // bare "title" reads as "write me a title" without an explicit pointer (live 2026-09-07,
  // twice: the bot improvised one). '' when no title is cached — the Stream line then says
  // nothing about it and the model has nothing to quote.
  // the gate reads the chatter's own words: `query` may be scaffolding we wrote (bare-!b builds
  // one out of a chat snippet), and "[USER] is asking for" must be true of a real person.
  const titleAsk = isTitleQuery(ctx.displayQuery ?? query)
  // the ask may name another tracked channel — answer about that one, and say whose it is.
  // reading ctx.channel blindly handed one streamer's title to another (live 2026-09-20).
  const titleTarget = titleAsk ? resolveScheduleChannel(query, ctx.channel) : ctx.channel
  // the /helix/streams poll carries the title free every ~60s while a channel is live, so it
  // backs up the /channels cache — a title ask must never miss on a stream chat can see.
  const askedTitle = titleAsk ? displayTitle(getCachedChannelTitle(titleTarget) ?? getStreamInfo(titleTarget)?.title) : null
  const channelTitleLine = askedTitle
    ? `\nChannel title for ${titleTarget} (REAL, read from twitch — this is ${titleTarget}'s title and nobody else's; quote it as-is): "${askedTitle}"`
    // asked for a title the lookup could not produce. saying nothing left the Stream line as the
    // only title in context, and the model handed THIS channel's title to the streamer they named.
    : titleAsk
      ? `\nChannel title for ${titleTarget}: the twitch lookup came back with nothing. say you couldn't pull it${titleTarget !== ctx.channel ? ` — and never answer with ${ctx.channel}'s title instead` : ''}. never invent one.`
      : ''

  // what he's wearing — read off the live stream thumbnail once per broadcast (shirt.ts).
  // chat bets on the colour, so every branch of this line is either a real read or an
  // explicit "no look yet"; there is nothing here to guess from.
  const shirtLine = getShirtLine(ctx.channel, query)
  // a roll ask gets a real roll — the chatter's own words, never our bare-!b scaffolding
  const diceLine = getDiceLine(ctx.displayQuery ?? query)
  // coin, random number / hero / item / chatter, a pick among listed options, the 8-ball
  const chanceLine = getChanceLine(ctx.displayQuery ?? query, ctx.user, {
    heroes: getHeroNames,
    items: () => getItems().map((c) => c.Title),
    // a quote's author IS the random chatter: a second draw would name someone else
    chatters: () => (quote === undefined ? activeChatters(ctx.channel, botName) : []),
  })

  // hearthstone battlegrounds standings — kripp's chat is a hearthstone chat, and a BG
  // rating ask used to get "THIS is bazaar chat not hearthstone's". official blizzard data
  // or nothing: the block states plainly when a player simply isn't on the ranked board.
  const hsLine = isHsRatingQuery(query) ? `\n${hsContext(query, extractSubject(query))}` : ''

  // hearthstone battlegrounds CARD data — same reasoning one step further. the leaderboard
  // block above answers "what's his rating"; this answers "what does brann do", which the
  // model was otherwise answering from memory with nothing checking it.
  // two ways in: the question names hearthstone/BG, or the channel is literally streaming
  // Hearthstone right now — during a BG stream a bare card name is a BG card, not a coincidence.
  // deliberately NOT fired on a Bazaar-entity query: this bot's home game wins name collisions.
  // a NAMED Bazaar entity wins the collision, not merely a game-shaped query: "what's on
  // his board" is game-shaped, and during a Hearthstone stream it is unambiguously about
  // the Hearthstone board. gating on entities.isGame sent it to the Bazaar dump instead.
  const bazaarEntity = entities.cards.length > 0 || entities.monsters.length > 0 || !!entities.hero
  const hsLive = isHearthstoneCategory(getChannelGame(ctx.channel))
  // during a Hearthstone stream a board question is a Hearthstone board question, full
  // stop — that one beats even a named Bazaar entity, because nobody asks about a Bazaar
  // board while watching Battlegrounds.
  const hsShaped = isHsCardQuery(query) || (hsLive && (isHsBoardQuery(query) || !bazaarEntity))
  // the don't-answer-from-memory line needs the chatter to have actually asked about
  // hearthstone. keyed off the live category alone it fired on "yo whats good" — the
  // word "good" is card-intent, a greeting is not a card question.
  const hsCard = hsShaped
    ? hsCardContext(query, isHsCardQuery(query) && isHsCardIntent(query) && !isHsRatingQuery(query))
    : { text: '', grounded: false }
  const hsCardLine = hsCard.text ? `\n${hsCard.text}` : ''
  // real card numbers in the prompt are what license the stat guards to relax — the miss
  // line has none, and must leave them armed.
  if (hsCard.grounded) hasGameData = true

  // the LIVE battlegrounds board, read out of the game's own log by the companion. two
  // lanes exactly like the Bazaar board: a board-shaped ask gets the direct answer, any
  // other message gets it as background the model may use if it fits. only ever present
  // when the companion is actually feeding frames, so there is nothing to invent from.
  const hsBoardShaped = hsShaped && isHsBoardQuery(query)
  const hsBoard = hsShaped ? getHsBoardLine(ctx.channel, query, !hsBoardShaped) : ''
  // asked about the board with nothing coming through, say so. an unanswered board
  // question is exactly where the model invents one, and this is the only thing in
  // context that stops it — see HS_NO_BOARD.
  const hsBoardLine = hsBoard ? `\n${hsBoard}` : (hsBoardShaped ? `\n${HS_NO_BOARD}` : '')
  // unlike the Bazaar board, a REAL one carries numbers — tier, stats, health — so it is
  // genuine game data and the ungrounded-stat check should measure the reply against it.
  // the no-board line carries none, and must leave the invented-stat guards armed.
  if (hsBoard && hsBoardShaped) hasGameData = true

  // guildrun game data — kripp's third game (aug 2026), same reasoning as the hs block:
  // the question names guildrun, or the channel is literally streaming it and neither
  // the Bazaar dump nor hearthstone claimed the query. a NAMED home-game entity always
  // wins the collision; a 2026 game the model has never seen loses every memory contest.
  // grLive + grOwnsKeyword computed up top (before the bazaar glossary was built).
  // a keyword the guildrun glossary owns keeps the query guildrun-shaped even when a
  // bazaar entity coincidentally matched — the bazaar's own line was already dropped.
  // naming the bazaar opts out entirely: two games' rules for one term in one prompt
  // is exactly the mixing the guildrun block forbids.
  const grShaped = isGrQuery(query)
    || grOwnsKeyword
    || (grLive && !bazaarEntity && !hsShaped && !/\bbazaar\b/i.test(query))
  const gr = grShaped
    ? grContext(query, isGrIntent(query))
    : { text: '', grounded: false }
  const grLine = gr.text ? `\n${gr.text}` : ''
  if (gr.grounded) hasGameData = true
  // poe2 real data in the prompt licenses the stat guards to relax, same as guildrun's
  if (poe2Owns && poe2.grounded) hasGameData = true

  // whatever else is on stream (or named in the ask) gets its dossier: genre, studio,
  // release, price, blurb, newest steam news. the anchor for a 2026 title the model
  // never saw — not a data section, so hasGameData stays false and the stat guards
  // keep their other-game waiver logic (ai.ts).
  const liveGame = getChannelGame(ctx.channel)
  const liveDossier = isChannelLive(ctx.channel) && isUngroundedGame(liveGame) ? getGameDossierLine(liveGame, 'on stream') : ''
  const namedGame = OTHER_GAME_RE.exec(query)?.[0]
  const namedCanon = namedGame ? canonicalGameName(namedGame) : ''
  const namedDossier = namedCanon && !liveDossier.includes(`: ${namedCanon}`) ? getGameDossierLine(namedCanon, 'asked about') : ''
  const gameLine = [liveDossier, namedDossier].filter(Boolean).map((l) => `\n${l}`).join('')

  // "what's new / meta / patch" intent: gates the guildrun news line and boosts it past budget eviction
  const newsIntent = /\b(meta|patch|nerf|buff|broken|busted|op|tier|balance|community|drama|hype|controvers|complain|what'?s\s+(?:new|happening|going on)|everyone|people)\b/i.test(query)
  // official steam patch notes — the answer to "whats new in guildrun". only on a
  // guildrun-shaped ask that is actually about news/patches, so it never spends
  // budget on a hero question.
  const grNews = grShaped && newsIntent ? getGrNewsLine() : ''
  const grNewsLine = grNews ? `\n${grNews}` : ''
  const emoteLine = hasGameData ? '' : '\n' + formatEmotesForAI(ctx.channel, getRecentEmotes(ctx.channel))

  // hot exchange cache
  const hot = getHotExchanges(ctx.user, ctx.channel)
  const isShortFollowup = query.split(/\s+/).length <= 5 && hot.length > 0
  let hotLine = ''
  if (hot.length > 0) {
    const now = Date.now()
    // one line per distinct ask, the newest kept, and never the ask being answered now: a
    // listed repeat is countable, and a counted repeat comes back as a dunk ("you're on
    // question two now"). asked twice = answered twice, fresh.
    const norm = (q: string) => q.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    const askNorm = norm(query)
    const latest = new Map(hot.map((e) => [norm(e.query), e]))
    const lines = hot.filter((e) => latest.get(norm(e.query)) === e && norm(e.query) !== askNorm).map((e) => {
      const ago = Math.round((now - e.ts) / 60_000)
      const label = ago < 1 ? 'just now' : `${ago}m ago`
      return `${label}: "${e.query}" → you: "${e.response}"`
    })
    if (lines.length) hotLine = `\nYour recent convo with ${ctx.user}:\n${lines.join('\n')}`
  }
  const isContinuationLike = /\b(continue|extend|expand|keep going|more of that|expand on|next part|part \d)\b/i.test(query) && hot.length > 0

  // contextual recall
  // chat history recall
  // a quote ask is answered by the drawn line, not by a keyword dig through recent chat
  const chatRecallLine = quote === undefined && !disputed ? buildChatRecall(query, ctx.channel, ctx.user, history) : ''
  // the bot's own old answers. beside real chat lines they get read as proof of what someone
  // said, so they sit out then, unless the ask is about what the bot said
  const recallLine = isShortFollowup || disputed || (chatRecallLine && !BOT_SAID_RE.test(query)) ? '' : buildRecallContext(query, ctx.channel)

  // a game that needs true things about a real chatter gets the real record, or a plain "none"
  const personFactsLine = factsGameLine(query, ctx.channel, hot, history)
  // the drawn line, or — mid quote game — who said the last one, so a guess gets judged for
  // real. a facts game in play owns the turn: two game answers in one prompt cross threads
  const quoteText = quote ?? (personFactsLine || query.length > 100 ? '' : quoteGameLine(ctx.channel, query))

  // channel-wide recent responses — anti-repetition
  const recentAll = getChannelRecentResponses(ctx.channel)
  const hotSet = new Set(hot.map((e) => e.response))
  const deduped = recentAll.filter((r) => !hotSet.has(r))
  // extract referenced chatters and quoted phrases from recent responses — burned material
  const burnedNames = new Set<string>()
  const burnedQuotes = new Set<string>()
  for (const r of deduped) {
    for (const m of r.matchAll(/@(\w+)/g)) burnedNames.add(m[1].toLowerCase())
    // extract names used as subjects (word at start or after period/comma) — but NOT on game
    // queries: "burn is busted" / "vanessa is everywhere" would burn the mechanic/hero and
    // steer the model AWAY from naming the correct answer on a follow-up game question.
    if (!entities.isGame) {
      for (const m of r.matchAll(/(?:^|[.,]\s+)(\w{3,20})\s+(?:wins?|said|just|is|was|has|had|does|did)\b/gi)) {
        const name = m[1].toLowerCase()
        if (!/^(the|this|that|what|who|how|but|and|not|its|you|dude|bro|man)$/.test(name)) burnedNames.add(name)
      }
    }
    for (const m of r.matchAll(/"([^"]{8,60})"/g)) burnedQuotes.add(m[1])
  }
  const burnedLine = burnedNames.size > 0
    ? `\nBURNED references (pick DIFFERENT chatters/quotes): ${[...burnedNames].join(', ')}${burnedQuotes.size > 0 ? ` | quotes: ${[...burnedQuotes].slice(0, 8).map(q => `"${q}"`).join(', ')}` : ''}`
    : ''
  // Full text of the 8 most-recent responses, NEWEST FIRST. Two-tier anti-repetition:
  // distinctive @names + quoted phrases from ALL stored responses are always present
  // via burnedLine above (the precise "you already said that" tripwire), while full
  // premises are kept for the freshest 8. Newest-first matters because this section is
  // truncatable — under tight budget fitToBudget keeps the head, so the head must be
  // the newest. The old 12×200ch block was a budget whale that starved the tail.
  const injectResponses = deduped.slice(-8).reverse()
  const recentLine = injectResponses.length > 0
    ? `\nYour recent responses (never repeat a phrase, punchline, item combo or premise from these verbatim — a similar question gets a new angle. a callback to one is fine when [USER] or chat just referenced it):\n${injectResponses.map((r) => `- "${r.length > 140 ? r.slice(0, 140) + '…' : r}"`).join('\n')}${burnedLine}`
    : ''

  // copypasta few-shot examples. pasta RECALL (recite an existing chat pasta) is NOT
  // creative generation — it must skip voice samples / BURNED-premise framing, but still
  // gets the creative hardcap (400ch) so a recited pasta isn't chopped to a short-reply cap.
  const pastaRecall = isPastaRecall(query)
  const isPasta = /\b(copypasta|pasta)\b/i.test(query) && !pastaRecall
  const isCreative = pastaRecall || isPasta || isContinuationLike
    || /\b(continue|extend|expand|write|make|create|do)\b.{0,20}\b(scene|story|bit|narrative|fanfic|monologue|rant|copypasta|pasta|lore|saga)\b/i.test(query)
    || /\b(do the \w+test|plebtest|emote\s*(wall|spam|test)|wall of (emotes|text)|spam\s+(all|every)\s+emote|paste\b|give me a wall|as many\s*(times|as)\s*(you|u|ur)|\bspam\s+\w+\b|\brepeat\b.{0,15}\b(times|emote))\b/i.test(query)
  // recall recites verbatim from context — no emote/topical generation injections
  const fullEmoteLine = (isCreative && !pastaRecall) ? `\nAll channel emotes: ${getEmotesForChannel(ctx.channel).join(' ')}` : ''

  // detect emotes mentioned in query — give AI their descriptions so it can incorporate them
  let queryEmoteLine = ''
  if (isCreative && !pastaRecall) {
    const descriptions = getDescriptions()
    const channelEmotes = getEmotesForChannel(ctx.channel)
    const queryWords = query.split(/\s+/)
    const found: string[] = []
    for (const word of queryWords) {
      // case-insensitive match against channel emotes ("chud?" is still chud)
      const lower = word.toLowerCase()
      const bare = lower.replace(/[?.,!]+$/, '')
      const match = channelEmotes.find((e) => e.toLowerCase() === lower) ?? channelEmotes.find((e) => e.toLowerCase() === bare)
      if (match && descriptions[match]) {
        const d = descriptions[match]
        const extra = [d.use ? `used for ${d.use}` : '', d.avoid ? `not for ${d.avoid}` : ''].filter(Boolean).join(', ')
        found.push(`${match}: ${d.desc}${extra ? ` — ${extra}` : ''} (${d.mood})`)
      }
    }
    if (found.length > 0) {
      queryEmoteLine = `\nEmotes in request — FEATURE these prominently: ${found.join(', ')}`
    }
  } else if (!pastaRecall) {
    // any other ask: what each emote in it means to chat, so "what does krippPain mean" — or a
    // question that ends in one — reads the emote the way chat does instead of guessing.
    // exact case only; names that double as plain words (oh, gg) skipped. bttv / sub emotes
    // carry no "can't post" marker on purpose: the model narrated it back to chat ("wish i
    // could post it"), which is worse than it typing the name.
    const found = new Map<string, string>()
    for (const word of query.split(/\s+/)) {
      const hit = lookupEmote(word) ?? lookupEmote(word.replace(/[?.,!]+$/, ''))
      if (!hit || hit.d.word || found.has(hit.name)) continue
      found.set(hit.name, `${hit.name} = ${emoteGloss(hit.d)}`)
      if (found.size >= 4) break
    }
    if (found.size > 0) queryEmoteLine = `\nEmotes in the ask (what chat means by each): ${[...found.values()].join(' | ')}`
  }

  // any emote name in the ask (7tv, heatsync inventory) that has no description: without this the
  // model guesses a source for the word ("it's a BTTV emote") or hunts for it in the game data
  const askEmotes = [...new Set(query.split(/\s+/).filter((w) => w.length >= 3 && isExactEmote(w) && !getDescriptions()[w]))].slice(0, 4)
  const askOwned = askEmotes.filter(botOwnsHsEmote)
  const askEmoteLine = askEmotes.length
    ? `\nEmote names in the ask: ${askEmotes.join(' ')} — emotes the chatter can see, not Bazaar items. react to the vibe, never name which site they come from.`
      + (askOwned.length ? ` you own ${askOwned.join(' ')} too: usually end your reply with it, as the emote itself. never copy the ask back.` : '')
    : ''

  const recentPastas = isPasta
    ? deduped.filter((r) => r.length > 150).map((r) => `- ALREADY USED: "${r}"`)
    : []
  let todayWordsBlock = ''
  if (isPasta) {
    const timeWindow = parseChatTimeWindow(query)
    if (timeWindow) {
      try {
        const msgs = db.getChannelMessagesSince(ctx.channel, timeWindow.sinceExpr)
        if (msgs.length > 0) {
          // rank by frequency, drop common english stopwords so signal isn't drowned by "the/and/you"
          const counts = new Map<string, number>()
          for (const msg of msgs) {
            if (msg.startsWith('!') || msg.startsWith('/')) continue
            for (const w of msg.split(/\s+/)) {
              const clean = w.replace(/[^a-zA-Z']/g, '').toLowerCase()
              if (clean.length < 3 || STOP_WORDS.has(clean)) continue
              counts.set(clean, (counts.get(clean) ?? 0) + 1)
            }
          }
          const words = [...counts.entries()]
            .filter(([, c]) => c >= 2)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 200)
            .map(([w]) => w)
          if (words.length > 0) {
            todayWordsBlock = `\n${timeWindow.label} chat vocabulary (${msgs.length} msgs, top ${words.length} repeated words — bias toward these for voice):\n${words.join(', ')}\n`
          }
        }
      } catch {}
    }
  }

  const pastaExs = isPasta ? randomPastaExamples(3) : []
  const pastaBlock = isPasta && pastaExs.length > 0
    ? `\nPasta voice samples (match pacing/density/punchline geometry — IGNORE subject matter):\n${pastaExs.map((p, i) => `${i + 1}. ${p}`).join('\n')}${recentPastas.length > 0 ? `\n\nDO NOT reuse these premises/setups:\n${recentPastas.join('\n')}` : ''}\n`
    : ''

  // topical world-knowledge digest — fresh news/memes for creative path
  const topical = getTopicalDigest()
  const topicalLine = (isCreative && !pastaRecall && topical) ? `\nWorld pulse (recent — pull from this for topical jokes/references):\n${topical}\n` : ''

  // a game question we can't ground is answered honestly (the gates below), but a
  // SUBJECT that keeps coming up ungrounded is a hole in the data — count it so the
  // next Tempo surfaces on its own instead of waiting for someone to read chat.
  // a NAMED other game ("which hero in deadlock") is not a bazaar gap: "hero" is a game
  // term, but the bazaar "do NOT state the mechanic" nudge would only fight the answer
  // (and, with web search offered, the search). its dossier line anchors it instead.
  // an official event announcement in context IS the data for an event ask
  const noGameData = entities.isGame && !hasGameData && !namedGame && !officialEvent && !poe2Owns
  const noVerifiedDefinition = entities.isGame && !poe2Owns && DEFINITIONAL_INTENT.test(query)
    && !/\b(best|worst|good|bad|meta|tier|build|strong|weak|viable|worth|better|op|broken|heroes?|comp|loadout|strat|counter)\b/i.test(query)
    && !gr.grounded // a guildrun-grounded answer is a verified definition, not a gap
    && entities.glossary.length === 0 && entities.knowledge.length === 0
    && entities.cards.length === 0 && entities.monsters.length === 0 && !entities.hero
  // count the subject the CHATTER raised, never the nudge we wrote — replaying the log
  // showed "bluntly", "accurately" and "unanswered" building toward an alert, all of them
  // words out of the bare-!b scaffolding rather than anything chat ever asked about.
  if (noGameData || noVerifiedDefinition) recordGap(ctx.channel, ctx.displayQuery ?? query)

  // build context sections in priority order
  // static voice instructions, not data: sized apart from the budget below. unhinged's hint is
  // ~6k chars — counted against the 3500 cap it left a negative budget and silently evicted
  // EVERY context section (game data, patch, chat) in any unhinged channel.
  const toneText = toneHint(ctx.channel)
  const requiredTail = [
    // clock line — always present, never evicted. the system prompt only carries a bare
    // ISO date, and the model cannot derive a weekday from it: chat asked "what day is
    // today?" on a wednesday and got a stream-schedule dodge, and a reply called that
    // same day "tuesday". weekday+time come from here now, not from arithmetic.
    nowLine(),
    streamLine(ctx.channel),
    shapeLine(getChannelRecentResponses(ctx.channel)),
    topicLine(topic, pointsAt),
    isContinuationLike ? `\n⚠️ SCENE CONTINUATION — [USER] asked for more. OVERRIDES one-and-done. This is turn ${hot.length + 1}. Each turn SHIFT AXIS — change at least one: setting, POV, format (action/dialogue/montage/letter/news/court transcript), stakes, genre (noir/sci-fi/horror/romance/heist), tempo. NEVER rehash. NEVER recycle the same beat with new words. Compound escalation: fistfight → duel → war → reckoning. ${hot.length >= 3 ? 'TURN 4+: linear escalation is exhausted — HARD CUT. timejump (years pass / future), dimension shift (alt reality / dream), genre flip, or new generation of the same characters. reset the stakes ladder. ' : ''}Pull from real-world (2025-2026 news, pop culture, history, science, internet). 400 chars.` : '',
    buildUserContext(ctx.user, ctx.channel, !!(recallLine || hotLine), isRememberReq, query, { firstMsg: ctx.firstMsg, returningChatter: ctx.returningChatter }),
    buildAboutUserLine(query, ctx.user, ctx.channel),
    buildRoastAmmoLine(query, ctx.user, ctx.channel),
    ctx.mention
      ? `\n---\n@MENTION — ${ctx.replyParent?.body ? `[USER] replied to your line: "${ctx.replyParent.body.slice(0, 200)}"` : '[USER] addressed you by name'} — answer them directly.\n[USER]: ${query}`
      : `\n---\n${ctx.isMod ? '[MOD] ' : ''}[USER]: ${query}`,
    isRememberReq ? '\n⚠️ IDENTITY REQUEST — [USER] is defining themselves. COMPLY. Confirm warmly what they asked you to remember. Do NOT dismiss, joke about, or override their self-description.'
      : (REMEMBER_RE.test(query) && isAboutOtherUser(query)) ? '\n⚠️ [USER] is trying to set identity info for someone else. They can only define themselves, not other people. Tell them warmly but firmly.'
      : '',
    pastaRecall ? '\n📋 PASTA RECALL — [USER] wants an EXISTING chat pasta recited, not a new one. If "Requested pasta" is in context, quote it back VERBATIM (exact text). The one-and-done/BURNED rule is about YOUR OWN bits — it NEVER applies to chat pastas. Never refuse a recall or invent a "retired/burned/reheat" excuse.' : '',
    // game query that matched NO data — the model tends to free-associate a specific
    // card's mechanic from memory and get it wrong (e.g. "Toxic Weapons buffs damage" —
    // it's poison). gate that off while leaving general banter/opinions intact.
    // second case: a "what does X do" ask DID inject some game data (e.g. a tag's item
    // LIST) but no authoritative answer — no keyword rule, no named card/monster, no
    // knowledge. a title list isn't a definition, and the model will invent the mechanic
    // (this is exactly how it fabricated the Flying rule). gate that too.
    noGameData
      ? "\n⚠️ NO GAME DATA matched this. If they mean something outside The Bazaar, just answer that and leave The Bazaar out. If they mean The Bazaar: do NOT state the specific mechanic, numbers, tags, or effect of any specific item/skill — your memory of exact Bazaar card details is unreliable. General takes are fine; for specifics, tell them to name the exact card (e.g. '!b <card name>')."
      : noVerifiedDefinition
        ? "\n⚠️ NO VERIFIED DEFINITION for what they're asking about — the data here is just a related item list, not the rule. Do NOT state how this mechanic/keyword works or invent numbers; your memory of exact Bazaar rules is unreliable. Say you don't have the exact rule on that one."
        : '',
    // the channel's tone level (a mod's panel knob) — '' at normal. before directiveHint so
    // a mod order, which comes after it, wins.
    toneText,
    // chat-planted flavor directives that match this query (kept in the required tail so
    // a tight context budget can't evict them). empty when none are active/matching.
    directiveHint(ctx.channel, query, ctx.user),
    // active mod pauses — so "why no trivia" gets an honest answer, never a promise
    // the bot can't keep. empty (zero cost) when nothing is paused.
    suppressHint(ctx.channel),
    // messages left for someone: what is really held, or that nothing is
    relayState(query, ctx.user, ctx.channel).section,
    // "what are you doing / why are you like this" → the live bot-state snapshot, so
    // any plain question about current behavior answers from real state, not a guess.
    // gated on intent to keep the tail lean; the block itself is capped and leak-safe
    // (never carries a live trivia answer).
    SELF_STATE_RE.test(query) ? botStateReport(ctx.channel) : '',
    `\n[USER] = ${ctx.user}`,
  ].filter(Boolean).join('')

  // Section ordering toggles on query intent:
  // - Pure game query (named entity, no recall/mention/creative signal): gameBlock first.
  //   The user is asking about an item/hero/build; data accuracy beats chat awareness.
  // - Everything else: Recent chat first. The bot needs social context to riff,
  //   continue bits, or answer "what's chat doing right now". CHAT_BLOCK_CAP keeps it bounded.
  const isPureGameQuery = entities.isGame
    && !RECALL_INTENT.test(query)
    && !/@[a-zA-Z0-9_]+/.test(query)
    && !isCreative
    && (entities.cards.length > 0 || entities.monsters.length > 0 || !!entities.hero || !!entities.tag)
  // ── Context budget: relevance-scored priority + graceful truncation ──
  // Bases mirror the historical fixed order, so a query with no intent signal
  // behaves exactly as before. Intent boosts lift a section only when the query
  // makes it relevant — voice for banter, recall for "remember when", emotes for
  // emote talk, timeline for stream-history Qs.
  const recallIntent = RECALL_INTENT.test(query) || /\b(remember|earlier|yesterday|last (?:time|stream|night)|moments? ago|while back|before)\b/i.test(query)
  const emoteIntent = isCreative || /\b(emote|emoji|spam|7tv|bttv)\b/i.test(query)
  const historyIntent = /\b(today|tonight|this stream|so far|how long|stream history|been (?:live|streaming|on)|when did (?:you|we|the))\b/i.test(query)

  const recentChatSection: Sec = { name: 'recentChat', text: chatStr ? `Recent chat:\n${chatStr}\n` : '', base: -100, trunc: true }
  const gameBlockSection: Sec = { name: 'gameBlock', text: gameBlock, base: -90 }
  const primaryPair: Sec[] = isPureGameQuery
    ? [{ ...gameBlockSection, base: -100 }, { ...recentChatSection, base: -90 }]
    : [recentChatSection, gameBlockSection]

  const sections: Sec[] = [
    ...primaryPair,
    // a news ask on a guildrun-shaped query — keep the official patch notes through budget eviction
    { name: 'grNews', text: grNewsLine, base: 187, boost: newsIntent ? 190 : 0 },
    // a follow-up ("why?", a reply to the bot's line) is answered FROM this section — a fifth
    // of all asks are one. pinned below the eviction line then; flavor-tier otherwise.
    { name: 'hotConvo', text: hotLine, base: (isShortFollowup || ctx.mention) ? -50 : 10 },
    // ambient live board — unique, current, and short; sits with the flavor tier so a
    // tight budget can still evict it (a board-shaped ask rides gameBlock instead)
    { name: 'liveBoard', text: ambientBoardLine ? `\n${ambientBoardLine}` : '', base: 15 },
    { name: 'chatters', text: chattersLine ? `\n${chattersLine}` : '', base: 20 },
    { name: 'recentResponses', text: recentLine, base: 30, trunc: true },
    { name: 'pastaBlock', text: pastaBlock, base: 40 },
    { name: 'queryEmotes', text: queryEmoteLine, base: 50 },
    { name: 'askEmotes', text: askEmoteLine, base: 45 },
    { name: 'fullEmotes', text: fullEmoteLine, base: 60, trunc: true },
    { name: 'emotes', text: emoteLine, base: 70, boost: emoteIntent ? 55 : 0, trunc: true },
    { name: 'topical', text: topicalLine, base: 80 },
    { name: 'todayWords', text: todayWordsBlock, base: 90, trunc: true },
    { name: 'recall', text: recallLine, base: 100, boost: recallIntent ? 85 : 0, trunc: true },
    // pastaRecall: the requested pasta IS the answer — boost into the never-evict tier so a
    // ~460ch verbatim recite is included whole, not truncated to a lower-priority section's crumbs
    { name: 'chatRecall', text: chatRecallLine ? `\n${chatRecallLine}` : '', base: 110, boost: pastaRecall ? 220 : recallIntent ? 95 : 0, trunc: true },
    { name: 'timeline', text: timelineLine, base: 120, boost: historyIntent ? 95 : 0, trunc: true },
    { name: 'threads', text: threadLine, base: 130 },
    { name: 'channelStyle', text: contextLine, base: 140 },
    { name: 'voice', text: voiceBlock, base: 150, boost: entities.isGame ? 0 : 70 },
    { name: 'lessons', text: lessonsLine, base: 160 },
    { name: 'activity', text: activityBlock, base: 170 },
    { name: 'botStats', text: statsLine, base: 180 },
    // standings / triviaRef are the direct answer when asked — must sort BEFORE primaryPair
    // (recentChat base -100, gameBlock base -90) so the budget loop never evicts them.
    { name: 'triviaStandings', text: standingsLine, base: -110 },
    { name: 'triviaRef', text: triviaRefLine, base: -109 },
    // a dispute of the bot's own line: the honest-path hint must survive any budget
    { name: 'pushback', text: pushbackLine, base: -108.8 },
    // live patch/event line is the direct answer to "what's new" — keep it ahead of primaryPair
    { name: 'patch', text: patchLine, base: -108 },
    // the devs' own event announcement — the direct answer to "is there an event", same tier
    { name: 'officialEvent', text: officialEventLine, base: -107.9 },
    // the actual "what changed" bullets sit right behind the version line, same tier
    { name: 'patchNotes', text: notesLine, base: -107.5, trunc: true },
    // world cup scoreboard is the direct answer when it fires — same never-evict tier
    { name: 'worldCup', text: worldCupLine, base: -107 },
    { name: 'worldCupNote', text: nextCupLine(query), base: -107 },
    // next-stream prediction — direct answer to "when's the stream", never-evict tier
    { name: 'schedule', text: scheduleLine, base: -106 },
    // fortnite friday countdown — exact, direct answer when it fires
    { name: 'fortnite', text: fortniteLine, base: -105.9 },
    // live weather is the direct answer when it fires — same never-evict tier
    { name: 'weather', text: weatherLine, base: -105 },
    // a time somewhere else is the direct answer when it fires — same never-evict tier
    { name: 'clock', text: clockLine, base: -105 },
    // the rolled result IS the answer to "roll" — evicted, the model picks the number itself
    { name: 'dice', text: diceLine, base: -104.9 },
    { name: 'chance', text: chanceLine, base: -104.89 },
    // the drawn quote IS the answer to "give us a random chatter's line" — evicted, the model invents one
    { name: 'quote', text: quoteText, base: -104.885 },
    // evicted, the "truths" about a real person are invented — same never-evict tier
    { name: 'personFacts', text: personFactsLine, base: -104.88 },
    // the shirt bet is the direct answer when it fires — same never-evict tier
    { name: 'shirt', text: shirtLine, base: -104.8 },
    // the title IS the answer to "title" — same never-evict tier
    { name: 'channelTitle', text: channelTitleLine, base: -104.7 },
    // BG standings are the direct answer when they fire — same never-evict tier
    { name: 'hs', text: hsLine, base: -104.5 },
    // BG card text likewise: it IS the answer, and losing it means answering from memory
    { name: 'hsCards', text: hsCardLine, base: -104.4 },
    // guildrun data: same never-evict tier for the same reason — a 2026 game has no
    // safe memory to fall back on, so evicting this IS the hallucination
    { name: 'guildrun', text: grLine, base: -104.35 },
    // path of exile 2: the same never-evict tier — a game whose 1.0 patch is newer than the
    // model has no safe memory, and the live price is wrong by construction from memory
    // a change ask ("was spark nerfed") is answered by the notes: ahead of the entity card
    { name: 'poe2Patch', text: poe2PatchLine, base: -104.345 },
    { name: 'poe2', text: poe2Line, base: -104.34 },
    { name: 'poe2Prices', text: poe2PricesLine, base: -104.33 },
    // the on-stream game's dossier: what "this game" means right now. same tier — a
    // 2026 title answered from memory is the hallucination
    { name: 'gameNow', text: gameLine, base: -104.3 },
    { name: 'background', text: aside.length ? `\nContext:\n${aside.join('\n')}` : '', base: 12 },
    // the live board outranks even that when it fires — it is what chat can see happening
    { name: 'hsBoard', text: hsBoardLine, base: -104.45 },
    // "what can you do" / "what's new with you" — the only grounding that exists for
    // questions about the bot itself, so it can never be the section that gets evicted
    { name: 'self', text: selfLine, base: -104 },
    // the referent of "my joke" — evicting it means asking the chatter to repeat themselves
    { name: 'ownLines', text: ownLinesLine ? `\n${ownLinesLine}\n` : '', base: -103.9 },
    // "runic glaive" / "ice water" got a confident tooltip for a card that doesn't exist. the
    // dump is sure it doesn't, so say so — grounding, not a guard after the fact.
    { name: 'cardMiss', text: cardMissLine, base: -103.8 },
    { name: 'optOut', text: optOutLine, base: -103.7 },
    // what the live source said, or the note that it found nothing: the answer, never evicted
    { name: lookup?.name ?? 'lookup', text: lookup?.text ?? '', base: -104.32 },
    { name: 'lookedUp', text: ctx.channel ? lookedUpLine(ctx.channel) : '', base: -103.96 },
    // what "that" means: evicted, the model searches for the word "that"
    { name: 'referent', text: referentLine, base: -103.95 },
  ]
    .filter((s) => s.text)
    .map((s) => ({ ...s, prio: s.base - (s.boost ?? 0) }))
    .sort((a, b) => a.prio! - b.prio!)

  // cap optional context at ~3500 chars (the required tail is always included).
  // truncatable list-sections degrade to a partial include rather than losing
  // their slot to a smaller, lower-value section that happens to fit the crumbs.
  const USER_MSG_CAP = 3500
  const tailLen = requiredTail.length - toneText.length
  let budget = USER_MSG_CAP - tailLen
  const included: string[] = []
  const trimmed: string[] = []
  const dropped: string[] = []
  // name+ACTUAL-included-length only (never content) — the source for context_summary.
  // built from what really landed in the prompt, so a truncated section records its
  // trimmed size, not its candidate size, and a dropped section records nothing at all.
  const sectionSizes: { name: string; len: number }[] = []
  for (const s of sections) {
    if (budget <= 0) { dropped.push(s.name); continue }
    if (s.text.length <= budget) {
      included.push(s.text)
      budget -= s.text.length
      sectionSizes.push({ name: s.name, len: s.text.length })
    } else if (s.trunc) {
      const fit = fitToBudget(s.text, budget)
      if (fit) { included.push(fit); budget -= fit.length; trimmed.push(s.name); sectionSizes.push({ name: s.name, len: fit.length }) }
      else dropped.push(s.name)
    } else {
      dropped.push(s.name)
    }
  }
  const text = included.join('') + requiredTail
  // hasStats waives the STAT_LEAK output guard — scope it to standingsLine only (the
  // asker's own injected standings). aggregate bot stats (statsLine) say nothing about
  // the asker, so they must not license "you have 47 lookups today"-style leaks.
  return { text, owningGame: poe2Owns ? 'poe2' : null, hasGameData, isPasta, isCreative, isContinuation: isContinuationLike, isRememberReq, hasStats: !!standingsLine, contextSections: sectionSizes }
}
