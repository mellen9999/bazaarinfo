import type { CardCache } from '@bazaarinfo/shared'
import { TwitchClient, getUserId } from './twitch'
import type { ChannelInfo } from './twitch'
import { loadStore, reloadStore, CACHE_PATH } from './store'
import { handleCommand, setRefreshHandler, setEmoteRefreshHandler, setJoinHandler, setPartHandler, setStatusHandler, BOT_ADMINS } from './commands'
import { getCacheInfo } from './store'
import { ensureValidToken, refreshToken, getAccessToken } from './auth'
import { scheduleDaily, schedulePatchRefresh } from './scheduler'
import { fetchWorldCup } from './worldcup'
import { startGoalWatch } from './worldcup-goals'
import { scrapeDump, extractI18n } from '@bazaarinfo/data'
import * as channelStore from './channels'
import * as db from './db'
import { checkAnswer, isGameActive, setSay, rebuildTriviaMaps, cleanupChannel, carriesLiveQuestion, setLiveGameResolver, cancelUndeliveredRound } from './trivia'
import { isMuted } from './directives'
import { isSuppressed } from './suppress'
import { takeRelays, relayDropped, dropRelaysFrom, pruneRelays } from './relay'
import { invalidatePromptCache, initSummarizer, initLearner, setChannelLive, setChannelOffline, setChannelInfos, maybeFetchTwitchInfo, getLiveChannels, setChannelGame, getChannelGame } from './ai'
import { enableAiForChannel, disableAiForChannel, markLiveStateKnown, setStreamInfo, getStreamInfo, setModCheck } from './ai-cache'
import { noteStreamThumb, noteStreamOffline, onShirtChange } from './shirt'
import { refreshGuildrunIfNeeded } from './guildrun'
import { refreshGrNewsIfNeeded } from './guildrun-news'
import { refreshPoe2IfNeeded } from './poe2'
import { refreshPoe2PricesIfNeeded } from './poe2-prices'
import { refreshHsCardsIfNeeded } from './hs-cards'
import { prefetchGameDossier } from './game-dossier'
import { parseBadges, badgeKey } from './badges'
import { setChannelIdResolver } from './board'
import { setHsChannelIdResolver } from './hs-board'
import { refreshTopicalDigest } from './topical'
import { refreshActivity } from './activity'
import * as chatbuf from './chatbuf'
import { refreshGlobalEmotes, refreshChannelEmotes, getEmoteSetId, getAllEmoteSetIds, removeChannelEmotes, invalidateEmoteBlockCache, type EmoteData } from './emotes'
import * as emoteEvents from './emote-events'
import { loadDescriptionCache, getDescriptions } from './emote-describe'
import { describeNewEmotes, type ChannelEmotes } from './emote-catchup'
import { preloadStyles } from './style'
import { writeAtomic } from './fs-util'
import { log } from './log'
import { reconcilePins, pinChannel, unpinChannel } from './hslogs-pins'
import { notify } from './notify'
import { sweepVocabularyChunked } from './grounding-sweep'
import { fetchPatchInfo } from './patch'
import { refreshOfficialPosts } from './official-posts'
import { diffContent, renderDiffChat, renderDiffAlert } from './content-diff'
import { readJson } from './http'
import * as raid from './raid'
import * as dungeon from './dungeon'
import * as ignore from './ignore'
import { backfillVods } from './vod-backfill'
import { renderUserNotice, routesAsAsk, renderStoredEvent } from './stream-events'
import { renderModeration, noteTimeout, isTimedOut, noteDeletedMessage, wasDeleted, noteSentLine, storedLineFor } from './moderation'
import { setControlSender, setControlChannelOps, setHealthProvider } from './control'
import { startPanel } from './panel-server'
import { noteChatterEmotes, setBotHeatsyncId } from './hs-emotes'
import { isPingOptedOut, unpingNames } from './ping-optout'

const CHANNELS_RAW = process.env.TWITCH_CHANNELS ?? process.env.TWITCH_CHANNEL
const CLIENT_ID = process.env.TWITCH_CLIENT_ID
const CLIENT_SECRET = process.env.TWITCH_CLIENT_SECRET
const BOT_USERNAME = process.env.TWITCH_USERNAME

if (!CHANNELS_RAW || !CLIENT_ID || !CLIENT_SECRET || !BOT_USERNAME) {
  log('missing env: TWITCH_CHANNELS, TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, TWITCH_USERNAME')
  process.exit(1)
}

const envChannels = CHANNELS_RAW.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)

// ensure bot's own channel is always joined (lobby for !join)
if (!envChannels.includes(BOT_USERNAME.toLowerCase())) {
  envChannels.push(BOT_USERNAME.toLowerCase())
}

// merge env channels + stored dynamic channels
const storedChannels = await channelStore.load()
const channelNames = [...new Set([...envChannels, ...storedChannels])]

// AI follows the channels the bot is actually in. Without this a streamer who ran !join
// got a bot that sat in their chat and answered nothing — and the join reply tells them to
// type "!b help", which routes through AI and so returned silence.
// persist:false — this runs every boot for every configured channel, and must never
// overwrite a mod's explicit panel/chat toggle (channel_controls) with the env default.
for (const name of channelNames) enableAiForChannel(name, false)

// validate + refresh token
const token = await ensureValidToken(CLIENT_ID, CLIENT_SECRET)

// check cache freshness, refresh if stale or missing
const STALE_HOURS = 168 // 7 days — daily cron handles normal refresh, this is the offline fallback
// max end-to-end age (twitch send → about to post) before a reply is dropped as stale.
// EVERY reply that reaches this gate is a direct `!b`/`!trivia`/etc command someone typed and
// is waiting on (handleCommand returns null for anything that isn't a command — the bot never
// volunteers into ambient chat), and replies are reply-threaded so a late answer still shows
// "replying to @user: <their question>" — context survives the delay. So "always answer, even
// late" beats a silent miss (mellen's call, reversing the old swift-or-silent 20s). This is now
// only a sanity backstop against a pathological multi-minute clog (asker long gone on fast
// chat) — real reconnect/queue delays (observed 21-139s) all post. The real latency fix is the
// shorter AI deadline (ai.ts) draining the slot queue faster so these delays rarely occur.
const REPLY_FRESHNESS_MS = 180_000

const SCRAPE_TIMEOUT = 5 * 60_000 // 5min

let refreshPromise: Promise<void> | null = null

interface RefreshOpts { prev?: CardCache | null, force?: boolean }

async function refreshData(opts: RefreshOpts = {}) {
  if (refreshPromise) { log('refresh already in progress, skipping'); return refreshPromise }
  refreshPromise = doRefreshData(opts).finally(() => { refreshPromise = null })
  return refreshPromise
}

async function doRefreshData(opts: RefreshOpts) {
  log('starting data refresh...')
  let timer: Timer
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('scrape timed out after 5min')), SCRAPE_TIMEOUT)
  })

  const prev = opts.prev
  const { cache, stats } = await Promise.race([
    scrapeDump((msg) => log(`dump: ${msg}`), {
      prev: prev ? { items: prev.items?.length ?? 0, skills: prev.skills?.length ?? 0, monsters: prev.monsters?.length ?? 0 } : undefined,
      force: opts.force,
    }),
    timeout,
  ]).finally(() => clearTimeout(timer))

  log(`scraped ${cache.items.length} items, ${cache.skills.length} skills, ${cache.monsters.length} monsters`)
  if (stats.unknownTiers.length || stats.unknownSizes.length) {
    const parts = [
      stats.unknownTiers.length ? `tiers: ${stats.unknownTiers.join(', ')}` : null,
      stats.unknownSizes.length ? `sizes: ${stats.unknownSizes.join(', ')}` : null,
    ].filter(Boolean).join('; ')
    notify('unknown-enums', 'bazaarinfo: new tier/size values in dump', `${parts} — items kept, display degrades. add to scraper VALID sets + TIER_EMOJI.`, 'high')
  }
  // the refresh fills art from bazaardb pages itself, so a card still blank here means
  // that fill failed or hasn't reached it yet: a real signal, not a to-do. notify's 6h
  // dedupe keeps it to a few nags a day, not one per 15-min poll
  if (stats.artMisses > 0) {
    const more = stats.artMisses > stats.artMissSamples.length ? ` (+${stats.artMisses - stats.artMissSamples.length} more)` : ''
    notify('art-missing', `bazaarinfo: ${stats.artMisses} card${stats.artMisses > 1 ? 's' : ''} missing overlay art`, `${stats.artMissSamples.join(', ')}${more}. auto-fill from bazaardb pages hasn't covered them (see cache/card-pages.json; backfill: bun scripts/backfill-card-pages.ts)`)
  }
  await writeAtomic(CACHE_PATH, JSON.stringify(cache, null, 2), 0o644)
  // translations ride the same cadence: new cards need their text re-keyed. a failure here
  // must never fail the card refresh — extractI18n keeps the old files on any problem
  try {
    extractI18n({ cache, log })
  } catch (e) {
    log(`i18n extract failed: ${e}`)
  }
}

// wired to the lobby channel once the twitch client exists — content-news only, never failures
let announceToLobby: (msg: string) => void = () => {}

// grounding coverage: after every dump refresh, prove the whole new vocabulary still
// resolves through the entity extractor — a gap means a patch shipped words the bot
// would answer from vibes. background + chunked (never blocks chat), ntfy on gaps,
// single-flight so overlapping refresh triggers can't stack sweeps.
let sweepRunning = false
function runGroundingSweep(): void {
  if (sweepRunning) return
  sweepRunning = true
  sweepVocabularyChunked()
    .then((r) => {
      if (r.gaps.length > 0) {
        const list = r.gaps.slice(0, 12).map((g) => `[${g.kind}] ${g.term}`).join(', ')
        notify('grounding-gap', 'grounding gaps after dump refresh', `${r.gaps.length} term(s) resolve to nothing: ${list}`, 'high')
        log(`grounding sweep: ${r.gaps.length} gaps — ${list}`)
      } else {
        log(`grounding sweep clean (${r.checked} terms)`)
      }
    })
    .catch((e) => log(`grounding sweep error: ${e}`))
    .finally(() => { sweepRunning = false })
}

// full refresh pipeline: scrape → reload → rebuild → patch info → content diff.
// every refresh trigger goes through here. returns the chat-ready diff line, null if no change.
async function refreshAll(opts: { force?: boolean } = {}): Promise<string | null> {
  let prev: CardCache | null = null
  try { prev = await Bun.file(CACHE_PATH).json() as CardCache } catch {}

  await refreshData({ prev, force: opts.force })
  await reloadStore()
  rebuildTriviaMaps()
  invalidatePromptCache()
  runGroundingSweep()
  // patch pages ship alongside dump changes — refetch now, not just at 4am (fail-soft inside)
  fetchPatchInfo()

  if (!prev) return null
  try {
    const next = await Bun.file(CACHE_PATH).json() as CardCache
    const diff = diffContent(prev, next)
    if (!diff) return null
    const alert = renderDiffAlert(diff)
    if (alert) notify('content-residue', alert.title, alert.body, 'high')
    const line = renderDiffChat(diff)
    announceToLobby(line)
    return line
  } catch (e) {
    log(`content diff failed: ${e}`)
    return null
  }
}

try {
  const cacheFile = Bun.file(CACHE_PATH)
  if (await cacheFile.exists()) {
    const cache = (await cacheFile.json()) as CardCache
    const age = Date.now() - new Date(cache.fetchedAt).getTime()
    if (age > STALE_HOURS * 3600_000) {
      log(`cache is ${Math.round(age / 3600_000)}h old, refreshing...`)
      await refreshData({ prev: cache })
    }
  } else {
    log('no cache file, scraping...')
    await refreshData()
  }
} catch (e) {
  log(`startup cache check failed: ${e}`)
  notify('startup-refresh', 'bazaarinfo: startup data refresh failed', `${e} — continuing on existing cache`, 'high')
}

try {
  await loadStore()
  rebuildTriviaMaps()
  // fetch bazaardb patch/event info on startup + arm the daily refresh (fail-soft inside)
  schedulePatchRefresh()
  // warm the world cup scoreboard so team-name detection works from the first query
  // (fail-soft: null on any failure; the on-demand TTL refresh handles the rest)
  fetchWorldCup().then((d) => { if (d) log(`worldcup: ${d.matches.length} matches in window`) })
} catch (e) {
  log(`FATAL: no cache available — ${e}`)
  process.exit(1)
}

// init db
db.initDb()
db.pruneNullFacts() // one-shot cleanup of the extractor's stored "nothing to extract" facts
raid.setDb(db.getDb())

const doRefresh = () => refreshToken(CLIENT_ID, CLIENT_SECRET)

// resolve user IDs
log('resolving user IDs...')
const botUserId = await getUserId(token, CLIENT_ID, BOT_USERNAME, doRefresh)
setBotHeatsyncId(botUserId)
const channels: ChannelInfo[] = await Promise.all(
  channelNames.map(async (name) => ({
    name,
    userId: await getUserId(token, CLIENT_ID, name, doRefresh),
  })),
)
log(`bot: ${BOT_USERNAME} (${botUserId}), channels: ${channels.map((c) => `${c.name}(${c.userId})`).join(', ')}`)

setChannelInfos(channels)

// owner-only !b refresh [force] — full pipeline; force bypasses the delta guard
setRefreshHandler(async (force?: boolean) => {
  try {
    const line = await refreshAll({ force })
    // TTL-gated + not awaited: the BG card dump is ~10MB and its own patch cycle, so it
    // must never hold up the owner's refresh reply
    refreshHsCardsIfNeeded()
    return line ?? `refreshed, no new content (${getCacheInfo().items} items)`
  } catch (e) {
    log(`manual refresh failed: ${e}`)
    return `refresh failed: ${e instanceof Error ? e.message : e}`
  }
})

// 7TV globals + every joined channel's set. re-subscribes the EventAPI in case a channel
// swapped 7TV emote sets — otherwise real-time updates keep flowing for the OLD set and
// silently die for the new one.
async function refreshAllEmotes(): Promise<{ globals: EmoteData[]; channels: ChannelEmotes[] }> {
  const globals = await refreshGlobalEmotes()
  const results = await Promise.allSettled(
    client.getChannels().map(async (ch) => {
      const sevenTv = await refreshChannelEmotes(ch.name, ch.userId)
      const setId = getEmoteSetId(ch.name)
      if (setId) emoteEvents.subscribeChannel(ch.name, setId)
      return { name: ch.name, userId: ch.userId, sevenTv }
    }),
  )
  return { globals, channels: results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])) }
}

// owner-only !b emote refresh — also re-reads the emote glossary, so a describe-script run
// reaches the live bot without a restart
setEmoteRefreshHandler(async () => {
  try {
    await loadDescriptionCache()
    invalidateEmoteBlockCache()
    const { globals, channels } = await refreshAllEmotes()
    const count = globals.length + channels.reduce((n, c) => n + c.sevenTv.length, 0)
    return `refreshed ${count} emotes across ${channels.length} channels, ${Object.keys(getDescriptions()).length} described`
  } catch (e) {
    return `emote refresh failed: ${e instanceof Error ? e.message : e}`
  }
})

// admin !b join/part <channel> from any chat — also the panel's join/part action
// (setControlChannelOps below), so a mod hitting the button and !b join do the same thing.
const joinChannelAsAdmin = async (target: string, _by: string): Promise<string> => {
  if (client.hasChannel(target)) return `already in #${target}`
  try {
    const targetId = await getUserId(getAccessToken(), CLIENT_ID, target, doRefresh)
    const info: ChannelInfo = { name: target, userId: targetId }
    await client.joinChannel(info)
    setChannelInfos(client.getChannels())
    await channelStore.add(target)
    pinChannel(target)
    void backfillVods(target, targetId, getAccessToken(), CLIENT_ID)
    refreshChannelEmotes(target, targetId).then(() => {
      const setId = getEmoteSetId(target)
      if (setId) emoteEvents.subscribeChannel(target, setId)
    }).catch((e) => log(`emote refresh failed for ${target}: ${e}`))
    return `joined #${target}`
  } catch (e) {
    return `failed to join #${target}: ${e instanceof Error ? e.message : e}`
  }
}
setJoinHandler(joinChannelAsAdmin)

// single source of truth for leaving a channel — every subsystem with per-channel state or
// timers must be torn down here, or a !part leaks them (the raid auto-resolve loop kept
// mutating a parted channel; dnd timers kept firing). both part paths call this so they can't
// drift again.
async function partChannel(target: string) {
  client.leaveChannel(target)
  cleanupChannel(target)        // trivia: active game + recent-question state
  raid.cleanupChannel(target)   // raid: in-memory map (stops the tick auto-resolving it)
  dungeon.cleanup(target)    // dungeon: per-channel run + vote-window timer
  emoteEvents.unsubscribeChannel(target)
  removeChannelEmotes(target)
  chatbuf.cleanupChannel(target)
  await channelStore.remove(target)
  unpinChannel(target)
}

const partChannelAsAdmin = async (target: string, _by: string): Promise<string> => {
  if (envChannels.includes(target)) return `can't leave hardcoded channel #${target}`
  if (!client.hasChannel(target)) return `not in #${target}`
  await partChannel(target)
  return `left #${target}`
}
setPartHandler(partChannelAsAdmin)

// admin !b status
const startedAt = Date.now()
setStatusHandler(() => {
  const uptime = Math.floor((Date.now() - startedAt) / 1000)
  const h = Math.floor(uptime / 3600)
  const m = Math.floor((uptime % 3600) / 60)
  const cache = getCacheInfo()
  const age = cache.fetchedAt ? Math.floor((Date.now() - new Date(cache.fetchedAt).getTime()) / 3600_000) : -1
  const chans = client.getChannels()
  const live = getLiveChannels()
  const mem = Math.round(process.memoryUsage.rss() / 1024 / 1024)
  return `up ${h}h${m}m | ${cache.items} items, ${cache.skills} skills, ${cache.monsters} monsters | data ${age}h old | ${chans.length} channels (${live.length} live) | ${mem}MB`
})

// control panel health readout — transport/rate-limit state lives on the twitch client,
// uptime/data-freshness on this module's own clocks. injected so control.ts stays a leaf.
setHealthProvider({
  irc: () => client.isIrcReady(),
  eventsub: () => client.eventsubEverConnected,
  privileged: (ch) => client.isPrivilegedIn(ch),
  sendBucket: (ch) => client.sendBucketStatus(ch),
  lastDrop: (ch) => client.getLastDrop(ch),
  uptimeSec: () => Math.floor((Date.now() - startedAt) / 1000),
  dataAgeSec: () => {
    const fetchedAt = getCacheInfo().fetchedAt
    return fetchedAt ? Math.floor((Date.now() - new Date(fetchedAt).getTime()) / 1000) : -1
  },
})

// load the emote glossary, then the emote lists (new emotes get described nightly, not here —
// a startup describe once ate the whole rate limit)
loadDescriptionCache().then(async () => {
  try {
    await refreshGlobalEmotes()
  } catch (e) { log(`global emote load failed: ${e}`) }
  for (const ch of channels) {
    try {
      await refreshChannelEmotes(ch.name, ch.userId)
    } catch (e) { log(`emote load failed for #${ch.name}: ${e}`) }
  }
  preloadStyles(channels.map((c) => c.name))

  // connect 7TV EventAPI for real-time emote updates
  emoteEvents.connect()
  for (const [channel, setId] of getAllEmoteSetIds()) {
    emoteEvents.subscribeChannel(channel, setId)
  }
}).catch((e) => log(`emote startup failed: ${e}`))

// warm the guildrun card cache at startup — the lazy trigger lives behind the AI gates,
// and a cold cache means the first guildrun question of a stream gets zero grounding.
refreshGuildrunIfNeeded()
refreshGrNewsIfNeeded()

// path of exile 2 (1.0 launched 2026-12-11): wiki cards + poe.ninja prices, warmed at startup
// so the first question of a stream is grounded. the card TTL (6h — launch week hotfixes and
// the wiki catching up on new content move faster than daily) gates the hourly tick; prices
// are lazy (an econ ask) and only the empty-league check runs here.
refreshPoe2IfNeeded()
void refreshPoe2PricesIfNeeded()
setInterval(() => refreshPoe2IfNeeded(), 60 * 60_000)

// load topical (HN + r/popular) digest — refresh every 4h for fresh world-knowledge in creative path
refreshTopicalDigest().catch((e) => log(`topical digest load failed: ${e}`))
setInterval(() => refreshTopicalDigest().catch((e) => log(`topical refresh failed: ${e}`)), 4 * 60 * 60_000)

// load activity data (non-blocking) + refresh every 30 min
refreshActivity().catch((e) => log(`activity load failed: ${e}`))
setInterval(() => refreshActivity().catch((e) => log(`activity refresh failed: ${e}`)), 30 * 60_000)

// init rolling chat summarizer + lesson learner
initSummarizer()
initLearner()

// restore persisted summaries + session IDs + recent chat from DB.
// Hydrating chatbuf is critical: without it, the bot's "Recent chat" prompt block is
// empty for several minutes after restart and it falsely concludes "chat is dead".
for (const ch of channelNames) {
  const sid = db.getMaxSessionId(ch)
  if (sid > 0) chatbuf.restoreSessionId(ch, sid)
  const rows = db.getLatestSummaries(ch, 1)
  if (rows.length > 0) chatbuf.restoreSummary(ch, rows[0].summary)
  // the bot's own lines come from the persisted reply ring (never chat_messages, so no
  // consumer of that table ever sees the bot as a chatter) and are interleaved by clock,
  // so "Recent chat" reads as the real conversation from the first ask after a restart.
  // stream events (raid/sub/gift/announce) ride back in too — a restart mid-stream used to
  // forget the raid that landed twenty minutes ago while every chatter still remembered it.
  const recent = [
    ...db.getRecentChannelChat(ch, 100),
    ...db.loadRecentResponsesTimed(ch, 12).map((r) => ({ username: BOT_USERNAME, message: r.response, created_at: r.created_at })),
    ...db.getChannelEvents(ch, '-3 hours').map((e) => ({ username: '*', message: renderStoredEvent(e), created_at: e.created_at, kind: 'event' as const })),
  ].sort((a, b) => a.created_at.localeCompare(b.created_at))
  if (recent.length > 0) {
    chatbuf.restoreChat(ch, recent)
    log(`hydrated #${ch}: ${recent.length} chat msgs from db`)
  }
}

const client = new TwitchClient(
  { token, clientId: CLIENT_ID, botUserId, botUsername: BOT_USERNAME, channels },
  async (channel, userId, username, text, badges, messageId, threadId, sentTs, replyParent, flags) => {
    try {
      if (userId === botUserId) return
      // a first-seen chatter's inventory has to land before the ask is built, or the model
      // meets their emote cold; everyone else is a cache hit, so only addressed lines wait
      const hsNote = noteChatterEmotes(userId, text)
      if (/^\s*(?:!b\b|@?bazaarinfo\b)/i.test(text)) await Promise.race([hsNote, new Promise((r) => setTimeout(r, 3500))])

      // rxTs = when the bot first touches this message; inboundAge = how stale it already was on
      // arrival (Twitch network + any IRC-reconnect stall + event-loop pickup) — the latency term
      // no timer downstream can see. carried to the reply log so a late answer's delay can be
      // split into inbound vs slot-wait (ai.ts) vs call (ask_queries) precisely.
      const rxTs = Date.now()
      const inboundAgeMs = sentTs ? rxTs - sentTs : 0

      // privilege/mute flags computed up here: the raw-message game paths (trivia answers,
      // dungeon votes) run BEFORE handleCommand and must honor the SAME directive-mute as
      // every other command — otherwise a muted troll escapes the mute by winning trivia.
      // subs/vips dodge viewer-planted mutes only; a mod's mute bites them too.
      const privileged = badges.some((b) => b === 'subscriber' || b === 'moderator' || b === 'broadcaster' || b === 'vip')
      const isMod = badges.some((b) => b === 'moderator' || b === 'broadcaster')
      const muted = !isMod && isMuted(channel, username, privileged)

      // shared chat: a line mirrored in from another channel's chat. the room saw it so it
      // stays in the transcript, but it never lands in this channel's records (logs, dossiers,
      // badges, trivia wins, dungeon votes) — that chatter isn't this channel's
      const shared = flags?.shared === true
      // the message id rides into the log so a mod's /delete can take the exact row back out
      if (!shared) try { db.logChat(channel, username, text, messageId) } catch {}
      // the mod flag rides into the buffer so a mod's earlier order in "Recent chat" reads
      // as an order, not a random viewer's wish. a cheer / highlight / channel-point redeem is
      // a transcript annotation the room saw too — the model reads `[500 bits]` like `[mod]`.
      const tag = shared ? 'shared chat' : flags?.bits ? `${flags.bits} bits` : flags?.highlighted ? 'highlighted' : flags?.redeem ? 'redeem' : undefined
      chatbuf.record(channel, username, text, messageId, threadId, isMod, tag)
      if (!shared) {
        if (flags?.bits) db.logUserEvent({ channel, login: username, kind: 'cheer', detail: `cheered ${flags.bits} bits`, count: flags.bits })
        noteBadges(channel, username, flags?.badges, flags?.badgeInfo)
      }

      // pre-fetch Twitch user info + followage for every chatter (fire-and-forget)
      // so data is ready BEFORE they ask questions, not after
      maybeFetchTwitchInfo(username, channel)

      // check trivia answers before command routing. isolated try so a throw here can
      // never silently kill answer detection (which would make a live round "go dead").
      // a WINNING line rides into the command ctx so an "@bot is it X?" that took the round
      // is scored once, not scored AND answered by the AI. a miss still routes as an ask.
      let triviaGuess = false
      if (isGameActive(channel) && !muted && !shared) {
        try {
          triviaGuess = checkAnswer(channel, username, text, (ch, msg) => botSay(ch, msg, messageId))
        } catch (e) {
          log(`trivia checkAnswer error #${channel} [${username}]: ${e}`)
        }
      }

      // dungeon: tally votes from chat. self-gates to offline channels + an active run, and
      // never replies per-vote — only a resolved window posts a line. isolated so a throw
      // here can't kill message handling. muted users can't vote (same mute invariant).
      if (!muted && !shared && !isSuppressed(channel, 'depths')) {
        try {
          dungeon.castInput(channel, username, text)
        } catch (e) {
          log(`dungeon castInput error #${channel} [${username}]: ${e}`)
        }
      }

      // a message somebody left for this chatter goes out once, before any ask of theirs is
      // answered so the reply knows about it. a live round, a mute or a pause leaves it waiting.
      if (!shared && !muted && !isGameActive(channel) && !isSuppressed(channel, 'all')) {
        try {
          const line = takeRelays(channel, username)
          if (line) botSay(channel, line)
        } catch (e) {
          log(`relay error #${channel} [${username}]: ${e}`)
        }
      }

      // handle !join / !part only in bot's own channel to avoid collisions with other bots
      if (channel === BOT_USERNAME.toLowerCase()) {
        const trimmed = text.trim().toLowerCase()
        if (trimmed === '!join') {
          const target = username.toLowerCase()
          if (client.hasChannel(target)) {
            client.say(channel, `@${username} i'm already in your channel`, messageId)
            return
          }
          try {
            const targetId = await getUserId(getAccessToken(), CLIENT_ID, target, doRefresh)
            const info: ChannelInfo = { name: target, userId: targetId }
            await client.joinChannel(info)
            setChannelInfos(client.getChannels())
            await channelStore.add(target)
            pinChannel(target)
            enableAiForChannel(target)
            void backfillVods(target, targetId, getAccessToken(), CLIENT_ID)
            refreshChannelEmotes(target, targetId).then(() => {
              const setId = getEmoteSetId(target)
              if (setId) emoteEvents.subscribeChannel(target, setId)
            }).catch((e) => log(`emote refresh failed for ${target}: ${e}`))
            client.say(channel, `@${username} joined #${target}! type !b help in your chat`, messageId)
          } catch (e) {
            log(`join error for ${target}: ${e}`)
            client.say(channel, `@${username} couldn't join your channel, try again later`, messageId)
          }
          return
        }
        if (trimmed === '!part') {
          const target = username.toLowerCase()
          if (envChannels.includes(target)) {
            client.say(channel, `@${username} can't leave a hardcoded channel`, messageId)
            return
          }
          if (!client.hasChannel(target)) {
            client.say(channel, `@${username} i'm not in your channel`, messageId)
            return
          }
          await partChannel(target)
          disableAiForChannel(target)
          client.say(channel, `@${username} left #${target}`, messageId)
          return
        }
      }

      // a direct command that ends in silence (or never ends) used to leave no trace at all —
      // "!b trivia about linux" went unanswered twice with nothing in the log to say why
      const isCmd = /^\s*!(?:b|trivia)\b/i.test(text)
      const stuck = isCmd ? setTimeout(() => log(`[#${channel}] [${username}] still pending after 60s: ${text.slice(0, 80)}`), 60_000) : undefined
      let response: string | null
      try {
        response = await handleCommand(text, { user: username, channel, privileged, isMod, messageId, threadId, replyParent, triviaGuess, firstMsg: flags?.firstMsg, returningChatter: flags?.returningChatter })
      } finally {
        clearTimeout(stuck)
      }
      if (isCmd && !response) log(`[#${channel}] [${username}] ${text.slice(0, 80)} -> (silent, ${Date.now() - rxTs}ms)`)
      if (response) {
        // freshness gate — now a generous 180s backstop (see REPLY_FRESHNESS_MS): every reply
        // here is a direct command someone's waiting on and replies are reply-threaded, so we
        // answer even when late. only a pathological multi-minute clog drops. fail-open on
        // no/zero sentTs or host-clock-behind-twitch (negative age never drops).
        const age = sentTs ? Date.now() - sentTs : 0
        // exception: a reply announcing the live trivia round is never dropped — the
        // round's hint/answer timers are already armed on the ungated globalSay path,
        // so dropping the question would strand a headless game in chat.
        if (age > REPLY_FRESHNESS_MS && !carriesLiveQuestion(channel, response)) {
          log(`[#${channel}] [${username}] DROPPED stale reply (${Math.round(age / 1000)}s old, inbound=${Math.round(inboundAgeMs / 1000)}s): ${response.slice(0, 60)}`)
          return
        }
        // the asker got timed out, or a mod deleted the question, while we were thinking:
        // answering now re-surfaces a line the room can no longer see. a live-round announce
        // still goes out (its timers are armed; see above).
        if ((isTimedOut(channel, username) || wasDeleted(messageId)) && !carriesLiveQuestion(channel, response)) {
          log(`[#${channel}] [${username}] DROPPED reply to a ${isTimedOut(channel, username) ? 'timed-out asker' : 'deleted ask'}: ${response.slice(0, 60)}`)
          try { db.logAskMiss({ user: username, channel }, text, 'asker_removed') } catch {}
          return
        }
        // outbound pacing is handled solely by the twitch client's send buckets + FIFO
        // pacer (see twitch.ts say/kickPacer). no second throttle here — the first reply
        // goes out immediately and the rest are spaced ~400ms so chat never gets a burst.
        // "lat:" breakdown on any slow reply so the delay is attributable: inbound (network/
        // reconnect/pickup) vs the rest (slot-wait + call, split further by ai.ts's lat line).
        if (age > 6000) log(`lat: reply #${channel} totalAge=${age}ms inbound=${inboundAgeMs}ms rest=${age - inboundAgeMs}ms`)
        log(`[#${channel}] [${username}] ${text} -> ${response.slice(0, 80)}...`)
        // always reply-thread UNLESS the response is a command relay (proxy for Streamlabs /
        // a native /me etc.) — a reply-threaded command won't fire, so send it bare with an
        // @mention for context. covers every trigger prefix the bot may now post.
        // a live-round announce also goes bare: it's a broadcast (its hints/answer are bare
        // too), and threading adds a parent-tied server-side rejection surface — game 603's
        // question was the round's only threaded send and the only one Twitch ate.
        const responseIsCommand = /^[!\\/.]/.test(response)
        const replyId = (responseIsCommand || carriesLiveQuestion(channel, response)) ? undefined : messageId
        // proxy !commands without thread need @mention for context
        const finalResponse = (responseIsCommand && messageId)
          ? `${response} @${username}`
          : response
        // the wire text (post strip/truncate) is what a CLEARMSG quotes back; remember which
        // stored line it was so a mod deleting our reply can be traced to the exact ask row.
        client.say(channel, finalResponse, replyId).then((sent) => noteSentLine(channel, sent, response)).catch(() => {})
        // thread the bot's own line under the root it replied to, so a later reply-to-bot
        // hop (getThread) can see this turn too — not just the viewer's opening message.
        chatbuf.record(channel, BOT_USERNAME, response, undefined, replyId ? (threadId ?? messageId) : undefined)
      }
    } catch (e) {
      log(`handler error: ${e}`)
    }
  },
)

// a chatter who asked not to be pinged: bare name, and no reply thread (twitch pings the parent)
client.setOutgoingFilter((ch, text, replyTo) => {
  const parent = replyTo ? chatbuf.authorOf(ch, replyTo) : undefined
  return { text: unpingNames(text), replyTo: parent && isPingOptedOut(parent) ? undefined : replyTo }
})
client.setAuthRefresh(doRefresh)
client.setIrcOnly(['nl_kripp'])
setModCheck((ch) => client.isModIn(ch))

// mods-only web control panel — chat plain-talk and the panel both land on control.ts,
// so a pause from the web and a pause from chat are the same pause.
setControlSender((ch, text) => client.say(ch, text))
// a trivia question twitch held (automod) never reached chat — cancel that round
client.onSendDropped((d) => { cancelUndeliveredRound(d.channel, d.text) })
client.onSendDropped((d) => { relayDropped(d.channel, d.text) })
setControlChannelOps(joinChannelAsAdmin, partChannelAsAdmin)
const panelServer = startPanel()
// stream events (raid/sub/resub/gift/announce) — context only. renders into the chat
// transcript (chatbuf) and the per-user event log; zero unprompted speech except the one
// route below (a resub/sub note that itself opens with "!b"/"@bot").
// what the chatter's badges say (sub months, gifts, bits, roles) — one row per user per
// channel, rewritten only when it changes. the in-memory key is the dedupe: kripp's chat
// is thousands of lines a day and the snapshot moves once a month.
const lastBadgeKey = new Map<string, string>()
function noteBadges(channel: string, username: string, badges?: string, badgeInfo?: string) {
  // undefined = the message carried no tags (eventsub path); '' = tags present, no badges,
  // which must clear whatever we stored (an unsub / de-mod would otherwise stick forever)
  if (badges === undefined && badgeInfo === undefined) return
  try {
    const snap = parseBadges(badges, badgeInfo)
    const key = badgeKey(snap)
    const k = `${username.toLowerCase()}@${channel.toLowerCase()}`
    const seen = lastBadgeKey.get(k)
    if (seen !== undefined) lastBadgeKey.delete(k) // re-insert = lru: regulars stay, drive-bys age out
    lastBadgeKey.set(k, key)
    if (seen === key) return
    if (lastBadgeKey.size > 5000) {
      const first = lastBadgeKey.keys().next().value
      if (first) lastBadgeKey.delete(first)
    }
    db.upsertUserBadges(username, channel, JSON.stringify(snap))
  } catch (e) {
    log(`badge note error: ${e}`)
  }
}

client.setUserNoticeHandler((n) => {
  try {
    if (!n.login) return // no login tag — nothing to attribute this to, skip entirely
    const rendered = renderUserNotice(n)
    if (!rendered) return
    const { text, collapseKey, event } = rendered
    chatbuf.recordEvent(n.channel, text, collapseKey)
    if (event) db.logUserEvent(event)
    log(`event #${n.channel}: ${text}`)
    if (!routesAsAsk(n, BOT_USERNAME)) return
    const isMod = n.badges.includes('moderator') || n.badges.includes('broadcaster')
    handleCommand(n.text!, { user: n.login, channel: n.channel, privileged: true, isMod })
      .then((response) => {
        if (!response) return
        if (isTimedOut(n.channel, n.login)) {
          log(`[#${n.channel}] [${n.login}] DROPPED usernotice reply to a timed-out asker`)
          try { db.logAskMiss({ user: n.login, channel: n.channel }, n.text!, 'asker_removed') } catch {}
          return
        }
        // same shape as the privmsg path: a relayed !command keeps its prefix, the
        // @mention goes after it; anything else is addressed up front
        client.say(n.channel, /^[!\\/.]/.test(response) ? `${response} @${n.login}` : `@${n.login} ${response}`)
          .then((sent) => noteSentLine(n.channel, sent, response)).catch(() => {})
        chatbuf.record(n.channel, BOT_USERNAME, response)
      })
      .catch((e) => log(`usernotice ask error: ${e}`))
  } catch (e) {
    log(`usernotice handler error: ${e}`)
  }
})
// moderation (CLEARCHAT / CLEARMSG) — what a mod removes is gone from the bot too: the ring,
// the chat log (hard delete; fts/recall/pasta/voice follow by construction), and any reply
// still in flight to the removed asker. the room sees a one-line event; the deleted text is
// never repeated anywhere. a mod acting on the BOT's line is the one ground-truth quality
// signal we get — it is logged, marked on the ask row, and pushed to the phone.
const botLogin = BOT_USERNAME.toLowerCase()
client.setModerationHandler((m) => {
  try {
    if (m.type === 'clearmsg') {
      if (m.login === botLogin) {
        const stored = storedLineFor(m.channel, m.text) ?? m.text
        chatbuf.removeBotLine(m.channel, stored)
        const marked = db.markResponseDeleted(m.channel, stored)
        db.deleteRecentResponse(m.channel, stored)
        log(`mod #${m.channel}: DELETED OUR LINE${marked ? ' (ask row marked)' : ''}: ${JSON.stringify(stored.slice(0, 120))}`)
        void notify(`bot-line-deleted:${m.channel}`, `mod deleted a bot line in #${m.channel}`, stored.slice(0, 300))
        return
      }
      chatbuf.removeMessage(m.channel, m.targetMsgId)
      const gone = db.deleteChatMessage(m.channel, m.targetMsgId, { login: m.login, text: m.text })
      noteDeletedMessage(m.targetMsgId)
      dropRelaysFrom(m.channel, { messageId: m.targetMsgId })
      const rendered = renderModeration(m, botLogin)
      if (rendered) chatbuf.recordEvent(m.channel, rendered.text, rendered.collapseKey)
      log(`mod #${m.channel}: deleted ${m.login}'s line (${gone} row${gone === 1 ? '' : 's'})`)
      return
    }
    // clearchat
    if (!m.login) {
      chatbuf.clearRing(m.channel)
      const rendered = renderModeration(m, botLogin)
      if (rendered) chatbuf.recordEvent(m.channel, rendered.text)
      log(`mod #${m.channel}: chat cleared`)
      return
    }
    if (m.login === botLogin) {
      log(`mod #${m.channel}: THE BOT WAS ${m.durationSec ? `TIMED OUT (${m.durationSec}s)` : 'BANNED'}`)
      void notify(`bot-timeout:${m.channel}`, `bot ${m.durationSec ? 'timed out' : 'banned'} in #${m.channel}`, m.durationSec ? `${m.durationSec}s` : 'permanent', 'high')
      return
    }
    chatbuf.removeUser(m.channel, m.login)
    // a timeout takes the visible window (what twitch itself wipes); a ban takes the user's
    // whole log here — a banned chatter's lines must never come back as a pasta or a quote.
    const gone = db.deleteUserChat(m.channel, m.login, m.durationSec ? Date.now() - 60 * 60_000 : null)
    dropRelaysFrom(m.channel, { sender: m.login })
    noteTimeout(m.channel, m.login, m.durationSec)
    const rendered = renderModeration(m, botLogin)
    if (rendered) chatbuf.recordEvent(m.channel, rendered.text)
    log(`mod #${m.channel}: ${m.login} ${m.durationSec ? `timed out ${m.durationSec}s` : 'banned'} (${gone} rows purged)`)
  } catch (e) {
    log(`moderation handler error: ${e}`)
  }
})
// a channel helix says is live and busy, yet silent on irc, is a dropped JOIN — rejoin first,
// page the owner only if that didn't help (twitch.ts owns the clock and the rejoin).
client.setLiveViewersResolver((ch) => getStreamInfo(ch)?.viewers)
client.setStarvedHandler((ch, viewers) => {
  void notify(`irc-starved:${ch}`, `irc starved #${ch}`, `live with ${viewers} viewers, still no chat 5 min after rejoining`, 'high')
})
const channelIdFor = (ch: string) => client.getChannels().find((c) => c.name.toLowerCase() === ch)?.userId ?? null
setChannelIdResolver(channelIdFor)
// trivia follows what's on screen — a Bazaar question to a room watching Battlegrounds is
// how "how much health does Surly Mechanic have" got answers between 3 and 11
setLiveGameResolver((ch) => getChannelGame(ch) ?? null)
setHsChannelIdResolver(channelIdFor)
// every game-loop line (trivia question/hint/answer, dungeon, raid game, world cup) goes
// out through here so the bot can see its own broadcast as `you:` in Recent chat — a
// viewer replying to a trivia reveal used to hit a bot with no memory of posting it.
// deliberately NOT logged to channel_recent_responses: that 20-row variety memory is for
// AI prose, and four game lines a round would flush it.
function botSay(ch: string, msg: string, replyTo?: string) {
  client.say(ch, msg, replyTo)
  chatbuf.record(ch, BOT_USERNAME!, msg)
}
setSay(botSay)
announceToLobby = (msg) => {
  try { client.say(BOT_USERNAME.toLowerCase(), msg) } catch (e) { log(`lobby announce failed: ${e}`) }
}
raid.initEngine(botSay)
raid.setIsLive((ch) => getLiveChannels().includes(ch.toLowerCase()))
raid.restoreFromDb()
dungeon.initDungeonDb()
dungeon.initDungeon(botSay)
dungeon.setIsLive((ch) => getLiveChannels().includes(ch.toLowerCase()))
dungeon.restoreFromDb()

// poll /helix/streams to track live state + game per channel.
// (replaces stream.online/offline/channel.update EventSub — those exceed per-ws cost cap.)
const liveState = new Map<string, string>() // channel -> game_name (empty string if no game set)
const offlineMisses = new Map<string, number>() // channel -> consecutive polls it was absent
// Helix /streams transiently omits a live stream now and then (eventual consistency / blips).
// require 2 consecutive misses (~2 min) before declaring offline, so a single dropped poll
// can't flap a channel offline->online and re-fire the "stream live" announcement.
const OFFLINE_MISS_THRESHOLD = 2
async function pollStreams(initial = false) {
  const chs = client.getChannels()
  if (chs.length === 0) return
  try {
    const ids = chs.map((c) => `user_id=${c.userId}`).join('&')
    const res = await fetch(`https://api.twitch.tv/helix/streams?${ids}`, {
      headers: { Authorization: `Bearer ${getAccessToken()}`, 'Client-Id': CLIENT_ID! },
      signal: AbortSignal.timeout(10_000),
    })
    const parsed = await readJson<{ data: { user_login: string; game_name: string; started_at: string; title?: string; viewer_count?: number; thumbnail_url?: string }[] }>(res)
    if (!parsed.ok || !parsed.data) return
    const data = parsed.data
    const now = Date.now()
    const seen = new Set<string>()
    for (const s of data.data) {
      const ch = s.user_login.toLowerCase()
      seen.add(ch)
      // log this session's authoritative Helix start for the next-stream predictor.
      // idempotent per (channel, started_at) — a whole live session collapses to one row.
      const startedMs = Date.parse(s.started_at)
      if (Number.isFinite(startedMs)) db.recordStreamSession(ch, startedMs, now)
      // title/viewers ride along in the same payload as the game name — keep them, so the
      // bot knows what every other viewer can see on the channel page
      setStreamInfo(ch, { title: s.title, viewers: s.viewer_count, startedAt: Number.isFinite(startedMs) ? startedMs : undefined })
      // the shirt bet: the same payload carries a live frame of the stream. shirt.ts decides
      // for itself whether this broadcast still needs a look, and almost always does nothing.
      if (Number.isFinite(startedMs) && s.thumbnail_url) noteStreamThumb(ch, startedMs, s.thumbnail_url)
      offlineMisses.delete(ch) // present again -> reset any pending offline countdown
      const prev = liveState.get(ch)
      if (prev === undefined) {
        log(`stream online: #${ch}${s.game_name ? ` [${s.game_name}]` : ''}${initial ? ' (already live at boot)' : ''}`)
        setChannelLive(ch, s.game_name)
        prefetchGameDossier(s.game_name)
        // a channel already live when the bot (re)starts hasn't transitioned — seed state
        // silently. only a real offline->online flip mid-run fires the dnd announcement.
        if (!initial) dungeon.onStreamOnline(ch)
        // the flip lands in the transcript so "when did stream start" has a line to point at,
        // not just the current-state clock. boot is silent — nothing happened, we arrived.
        if (!initial) chatbuf.recordEvent(ch, `* stream went live${s.game_name ? `: ${s.game_name}` : ''}${s.title ? ` "${s.title.slice(0, 80)}"` : ''}`)
      } else if (prev !== s.game_name) {
        log(`channel update: #${ch} → ${s.game_name || '(no game)'}`)
        setChannelGame(ch, s.game_name)
        prefetchGameDossier(s.game_name)
        chatbuf.recordEvent(ch, `* game changed: ${prev || '(no game)'} -> ${s.game_name || '(no game)'}`)
      }
      liveState.set(ch, s.game_name)
    }
    for (const ch of [...liveState.keys()]) {
      if (seen.has(ch)) continue
      const misses = (offlineMisses.get(ch) ?? 0) + 1
      if (misses < OFFLINE_MISS_THRESHOLD) {
        offlineMisses.set(ch, misses) // tentative miss — wait for confirmation before offlining
        continue
      }
      log(`stream offline: #${ch}`)
      setChannelOffline(ch)
      dungeon.onStreamOffline(ch)
      noteStreamOffline(ch)
      ignore.onStreamEnded(ch)
      chatbuf.recordEvent(ch, '* stream ended')
      liveState.delete(ch)
      offlineMisses.delete(ch)
    }
    // a poll completed, so "not in liveChannels" now genuinely means offline
    markLiveStateKnown()
    // streams that ended while the bot was down still lift their untimed ignores
    if (initial) ignore.sweepEndedStreams((ch) => getStreamInfo(ch)?.startedAt)
    if (initial) log(`live channels: ${data.data.map((s) => `${s.user_login}[${s.game_name}]`).join(', ') || 'none'}`)
  } catch (e) { log(`stream poll failed: ${e}`) }
}
// a confirmed mid-stream shirt change lands in the transcript like a game change does —
// transcript only, the bot never posts it unprompted.
onShirtChange((ch, text) => chatbuf.recordEvent(ch, text))
await pollStreams(true)
setInterval(() => pollStreams(), 60_000)

// one-shot VOD backfill per channel — seeds the predictor with weeks of real starts
// instead of waiting for the poller to observe them. after the initial poll on purpose:
// a currently-live session's exact start is then already logged, so its in-progress VOD
// dedupes against it. sequential + fire-and-forget; failures only cost rows.
;(async () => {
  for (const c of client.getChannels()) await backfillVods(c.name, c.userId, getAccessToken(), CLIENT_ID)
})()

// world cup announcements — kripp's chat only, and only while he's offline. a live
// stream never gets soccer spam; other channels never get it at all.
const WORLDCUP_CHANNEL = 'nl_kripp'
startGoalWatch(
  botSay,
  () => client.getChannels()
    .map((c) => c.name.toLowerCase())
    .filter((ch) => ch === WORLDCUP_CHANNEL && !liveState.has(ch)),
)

// proactive token refresh every 30min
setInterval(async () => {
  try {
    const newToken = await ensureValidToken(CLIENT_ID, CLIENT_SECRET)
    client.updateToken(newToken)
  } catch (e) {
    log(`periodic token refresh error: ${e}`)
  }
}, 30 * 60 * 1000)

// poll dump.json for changes every 15min via ETag
const DUMP_POLL_URL = 'https://bazaardb.gg/dump.json'
const DUMP_POLL_INTERVAL = 15 * 60_000
let lastDumpEtag = ''

// seed etag from current dump
try {
  const head = await fetch(DUMP_POLL_URL, {
    method: 'HEAD',
    headers: { 'User-Agent': 'BazaarInfo/1.0' },
    signal: AbortSignal.timeout(10_000),
  })
  lastDumpEtag = head.headers.get('etag') ?? ''
  if (lastDumpEtag) log(`dump poll: seeded etag ${lastDumpEtag}`)
} catch (e) {
  log(`dump poll: failed to seed etag: ${e}`)
}

let dumpPollFailures = 0
setInterval(async () => {
  let changed = false
  try {
    const headers: Record<string, string> = { 'User-Agent': 'BazaarInfo/1.0' }
    if (lastDumpEtag) headers['If-None-Match'] = lastDumpEtag
    const res = await fetch(DUMP_POLL_URL, {
      method: 'HEAD',
      headers,
      signal: AbortSignal.timeout(10_000),
    })
    if (res.status === 304) { dumpPollFailures = 0; return } // not modified
    const newEtag = res.headers.get('etag') ?? ''
    if (newEtag && newEtag === lastDumpEtag) { dumpPollFailures = 0; return } // same etag
    if (!newEtag && !lastDumpEtag) { dumpPollFailures = 0; return } // no etag support, skip
    lastDumpEtag = newEtag
    changed = true
    log(`dump poll: data changed (etag ${newEtag}), refreshing...`)
    const line = await refreshAll()
    log(`dump poll: refresh complete${line ? ` — ${line}` : ''}`)
    dumpPollFailures = 0
  } catch (e) {
    if (changed) {
      // a detected change we failed to absorb — page immediately, this is the patch-day path
      log(`dump poll: refresh failed: ${e}`)
      notify('dump-refresh', 'bazaarinfo: data refresh failed', `dump changed but refresh failed: ${e} — serving old data`, 'high')
    } else {
      // transient HEAD failures are normal; page only when they persist ~1h
      dumpPollFailures++
      log(`dump poll: check failed (${dumpPollFailures} consecutive): ${e}`)
      if (dumpPollFailures >= 4) notify('dump-poll', 'bazaarinfo: dump poll failing', `etag checks failing for ${dumpPollFailures * 15}min: ${e}`, 'high')
    }
  }
}, DUMP_POLL_INTERVAL)

// dev announcements (events, season drops) — every 3h so a new event is live in chat the
// same afternoon. fail-soft inside.
const OFFICIAL_POSTS_INTERVAL = 3 * 60 * 60_000
refreshOfficialPosts().catch((e) => log(`official posts load failed: ${e}`))
setInterval(() => refreshOfficialPosts().catch((e) => log(`official posts refresh failed: ${e}`)), OFFICIAL_POSTS_INTERVAL)

// daily data refresh at 4am PT
scheduleDaily(4, async () => {
  try {
    await refreshAll()
  } catch (e) {
    log(`daily data refresh failed, keeping stale data: ${e}`)
    notify('daily-refresh', 'bazaarinfo: daily data refresh failed', `${e} — serving yesterday's data`, 'high')
  }
  try {
    await refreshActivity()
  } catch (e) { log(`daily activity refresh failed: ${e}`) }
  try {
    const keep = db.RETENTION_DAYS
    await db.pruneOldChats(keep.chat)
    db.pruneOldSummaries(keep.summaries)
    db.pruneZeroHitLessons()
    db.pruneOldAskQueries(keep.askQueries)
    db.pruneOldTriviaGames(keep.triviaGames)
    db.pruneOldAiSpend(keep.aiSpend)
    db.pruneOldAiSpendSource(keep.aiSpendSource)
    db.pruneOldUserAiBudget(keep.userAiBudget)
    db.pruneOldTriviaBank(keep.triviaBank)
    db.pruneStaleUserFacts(keep.userFacts)
    db.pruneStaleUserMemos(keep.userMemos)
    db.pruneOldUserEvents(keep.userEvents)
    pruneRelays(keep.relays)
  } catch (e) { log(`daily prune failed: ${e}`) }
  try {
    const { globals, channels } = await refreshAllEmotes()
    // new emotes chat started typing get their glossary entries (bounded, see emote-catchup.ts)
    await describeNewEmotes(channels, globals)
    invalidateEmoteBlockCache()
  } catch (e) { log(`daily emote refresh failed: ${e}`) }
  log('daily refresh complete')
})

// periodic emote reconciliation every 2 hours (fallback for missed events)
setInterval(async () => {
  try {
    await refreshAllEmotes()
    log('periodic emote reconciliation complete')
  } catch (e) { log(`periodic emote reconciliation failed: ${e}`) }
}, 2 * 60 * 60_000)

// graceful shutdown
let shuttingDown = false
function shutdown(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  log('shutting down...')
  setTimeout(() => { log('hard kill — cleanup hung'); process.exit(1) }, 5_000)
  try { emoteEvents.close() } catch {}
  try { panelServer?.stop() } catch {}
  try { db.closeDb() } catch {}
  try { client.close() } catch {}
  process.exit(code)
}
process.on('SIGTERM', () => shutdown(0))
process.on('SIGINT', () => shutdown(0))
// a crash must exit non-zero so systemd Restart=on-failure actually restarts the bot —
// exit 0 here would report clean success and leave it offline until the health probe pages.
process.on('uncaughtException', (e) => { log('uncaught exception:', e); shutdown(1) })
process.on('unhandledRejection', (e) => log('unhandled rejection:', e))

// self-health: only exit if eventsub previously connected AND has gone silent for 5min
// (prevents kill-loop while reconnect/backoff is doing its job during prolonged outages)
setInterval(() => {
  if (!client.eventsubEverConnected) return
  if (Date.now() - client.lastActivity > 5 * 60_000) {
    log('health check failed — eventsub silent for 5min after prior connect, exiting')
    db.closeDb()
    client.close()
    process.exit(1)
  }
}, 30_000)

client.connect()
void reconcilePins(client.getChannels().map((ch) => ch.name))
log(`bazaarinfo starting — ${channels.length} channel(s) (${envChannels.length} env, ${storedChannels.length} dynamic)`)
