import { log } from './log'
import { stripOutgoingCommands } from './text-safety'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const EVENTSUB_URL = 'wss://eventsub.wss.twitch.tv/ws'
const IRC_URL = 'wss://irc-ws.chat.twitch.tv'
const HELIX_URL = 'https://api.twitch.tv/helix'
const FETCH_TIMEOUT = 10_000
const MAX_QUEUE = 50
const BACKOFF_BASE = 3_000
// IRC (the working primary transport) reconnects fast — a routine Twitch-side connection
// cycle (~5/day, close code 1000) shouldn't cost 3s of deafness where inbound messages
// arrive late and their replies get dropped. still doubles on repeated failure, so a genuine
// outage ratchets up to BACKOFF_MAX just as fast; only the transient-blip case gets quicker.
// EventSub keeps BACKOFF_BASE — it's WAF-blocked and must not hammer.
const IRC_BACKOFF_BASE = 750
const BACKOFF_MAX = 60_000 // 1min cap
const BACKOFF_WAF_BLOCKED = 30 * 60_000 // 30min when CloudFront WAF blocks us
// after this many consecutive WAF blocks the edge is clearly rejecting our egress IP
// permanently (datacenter/VPN range CloudFront blocks by policy). retrying every 30min
// forever just churns + spams logs — drop to a quiet 6h self-healing retry instead.
const WAF_PERSISTENT_THRESHOLD = 4
const BACKOFF_WAF_PERSISTENT = 6 * 60 * 60_000 // 6h once the WAF block is clearly permanent
const MAX_CONSECUTIVE_FAILURES = 10
const STATE_FILE = 'cache/eventsub-state.json'
// if N+ failures in last 30min recorded across processes, sleep before first connect
const STARTUP_BACKOFF_THRESHOLD = 5
const STARTUP_BACKOFF_WINDOW = 30 * 60_000

interface EventSubState {
  consecutiveFailures: number
  lastFailureAt: number
  firstFailureAt: number
  lastWafBlockAt: number
}

function loadEventsubState(): EventSubState {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf-8')) as EventSubState
  } catch {
    return { consecutiveFailures: 0, lastFailureAt: 0, firstFailureAt: 0, lastWafBlockAt: 0 }
  }
}

function saveEventsubState(s: EventSubState) {
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true })
    writeFileSync(STATE_FILE, JSON.stringify(s))
  } catch {}
}

interface EventSubMessage {
  metadata: {
    message_type: string
    subscription_type?: string
    message_timestamp?: string
  }
  payload: {
    session?: {
      id: string
      keepalive_timeout_seconds?: number
      reconnect_url?: string
    }
    event?: {
      broadcaster_user_id: string
      broadcaster_user_login: string
      // shared chat: set only when the line was typed in another channel of the session
      source_broadcaster_user_id?: string | null
      chatter_user_id: string
      chatter_user_login: string
      message_id: string
      message: { text: string }
      badges?: { set_id: string; id: string }[]
      reply?: { parent_user_login: string; parent_message_body?: string; thread_message_id?: string }
    }
  }
}

interface HelixSendResponse {
  data: { is_sent: boolean; drop_reason?: { message: string } }[]
}

interface HelixUsersResponse {
  data: { id: string }[]
}

export interface ChannelInfo {
  name: string
  userId: string
}

export interface TwitchConfig {
  token: string
  clientId: string
  botUserId: string
  botUsername: string
  channels: ChannelInfo[]
}

export interface ReplyParent {
  login: string
  body?: string
}

// flags carried alongside a privmsg dispatch — twitch's own signals for a chatter's first
// line ever in a channel / their first line after a break. rendering (a greeting etc) is
// entirely the caller's call; this client just threads the tag through.
export interface MessageFlags {
  firstMsg?: boolean
  returningChatter?: boolean
  // raw `badges` / `badge-info` tag values — what the chatter's badges say (sub months,
  // gifts, bits, roles); parsed by badges.ts, never interpreted here
  badges?: string
  badgeInfo?: string
  // cheer amount on this message (bits= tag), twitch's own highlighted-message flag, and
  // whether this line paid for a channel-points reward — all just threaded through, never
  // interpreted here
  bits?: number
  highlighted?: true
  redeem?: true
  // shared chat: this line was typed in ANOTHER channel of the session and twitch mirrored
  // it into this room. the room saw it, but the chatter isn't this channel's — callers keep
  // it as context and keep it out of per-channel records (logs, trivia, dungeon)
  shared?: true
}

export type MessageHandler = (channel: string, userId: string, username: string, text: string, badges: string[], messageId: string, threadId?: string, sentTs?: number, replyParent?: ReplyParent, flags?: MessageFlags) => void

export type AuthRefreshFn = () => Promise<string>

function fetchWithTimeout(url: string, opts: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...opts, signal: AbortSignal.timeout(FETCH_TIMEOUT) })
}

interface IrcPrivmsg {
  type: 'privmsg'
  channel: string
  login: string
  text: string
  userId: string
  messageId: string
  badges: string[]
  sentTs: number
  replyParentUserLogin?: string
  replyParentBody?: string
  threadId?: string
  firstMsg?: boolean
  badgeTags?: string
  badgeInfoTags?: string
  returningChatter?: boolean
  bits?: number
  highlighted?: true
  redeem?: true
  // shared chat: the channel id the line was typed in, set only when it isn't this room
  sharedFrom?: string
}

// USERNOTICE: twitch's channel-event line — sub/resub/raid/gift/announce. carries no
// chat text of its own except an optional user-typed message (resub note, announcement
// body) in the trailing param. rendering lives in stream-events.ts — this client just parses.
export interface IrcUserNotice {
  type: 'usernotice'
  channel: string
  msgId: string
  login: string
  displayName: string
  userId: string
  messageId: string
  badges: string[]
  sentTs: number
  systemMsg: string
  params: Record<string, string>
  text?: string
}

// CLEARCHAT: a timeout, a ban, or (no login) a whole-chat clear. no message text ever —
// this is twitch enforcing, not a chat line.
export interface IrcClearChat {
  type: 'clearchat'
  channel: string
  login?: string
  userId?: string
  durationSec?: number
  sentTs: number
}

// CLEARMSG: a single message removed by id. carries the deleted text verbatim in `text` —
// callers must never surface it (that would just re-publish what a mod took down).
export interface IrcClearMsg {
  type: 'clearmsg'
  channel: string
  login: string
  targetMsgId: string
  text: string
  sentTs: number
}

type IrcMessage =
  | { type: 'ping'; payload: string }
  | { type: 'welcome' }
  | { type: 'join'; channel: string }
  | { type: 'auth_failure' }
  | { type: 'notice'; raw?: string }
  | { type: 'userstate'; channel: string; privileged: boolean; mod: boolean }
  | { type: 'reconnect' }
  | IrcPrivmsg
  | IrcUserNotice
  | IrcClearChat
  | IrcClearMsg
  | { type: 'other' }

function parseIrcTags(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of raw.split(';')) {
    const eq = pair.indexOf('=')
    if (eq < 0) continue
    const k = pair.slice(0, eq)
    const v = pair.slice(eq + 1).replace(/\\s/g, ' ').replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\:/g, ';').replace(/\\\\/g, '\\')
    out[k] = v
  }
  return out
}

export function parseIrcLine(line: string): IrcMessage {
  if (line.startsWith('PING')) return { type: 'ping', payload: line.slice(5) }
  if (/ 001 /.test(line)) return { type: 'welcome' }
  const joinMatch = line.match(/ JOIN #(\S+)/)
  if (joinMatch) return { type: 'join', channel: joinMatch[1] }
  // untagged — twitch asking us to reconnect (maintenance). closing our socket lets the
  // existing onclose reconnect path handle it, same as any other drop.
  if (/^:tmi\.twitch\.tv RECONNECT\b/.test(line)) return { type: 'reconnect' }
  if (/NOTICE.*(?:Login authentication failed|Login unsuccessful)/.test(line)) return { type: 'auth_failure' }
  if (line.startsWith(':tmi.twitch.tv NOTICE')) return { type: 'notice', raw: line }

  // PRIVMSG with tags: @key=val;... :nick!user@host PRIVMSG #channel :text
  if (line.startsWith('@')) {
    const space = line.indexOf(' ')
    if (space < 0) return { type: 'other' }
    const tags = parseIrcTags(line.slice(1, space))
    const rest = line.slice(space + 1)
    // tagged NOTICE (@msg-id=msg_duplicate/msg_ratelimit/automod… :tmi.twitch.tv NOTICE
    // #ch :reason) — this is Twitch EXPLAINING a server-side message drop. it used to fall
    // through to 'other' and vanish (the game-603 headless round: the question's rejection
    // reason was delivered here and discarded). surface it so drops are diagnosable.
    const ntMatch = rest.match(/^:tmi\.twitch\.tv NOTICE #?(\S+) :(.*)$/)
    if (ntMatch) return { type: 'notice', raw: `[${tags['msg-id'] ?? '?'}] #${ntMatch[1]}: ${ntMatch[2]}` }
    // USERSTATE: twitch's per-channel statement of OUR badges in that channel.
    // sent on join + after each privmsg we send. tells us if we're vip/mod/broadcaster
    // there, which decides whether sends draw from the 100/30s mod bucket or are also
    // capped by the 20/30s user bucket.
    const usMatch = rest.match(/^:tmi\.twitch\.tv USERSTATE #(\S+)/)
    if (usMatch) {
      const badges = (tags['badges'] || '').split(',').map((b) => b.split('/')[0])
      const mod = tags['mod'] === '1' || badges.includes('moderator') || badges.includes('broadcaster')
      const privileged = mod || badges.includes('vip')
      return { type: 'userstate', channel: usMatch[1], privileged, mod }
    }
    // USERNOTICE: sub/resub/raid/gift-sub/announcement. no nick!user@host prefix (it's
    // tmi.twitch.tv acting on the channel's behalf), and the text (if any) is the trailing
    // param — a resub note or a mod's /announce body — never a chat line from `login`.
    const unMatch = rest.match(/^:tmi\.twitch\.tv USERNOTICE #(\S+)(?: :(.*))?$/)
    if (unMatch) {
      const [, channel, trailingText] = unMatch
      const badges = (tags['badges'] || '').split(',').filter(Boolean).map((b) => b.split('/')[0])
      const params: Record<string, string> = {}
      for (const k of Object.keys(tags)) {
        if (k.startsWith('msg-param-')) params[k] = tags[k]
      }
      return {
        type: 'usernotice',
        channel,
        msgId: tags['msg-id'] ?? '',
        login: tags['login'] ?? '',
        displayName: tags['display-name'] || tags['login'] || '',
        userId: tags['user-id'] ?? '',
        messageId: tags['id'] ?? '',
        badges,
        sentTs: Number(tags['tmi-sent-ts']) || 0,
        systemMsg: tags['system-msg'] ?? '',
        params,
        text: trailingText || undefined,
      }
    }
    // CLEARCHAT: timeout/ban/whole-clear. must come before the PRIVMSG match — it's a
    // tmi.twitch.tv-sourced line, never a chatter's own message.
    const ccMatch = rest.match(/^:tmi\.twitch\.tv CLEARCHAT #(\S+)(?: :(.*))?$/)
    if (ccMatch) {
      const [, channel, login] = ccMatch
      return {
        type: 'clearchat',
        channel,
        login: login ? login.toLowerCase() : undefined,
        userId: tags['target-user-id'] || undefined,
        // ban-duration absent WITH a login = permanent ban, not "duration unknown" — twitch
        // sends no unban over IRC either way (see noteTimeout's 24h cap in moderation.ts).
        durationSec: login && tags['ban-duration'] !== undefined ? Number(tags['ban-duration']) : undefined,
        sentTs: Number(tags['tmi-sent-ts']) || 0,
      }
    }
    // CLEARMSG: one message deleted by id. trailing param is the deleted text verbatim —
    // callers must never surface it (moderation.ts's renderer never includes it).
    const cmMatch = rest.match(/^:tmi\.twitch\.tv CLEARMSG #(\S+)(?: :(.*))?$/)
    if (cmMatch) {
      const [, channel, text] = cmMatch
      return {
        type: 'clearmsg',
        channel,
        login: (tags['login'] || '').toLowerCase(),
        targetMsgId: tags['target-msg-id'] || '',
        text: text ?? '',
        sentTs: Number(tags['tmi-sent-ts']) || 0,
      }
    }
    const pmMatch = rest.match(/^:([^!]+)![^ ]+ PRIVMSG #(\S+) :(.*)$/)
    if (!pmMatch) return { type: 'other' }
    const [, login, channel, text] = pmMatch
    const badges = (tags['badges'] || '').split(',').filter(Boolean).map((b) => b.split('/')[0])
    const bitsNum = Number(tags['bits'])
    return {
      type: 'privmsg',
      channel,
      login,
      text,
      userId: tags['user-id'] || '',
      messageId: tags['id'] || '',
      badges,
      // twitch's authoritative send time (epoch ms). used to drop replies that couldn't be
      // produced/sent while fresh (network stall backlog) instead of bursting them out late.
      sentTs: Number(tags['tmi-sent-ts']) || 0,
      replyParentUserLogin: tags['reply-parent-user-login'] || undefined,
      replyParentBody: tags['reply-parent-msg-body'] || undefined,
      threadId: tags['reply-thread-parent-msg-id'] || tags['reply-parent-msg-id'] || undefined,
      firstMsg: tags['first-msg'] === '1' ? true : undefined,
      returningChatter: tags['returning-chatter'] === '1' ? true : undefined,
      // '' is a real value here: a chatter with NO badges must clear a stale snapshot
      badgeTags: tags['badges'],
      badgeInfoTags: tags['badge-info'],
      bits: tags['bits'] !== undefined && Number.isInteger(bitsNum) && bitsNum > 0 ? bitsNum : undefined,
      highlighted: tags['msg-id'] === 'highlighted-message' ? true : undefined,
      redeem: tags['custom-reward-id'] ? true : undefined,
      // during a shared-chat session every line carries source-room-id; only one that
      // differs from room-id was typed elsewhere
      sharedFrom: tags['source-room-id'] && tags['room-id'] && tags['source-room-id'] !== tags['room-id'] ? tags['source-room-id'] : undefined,
    }
  }
  return { type: 'other' }
}

export class TwitchClient {
  private eventsub: WebSocket | null = null
  private irc: WebSocket | null = null
  private sessionId = ''
  private config: TwitchConfig
  private onMessage: MessageHandler
  private onUserNotice: ((n: IrcUserNotice) => void) | null = null
  private moderationHandler: ((m: IrcClearChat | IrcClearMsg) => void) | null = null
  private onAuthFailure: AuthRefreshFn | null = null
  private keepaliveTimeout: Timer | null = null
  private keepaliveMs = 15_000
  private closing = false
  private ircReady = false
  private ircLastData = Date.now()
  private ircWatchdog: Timer | null = null
  private ircReconnecting = false
  private ircQueue: { channel: string; text: string; replyTo?: string; failCount?: number }[] = []
  // single paced drain — at most one outgoing message per SEND_GAP, so simultaneous
  // reply completions go out spaced like human typing instead of a burst (which reads
  // as spam and risks the 30min lockout). first message after idle still goes immediately.
  private pacerTimer: Timer | null = null
  // true while a send is in flight (the pacer callback nulls pacerTimer before its async
  // sendOne await). without this, a concurrent say()->kickPacer during that await sees
  // pacerTimer===null and schedules a SECOND drain → two helix POSTs race / reorder.
  private draining = false
  private lastSendAt = 0
  // the last line we actually put on the wire per channel, so a twitch drop-notice can name
  // the message it killed. bounded by channel count, holds one short string each.
  private lastSentByChannel = new Map<string, { text: string; at: number }>()
  private readonly SEND_GAP = 400
  // twitch chat rate limiting uses TWO account-wide buckets, each refilling over 30s
  // (per https://dev.twitch.tv/docs/chat + pajbot/tmi-rate-limits):
  //   moderator-bucket: 100/30s — EVERY send debits this.
  //   user-bucket:       20/30s — only sends to channels where we're NOT
  //                               vip/mod/broadcaster also debit this.
  // a send to a channel where we're privileged (vip counts!) draws from the mod
  // bucket only, so it's effectively capped at 100/30s; everywhere else the 20/30s
  // user bucket binds. exceeding either = messages dropped + a 30min spam lockout,
  // so we keep a safety margin under both ceilings.
  private modSendTimes: number[] = []
  private userSendTimes: number[] = []
  private readonly MOD_LIMIT = 95
  private readonly USER_LIMIT = 18
  private readonly SEND_WINDOW = 30_000
  // channels where we're vip/mod/broadcaster — learned live from USERSTATE. default
  // (unknown) = non-privileged, so we never assume a firehose we weren't granted.
  private privilegedChannels = new Set<string>()
  // channels where we're mod/broadcaster specifically — vip is enough for the send bucket,
  // not for the moderator-scoped helix reads (followers).
  private modChannels = new Set<string>()
  private eventsubBackoff = BACKOFF_BASE
  private eventsubConsecutiveFailures = 0
  eventsubEverConnected = false
  private eventsubLastWafBlockReason = ''
  // one-shot guard so the persistent-WAF state logs once on entry, not every 6h retry
  private eventsubWafPersistentLogged = false
  private ircBackoff = IRC_BACKOFF_BASE
  private _channelIdMap: Record<string, string> = {}
  private ircOnlyChannels = new Set<string>()
  private eventsubPingInterval: Timer | null = null
  // warm-reconnect state: on keepalive timeout, open a new WS in parallel rather than
  // close-then-reconnect. old WS keeps delivering (onmessage attached) until new session
  // is fully subscribed, then we close it. dedup ring catches any momentary overlap.
  private pendingOldEventsub: WebSocket | null = null
  private warmReconnecting = false
  private ircPingInterval: Timer | null = null
  private ircConnectTimeout: Timer | null = null
  private ircJoinAckTimeout: Timer | null = null
  private ircJoinedChannels = new Set<string>()
  // per-channel starvation self-heal: eventsub delivering chat that irc never saw proves a
  // stuck JOIN; silence alone is just a quiet chat. injected (not imported) to keep ai-cache/notify out of
  // twitch.ts — this client stays transport-only.
  private liveViewersResolver: ((channel: string) => number | undefined) | null = null
  private starvedHandler: ((channel: string, viewers: number) => void) | null = null
  private lastPrivmsgAt = new Map<string, number>()
  private lastEventsubMsgAt = new Map<string, number>()
  private starvedStrikeAt = new Map<string, number>()
  // Dedup ring for messages seen via either transport. EventSub + IRC PRIVMSG can
  // both deliver the same message; first wins, duplicates dropped by message id.
  private seenMessageIds: string[] = []
  private seenMessageIdSet = new Set<string>()
  private readonly SEEN_MSG_CAP = 512
  lastActivity = Date.now()
  // last twitch-side send drop (automod hold, dup, ratelimit, ban, suspension) — the panel's
  // health readout names it instead of a mod having to go dig it out of the logs.
  private lastDrop: { channel: string; reason: string; at: number } | null = null

  constructor(config: TwitchConfig, onMessage: MessageHandler) {
    this.config = config
    this.onMessage = onMessage
    this.rebuildChannelMap()
  }

  private rebuildChannelMap() {
    const map: Record<string, string> = {}
    // belt-and-suspenders: lowercase keys so helix routing is case-insensitive regardless
    // of how channel names entered the config (e.g. mixed-case TWITCH_CHANNELS env var).
    for (const ch of this.config.channels) map[ch.name.toLowerCase()] = ch.userId
    this._channelIdMap = map
  }

  setAuthRefresh(fn: AuthRefreshFn) {
    this.onAuthFailure = fn
  }

  setUserNoticeHandler(fn: (n: IrcUserNotice) => void) {
    this.onUserNotice = fn
  }

  setModerationHandler(fn: (m: IrcClearChat | IrcClearMsg) => void) {
    this.moderationHandler = fn
  }

  setLiveViewersResolver(fn: (channel: string) => number | undefined) {
    this.liveViewersResolver = fn
  }

  setStarvedHandler(fn: (channel: string, viewers: number) => void) {
    this.starvedHandler = fn
  }

  setIrcOnly(channels: string[]) {
    this.ircOnlyChannels = new Set(channels)
  }

  updateToken(token: string) {
    this.config.token = token
  }

  async connect() {
    // IRC connects immediately — chat reception/commands must not be blocked by
    // an unrelated EventSub WAF cooldown. EventSub gets its own backoff in parallel.
    this.connectIrc()
    this.applyStartupBackoff().then(() => this.connectEventSub())
  }

  // if prior process(es) just hammered eventsub into a WAF block, sit out before first attempt
  // so systemd-restart loops can't keep firing handshakes through the ban.
  // EventSub-only — IRC is decoupled (see connect()).
  private async applyStartupBackoff() {
    const s = loadEventsubState()
    const now = Date.now()
    if (s.lastWafBlockAt && now - s.lastWafBlockAt < BACKOFF_WAF_BLOCKED) {
      const wait = BACKOFF_WAF_BLOCKED - (now - s.lastWafBlockAt)
      log(`startup: WAF block detected ${Math.round((now - s.lastWafBlockAt) / 60_000)}min ago, sleeping ${Math.round(wait / 60_000)}min before connecting`)
      await new Promise((r) => setTimeout(r, wait))
      return
    }
    if (s.consecutiveFailures >= STARTUP_BACKOFF_THRESHOLD && now - s.lastFailureAt < STARTUP_BACKOFF_WINDOW) {
      const wait = Math.min(BACKOFF_MAX * 5, 60_000 * s.consecutiveFailures)
      log(`startup: ${s.consecutiveFailures} recent failures (oldest ${Math.round((now - s.firstFailureAt) / 60_000)}min ago), sleeping ${Math.round(wait / 1000)}s before connecting`)
      await new Promise((r) => setTimeout(r, wait))
    }
  }

  close() {
    this.closing = true
    this.ircReconnecting = false
    if (this.keepaliveTimeout) clearTimeout(this.keepaliveTimeout)
    if (this.ircWatchdog) clearInterval(this.ircWatchdog)
    if (this.eventsubPingInterval) clearInterval(this.eventsubPingInterval)
    if (this.ircPingInterval) clearInterval(this.ircPingInterval)
    if (this.ircConnectTimeout) clearTimeout(this.ircConnectTimeout)
    if (this.ircJoinAckTimeout) clearTimeout(this.ircJoinAckTimeout)
    this.eventsub?.close()
    this.pendingOldEventsub?.close()
    this.pendingOldEventsub = null
    this.irc?.close()
    log('connections closed')
  }

  // --- EventSub (receive) ---

  private connectEventSub() {
    this.eventsub = this.wireEventSub(new WebSocket(EVENTSUB_URL))
  }

  private wireEventSub(ws: WebSocket): WebSocket {
    ws.onmessage = (ev) => {
      try { this.handleEventSub(JSON.parse(ev.data) as EventSubMessage) } catch (e) { log('eventsub message error:', e) }
    }
    ws.onclose = (ev) => {
      const reason = ev.reason || ''
      log(`eventsub closed: ${ev.code}${reason ? ` (${reason})` : ''}`)
      // 1002 + "Expected 101" = HTTP upgrade rejected (CloudFront WAF / 403 / network gate)
      const isWafBlock = ev.code === 1002 && /101|forbidden|403/i.test(reason)
      if (isWafBlock) this.eventsubLastWafBlockReason = reason
      // only reconnect if this is still the active WS (prevents stray reconnect on session_reconnect)
      if (this.eventsub === ws) {
        // warm reconnect's NEW ws died before welcome — drop both, fall back to cold reconnect
        if (this.warmReconnecting) {
          if (this.pendingOldEventsub) {
            try { this.pendingOldEventsub.close() } catch {}
            this.pendingOldEventsub = null
          }
          this.warmReconnecting = false
        }
        this.reconnectEventSub(isWafBlock)
      }
    }
    ws.onerror = (ev) => {
      const msg = (ev as unknown as { message?: string }).message || ''
      if (/101|forbidden|403/i.test(msg)) this.eventsubLastWafBlockReason = msg
      log('eventsub error:', ev)
    }
    return ws
  }

  private async handleEventSub(msg: EventSubMessage) {
    const type = msg.metadata?.message_type

    if (type === 'session_welcome') {
      this.sessionId = msg.payload.session?.id ?? ''
      this.keepaliveMs = (msg.payload.session?.keepalive_timeout_seconds ?? 10) * 1000
      log(`eventsub connected, session: ${this.sessionId}`)
      this.eventsubBackoff = BACKOFF_BASE
      this.eventsubConsecutiveFailures = 0
      this.eventsubEverConnected = true
      this.eventsubLastWafBlockReason = ''
      this.eventsubWafPersistentLogged = false
      saveEventsubState({ consecutiveFailures: 0, lastFailureAt: 0, firstFailureAt: 0, lastWafBlockAt: 0 })
      // subscribe new session FIRST so messages can flow before we tear anything down.
      // cleanup of stale (old-session) subs runs in background — no race since each
      // session's subs are independent slots on twitch's side.
      await this.subscribeAll()
      this.resetKeepalive()
      this.startEventSubPing()
      // warm reconnect: now that new session is fully subscribed, close the old ws.
      if (this.pendingOldEventsub) {
        try { this.pendingOldEventsub.close() } catch {}
        this.pendingOldEventsub = null
        log('warm reconnect complete — old ws closed')
      }
      this.warmReconnecting = false
      this.cleanupStaleSubscriptions().catch((e) => log(`background cleanup failed: ${e}`))
    } else if (type === 'session_keepalive') {
      this.resetKeepalive()
    } else if (type === 'notification') {
      this.resetKeepalive()
      const subType = msg.metadata.subscription_type
      if (subType === 'channel.chat.message') {
        const e = msg.payload.event
        if (!e?.message?.text) return
        let text = e.message.text
        // strip Twitch's auto-prefix @mention on thread replies
        if (e.reply?.parent_user_login) {
          text = text.replace(new RegExp(`^@${e.reply.parent_user_login}\\s+`, 'i'), '')
        }
        const badges = (e.badges ?? []).map((b: { set_id: string }) => b.set_id)
        const sentTs = Date.parse(msg.metadata.message_timestamp ?? '') || 0
        const replyParent: ReplyParent | undefined = e.reply?.parent_user_login
          ? { login: e.reply.parent_user_login.toLowerCase(), body: e.reply.parent_message_body }
          : undefined
        // shared chat: same rule as the irc path (dispatchPrivmsg)
        const sharedFrom: string | undefined = e.source_broadcaster_user_id && e.source_broadcaster_user_id !== e.broadcaster_user_id ? e.source_broadcaster_user_id : undefined
        if (sharedFrom && this.isJoinedId(sharedFrom)) return
        this.lastEventsubMsgAt.set(String(e.broadcaster_user_login).toLowerCase(), Date.now())
        this.dispatchMessage(e.broadcaster_user_login, e.chatter_user_id, e.chatter_user_login, text, badges, e.message_id ?? '', e.reply?.thread_message_id, sentTs, replyParent, sharedFrom ? { shared: true } : undefined)
      }
    } else if (type === 'session_reconnect') {
      const newUrl = msg.payload.session?.reconnect_url
      if (!newUrl) { log('session_reconnect missing url, ignoring'); return }
      log('eventsub reconnecting to', newUrl)
      const oldWs = this.eventsub
      if (oldWs) { oldWs.onmessage = null; oldWs.onclose = null; oldWs.onerror = null }
      this.eventsub = this.wireEventSub(new WebSocket(newUrl))
      this.eventsub.onopen = () => oldWs?.close()
    }
  }

  private startEventSubPing() {
    if (this.eventsubPingInterval) clearInterval(this.eventsubPingInterval)
    this.eventsubPingInterval = setInterval(() => {
      try { (this.eventsub as unknown as { ping?: () => void })?.ping?.() } catch {}
    }, 20_000)
  }

  // IRC-level PING — Twitch replies with PONG as a real onmessage event, which bumps
  // ircLastData. Frame-level ws.ping() does NOT fire onmessage in Bun, so it can't
  // serve as application-layer liveness. Every 2min keeps us well under the 6min watchdog.
  private startIrcPing() {
    if (this.ircPingInterval) clearInterval(this.ircPingInterval)
    this.ircPingInterval = setInterval(() => {
      this.ircSend('PING :keepalive')
    }, 120_000)
  }

  private async cleanupStaleSubscriptions() {
    try {
      let deleted = 0
      let cursor: string | undefined
      // paginate through all subscriptions
      do {
        const url = cursor
          ? `${HELIX_URL}/eventsub/subscriptions?after=${cursor}`
          : `${HELIX_URL}/eventsub/subscriptions`
        const res = await fetchWithTimeout(url, {
          headers: {
            Authorization: `Bearer ${this.config.token}`,
            'Client-Id': this.config.clientId,
          },
        })
        if (!res.ok) break
        const data = await res.json() as {
          data: { id: string; status: string; transport: { session_id?: string } }[]
          pagination?: { cursor?: string }
        }
        const stale = data.data.filter((s) =>
          s.transport.session_id && s.transport.session_id !== this.sessionId
        )
        for (const sub of stale) {
          try {
            await fetchWithTimeout(`${HELIX_URL}/eventsub/subscriptions?id=${sub.id}`, {
              method: 'DELETE',
              headers: {
                Authorization: `Bearer ${this.config.token}`,
                'Client-Id': this.config.clientId,
              },
            })
            deleted++
          } catch {}
        }
        cursor = data.pagination?.cursor
      } while (cursor)
      if (deleted > 0) {
        log(`eventsub: cleaned up ${deleted} stale subscriptions`)
      }
    } catch (e) {
      log(`eventsub: cleanup failed: ${e}`)
    }
  }

  private resetKeepalive() {
    this.lastActivity = Date.now()
    if (this.keepaliveTimeout) clearTimeout(this.keepaliveTimeout)
    this.keepaliveTimeout = setTimeout(() => {
      log('keepalive timeout — warm reconnecting')
      this.warmReconnectEventSub()
    }, this.keepaliveMs + 5000)
  }

  private warmReconnectEventSub() {
    if (this.warmReconnecting || this.closing) return
    this.warmReconnecting = true
    if (this.eventsubPingInterval) { clearInterval(this.eventsubPingInterval); this.eventsubPingInterval = null }
    if (this.keepaliveTimeout) { clearTimeout(this.keepaliveTimeout); this.keepaliveTimeout = null }
    const oldWs = this.eventsub
    if (oldWs) {
      // detach close/error so its eventual close doesn't trigger fresh reconnect.
      // KEEP onmessage so it continues delivering until the new session is ready.
      oldWs.onclose = null
      oldWs.onerror = null
    }
    this.pendingOldEventsub = oldWs ?? null
    this.eventsub = this.wireEventSub(new WebSocket(EVENTSUB_URL))
  }

  private async reconnectWithBackoff(
    label: string,
    getBackoff: () => number,
    setBackoff: (n: number) => void,
    connectFn: () => void,
  ) {
    if (this.closing) return
    const ms = getBackoff()
    log(`${label} reconnecting in ${Math.round(ms / 1000)}s...`)
    await new Promise((r) => setTimeout(r, ms))
    setBackoff(Math.min(ms * 2, BACKOFF_MAX))
    if (!this.closing) connectFn()
  }

  private reconnectEventSub(isWafBlock = false) {
    if (this.keepaliveTimeout) clearTimeout(this.keepaliveTimeout)
    if (this.eventsubPingInterval) { clearInterval(this.eventsubPingInterval); this.eventsubPingInterval = null }
    this.eventsubConsecutiveFailures++

    // persist failure across processes so systemd restarts can't reset the counter
    const prior = loadEventsubState()
    const now = Date.now()
    const nextState: EventSubState = {
      consecutiveFailures: prior.consecutiveFailures + 1,
      firstFailureAt: prior.firstFailureAt || now,
      lastFailureAt: now,
      lastWafBlockAt: isWafBlock ? now : prior.lastWafBlockAt,
    }
    saveEventsubState(nextState)

    // WAF block = HTTP upgrade rejected at the edge. exponential won't help. once it's
    // clearly permanent (egress IP on a datacenter/VPN range CloudFront blocks), stop the
    // 30min churn and drop to a quiet 6h self-healing retry — auto-recovers if the IP ever
    // becomes residential, without spamming logs or burning reconnects in the meantime.
    if (isWafBlock) {
      const persistent = nextState.consecutiveFailures >= WAF_PERSISTENT_THRESHOLD
      this.eventsubBackoff = persistent ? BACKOFF_WAF_PERSISTENT : BACKOFF_WAF_BLOCKED
      if (persistent) {
        if (!this.eventsubWafPersistentLogged) {
          log(`eventsub edge WAF-blocked ${nextState.consecutiveFailures}x — egress IP is a datacenter/VPN range CloudFront rejects. IRC is primary transport; quiet retry every ${BACKOFF_WAF_PERSISTENT / 3_600_000}h (auto-recovers on a residential IP)`)
          this.eventsubWafPersistentLogged = true
        }
      } else {
        log(`eventsub WAF/403 blocked — sleeping ${BACKOFF_WAF_BLOCKED / 60_000}min before retry (in-process)`)
      }
    } else if (this.eventsubConsecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      // non-WAF failures: don't exit — exit + systemd restart resets in-memory state and
      // defeats backoff. sleep within process so we keep ratcheting backoff up not spamming.
      const sleep = Math.min(BACKOFF_MAX * 5, 5 * 60_000)
      log(`eventsub failed ${this.eventsubConsecutiveFailures}x — long sleep ${Math.round(sleep / 60_000)}min instead of process.exit`)
      this.eventsubBackoff = sleep
    }
    this.reconnectWithBackoff('eventsub', () => this.eventsubBackoff, (n) => { this.eventsubBackoff = n }, () => this.connectEventSub())
  }

  private async subscribeAll() {
    const results = await Promise.allSettled(
      this.config.channels.map((ch) =>
        this.subscribe(ch.userId).catch((e) => {
          log(`subscribe error for ${ch.name}: ${e}`)
          throw e
        }),
      ),
    )
    const ok = results.filter((r) => r.status === 'fulfilled').length
    if (ok === 0 && this.config.channels.length > 0) {
      log('all eventsub subscriptions failed — exiting for systemd restart')
      process.exit(1)
    }
  }

  private async subscribe(broadcasterUserId: string, retries = 2): Promise<void> {
    const body = {
      type: 'channel.chat.message',
      version: '1',
      condition: {
        broadcaster_user_id: broadcasterUserId,
        user_id: this.config.botUserId,
      },
      transport: {
        method: 'websocket',
        session_id: this.sessionId,
      },
    }

    const res = await fetchWithTimeout(`${HELIX_URL}/eventsub/subscriptions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        'Client-Id': this.config.clientId,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })

    if (res.status === 401 && this.onAuthFailure && retries > 0) {
      log('helix 401 — refreshing token and retrying subscribe')
      const newToken = await this.onAuthFailure()
      this.config.token = newToken
      return this.subscribe(broadcasterUserId, retries - 1)
    }

    if (res.status === 409) {
      log(`already subscribed for ${broadcasterUserId}, skipping`)
      return
    }

    if (!res.ok) {
      const err = await res.text()
      if (retries > 0) {
        log(`subscribe failed (${broadcasterUserId}): ${res.status}, retrying in 5s...`)
        await new Promise((r) => setTimeout(r, 5000))
        return this.subscribe(broadcasterUserId, retries - 1)
      }
      throw new Error(`subscribe failed (${broadcasterUserId}): ${res.status} ${err}`)
    }
    log(`subscribed to channel.chat.message for ${broadcasterUserId}`)
  }

  // --- IRC (send) ---

  private connectIrc() {
    this.ircReady = false
    this.ircReconnecting = false
    this.ircJoinedChannels.clear()
    // close old socket if still lingering — clear all handlers to prevent stray events
    if (this.irc) {
      try { this.irc.onmessage = null; this.irc.onclose = null; this.irc.onerror = null; this.irc.close() } catch {}
    }
    if (this.ircConnectTimeout) clearTimeout(this.ircConnectTimeout)
    this.irc = new WebSocket(IRC_URL)
    const ws = this.irc

    // Handshake watchdog: if WebSocket never reaches OPEN within 20s (DNS hang, TCP black hole,
    // proxy gate), force-close so onclose fires reconnect. Bun's WebSocket doesn't reliably
    // surface stuck-in-CONNECTING failures via onerror.
    this.ircConnectTimeout = setTimeout(() => {
      if (ws.readyState !== WebSocket.OPEN) {
        log('irc handshake stuck >20s — force closing')
        try { ws.close() } catch {}
      }
    }, 20_000)

    this.irc.onopen = () => {
      if (this.ircConnectTimeout) { clearTimeout(this.ircConnectTimeout); this.ircConnectTimeout = null }
      this.ircSend('CAP REQ :twitch.tv/tags twitch.tv/commands')
      this.ircSend(`PASS oauth:${this.config.token}`)
      this.ircSend(`NICK ${this.config.botUsername}`)
    }

    this.irc.onmessage = (ev) => {
      const lines = String(ev.data).split('\r\n').filter(Boolean)
      for (const line of lines) {
        const msg = parseIrcLine(line)
        switch (msg.type) {
          case 'ping':
            if (!this.ircSend(`PONG ${msg.payload}`)) {
              log('irc PONG failed, socket dead — reconnecting')
              this.irc?.close()
            }
            break
          case 'welcome':
            this.ircBackoff = IRC_BACKOFF_BASE
            for (const ch of this.config.channels) this.ircSend(`JOIN #${ch.name}`)
            this.startIrcWatchdog()
            this.scheduleJoinAckCheck()
            break
          case 'join':
            log(`irc joined #${msg.channel}`)
            this.ircJoinedChannels.add(msg.channel)
            // seed the silence clock here, not at zero — a fresh boot/rejoin shouldn't
            // read as "5min silent" the instant the watchdog's next tick runs.
            this.lastPrivmsgAt.set(msg.channel.toLowerCase(), Date.now())
            if (!this.ircReady) { this.ircReady = true; this.startIrcPing(); this.kickPacer() }
            break
          case 'auth_failure':
            log('irc auth failed — refreshing token and reconnecting')
            this.handleIrcAuthFailure()
            break
          case 'notice': {
            log('irc notice:', msg.raw ?? line)
            // twitch explaining that it THREW AWAY a line we sent. the viewer who asked
            // got silence and nothing else records it, so pair the notice with the line it
            // killed — otherwise "the bot ignored me" is unfalsifiable after the fact.
            // (seen live: a 5x-identical emote wall tripping automod's repeat detector.)
            this.handleDropNotice(msg.raw ?? line)
            break
          }
          case 'userstate': {
            const was = this.privilegedChannels.has(msg.channel)
            if (msg.privileged) this.privilegedChannels.add(msg.channel)
            else this.privilegedChannels.delete(msg.channel)
            if (msg.mod) this.modChannels.add(msg.channel)
            else this.modChannels.delete(msg.channel)
            if (was !== msg.privileged) {
              log(`irc #${msg.channel}: ${msg.privileged ? 'privileged (vip/mod) — 100/30s send bucket' : 'non-privileged — 20/30s send bucket'}`)
            }
            break
          }
          case 'privmsg':
            this.dispatchPrivmsg(msg)
            break
          case 'usernotice':
            this.dispatchUserNotice(msg)
            break
          case 'clearchat':
          case 'clearmsg':
            try { this.moderationHandler?.(msg) } catch (e) { log('moderation handler error:', e) }
            break
          case 'reconnect':
            // twitch asking us to reconnect (maintenance) — closing triggers the existing
            // onclose->reconnectIrc path, same as any other drop.
            log('irc RECONNECT requested by twitch — reconnecting now')
            this.irc?.close()
            break
        }
      }
      this.ircLastData = Date.now()
    }

    this.irc.onclose = (ev) => {
      log(`irc closed: ${ev.code} ${ev.reason}`)
      this.ircReady = false
      if (this.ircWatchdog) clearInterval(this.ircWatchdog)
      this.ircWatchdog = null
      if (this.ircPingInterval) { clearInterval(this.ircPingInterval); this.ircPingInterval = null }
      this.reconnectIrc()
    }

    this.irc.onerror = (ev) => log('irc error:', ev)
  }

  // IRC PRIVMSG receive path — fallback for when EventSub is WAF-blocked. The bot
  // would otherwise be deaf during cooldown. Dedup by message id so dual-delivery
  // (EventSub + IRC both alive) only fires once per message.
  private dispatchPrivmsg(m: IrcPrivmsg) {
    // shared chat from a channel we're also in: its native copy arrives there, so this
    // mirror would answer/log the same line twice
    if (m.sharedFrom && this.isJoinedId(m.sharedFrom)) return
    // channel-starvation bookkeeping: any real chat line proves this channel isn't
    // silent, and clears a pending strike so the escalation timer restarts clean.
    const channelKey = m.channel.toLowerCase()
    this.lastPrivmsgAt.set(channelKey, Date.now())
    this.starvedStrikeAt.delete(channelKey)

    let text = m.text
    if (m.replyParentUserLogin) {
      text = text.replace(new RegExp(`^@${m.replyParentUserLogin}\\s+`, 'i'), '')
    }
    const replyParent: ReplyParent | undefined = m.replyParentUserLogin
      ? { login: m.replyParentUserLogin.toLowerCase(), body: m.replyParentBody }
      : undefined
    const flags: MessageFlags | undefined = (m.firstMsg || m.returningChatter || m.badgeTags !== undefined || m.badgeInfoTags !== undefined || m.bits !== undefined || m.highlighted || m.redeem || m.sharedFrom)
      ? { firstMsg: m.firstMsg, returningChatter: m.returningChatter, badges: m.badgeTags, badgeInfo: m.badgeInfoTags, bits: m.bits, highlighted: m.highlighted, redeem: m.redeem, shared: m.sharedFrom ? true : undefined }
      : undefined
    this.dispatchMessage(m.channel, m.userId, m.login, text, m.badges, m.messageId, m.threadId, m.sentTs, replyParent, flags)
  }

  private isJoinedId(userId: string): boolean {
    return this.config.channels.some((c) => c.userId === userId)
  }

  private dispatchMessage(channel: string, userId: string, username: string, text: string, badges: string[], messageId: string, threadId?: string, sentTs?: number, replyParent?: ReplyParent, flags?: MessageFlags) {
    if (messageId) {
      if (this.seenMessageIdSet.has(messageId)) return
      this.seenMessageIdSet.add(messageId)
      this.seenMessageIds.push(messageId)
      if (this.seenMessageIds.length > this.SEEN_MSG_CAP) {
        const evicted = this.seenMessageIds.shift()
        if (evicted) this.seenMessageIdSet.delete(evicted)
      }
    }
    this.onMessage(channel, userId, username, text, badges, messageId, threadId, sentTs, replyParent, flags)
  }

  // USERNOTICE (sub/resub/raid/gift/announce) — dedup by messageId through the same ring
  // as privmsg (EventSub carries no USERNOTICE equivalent, but a reconnect can redeliver
  // the same tmi message id). rendering/routing is entirely the caller's job.
  private dispatchUserNotice(m: IrcUserNotice) {
    if (m.messageId) {
      if (this.seenMessageIdSet.has(m.messageId)) return
      this.seenMessageIdSet.add(m.messageId)
      this.seenMessageIds.push(m.messageId)
      if (this.seenMessageIds.length > this.SEEN_MSG_CAP) {
        const evicted = this.seenMessageIds.shift()
        if (evicted) this.seenMessageIdSet.delete(evicted)
      }
    }
    this.onUserNotice?.(m)
  }

  // After welcome, JOIN ack should arrive within seconds. If a channel hasn't acked
  // by 15s, re-issue the JOIN once. Catches silent JOIN drops (rare but observed).
  private scheduleJoinAckCheck() {
    if (this.ircJoinAckTimeout) clearTimeout(this.ircJoinAckTimeout)
    this.ircJoinAckTimeout = setTimeout(() => {
      const missing = this.config.channels.filter((c) => !this.ircJoinedChannels.has(c.name))
      if (missing.length > 0) {
        log(`irc re-issuing JOIN for ${missing.length} un-acked channel(s): ${missing.map((c) => c.name).join(', ')}`)
        for (const ch of missing) this.ircSend(`JOIN #${ch.name}`)
      }
    }, 15_000)
  }

  // Twitch sends PING every ~5min — that's the real liveness signal. Frame-level pongs
  // from our client ping don't fire onmessage, so ircLastData only bumps on chat or PING.
  // Watchdog window must exceed Twitch's PING cycle, else quiet channels false-positive.
  private startIrcWatchdog() {
    if (this.ircWatchdog) clearInterval(this.ircWatchdog)
    this.ircLastData = Date.now()
    this.ircWatchdog = setInterval(() => {
      const now = Date.now()
      if (now - this.ircLastData > 360_000) {
        log('irc timeout (6min no data) — reconnecting')
        this.irc?.close()
        return
      }
      this.checkChannelStarvation(now)
    }, 60_000)
  }

  // a channel can look connected (PINGs answered, no watchdog timeout) while chat goes
  // nowhere — a stuck JOIN twitch never acks as failed. silence alone proves nothing (slow
  // chats are real), so with eventsub up we need proof: eventsub delivered a line irc never
  // did. with eventsub down there's no cross-check, so fall back to live+viewers over a
  // long 15min window. first strike retries the JOIN; if that hasn't cleared it after
  // another 5min, hand off to the caller's alert instead of staying deaf indefinitely.
  private checkChannelStarvation(now: number) {
    if (!this.liveViewersResolver) return
    const esUp = this.eventsub?.readyState === WebSocket.OPEN && !!this.sessionId
    for (const ch of this.config.channels) {
      const channel = ch.name.toLowerCase()
      const viewers = this.liveViewersResolver(channel)
      if (viewers === undefined || viewers < 100) continue
      const lastMsg = this.lastPrivmsgAt.get(channel)
      let starved: boolean
      if (esUp) {
        const esAt = this.lastEventsubMsgAt.get(channel)
        starved = esAt !== undefined && esAt > (lastMsg ?? 0) && now - (lastMsg ?? 0) > 5 * 60_000
      } else {
        starved = now - (lastMsg ?? now) > 15 * 60_000
      }
      if (!starved) continue
      const strikeAt = this.starvedStrikeAt.get(channel)
      if (!strikeAt) {
        this.starvedStrikeAt.set(channel, now)
        this.ircSend(`JOIN #${channel}`)
        log(`irc #${channel}: ${esUp ? 'eventsub saw chat irc missed' : `live (${viewers} viewers) but silent 15min, eventsub down`} — rejoining`)
      } else if (now - strikeAt >= 5 * 60_000) {
        this.starvedHandler?.(channel, viewers)
        // reset so this can't refire until either chat resumes (dispatchPrivmsg clears
        // it) or another full 5min passes after the next rejoin attempt.
        this.starvedStrikeAt.delete(channel)
      }
    }
  }

  private async handleIrcAuthFailure() {
    if (!this.onAuthFailure) return
    try {
      const newToken = await this.onAuthFailure()
      this.config.token = newToken
      this.irc?.close()
    } catch (e) {
      log('auth refresh failed during irc reconnect:', e)
    }
  }

  private ircSend(msg: string): boolean {
    if (this.irc?.readyState === WebSocket.OPEN) {
      this.irc.send(msg + '\r\n')
      return true
    }
    return false
  }

  private reconnectIrc() {
    if (this.ircReconnecting) return
    this.ircReconnecting = true
    this.reconnectWithBackoff('irc', () => this.ircBackoff, (n) => { this.ircBackoff = n }, () => this.connectIrc())
  }

  // dispatch one message now (helix with IRC fallback), debiting the rate buckets.
  // returns false ONLY when an irc-only send hit a closed socket (so the caller can requeue
  // instead of dropping the line — the trivia-round "went dead" bug). debits the bucket only
  // on a real send so a dropped+requeued message isn't double-counted.
  private async sendOne(channel: string, text: string, replyTo?: string): Promise<boolean> {
    const prefix = replyTo ? `@reply-parent-msg-id=${replyTo} ` : ''
    // remember what went out, so a drop-notice arriving moments later can name it
    const noteSent = () => this.lastSentByChannel.set(channel, { text, at: Date.now() })
    if (this.ircOnlyChannels.has(channel)) {
      const ok = this.ircSend(`${prefix}PRIVMSG #${channel} :${text}`)
      if (ok) { this.recordSend(channel); this.lastSendAt = Date.now(); noteSent() }
      return ok
    }
    const sent = await this.helixSend(channel, text, false, replyTo)
    if (sent) {
      this.recordSend(channel)
      this.lastSendAt = Date.now()
      noteSent()
      return true
    }
    // helix failed — fall back to IRC, but PROPAGATE the result. if the IRC socket is also
    // closed (a reconnect coinciding with a helix failure), report false so the pacer
    // requeues instead of dropping the line, and don't debit the bucket for a send that
    // never went out.
    log(`helix failed for #${channel}, falling back to IRC PRIVMSG${replyTo ? ' (threaded)' : ''}`)
    const fbOk = this.ircSend(`${prefix}PRIVMSG #${channel} :${text}`)
    if (fbOk) { this.recordSend(channel); this.lastSendAt = Date.now(); noteSent() }
    return fbOk
  }

  // drain the queue one message at a time, paced by SEND_GAP and the rate buckets.
  // re-arms itself while messages remain; only one timer is ever in flight.
  private kickPacer() {
    if (this.pacerTimer || this.draining || !this.ircReady || this.ircQueue.length === 0) return
    const head = this.ircQueue[0]
    // wait for whichever binds: the rate bucket (poll in 1s) or the inter-message gap.
    const wait = this.canSend(head.channel) ? Math.max(0, this.SEND_GAP - (Date.now() - this.lastSendAt)) : 1000
    this.pacerTimer = setTimeout(async () => {
      this.pacerTimer = null
      const next = this.ircQueue[0]
      if (!next) return
      // transport down (reconnect blip)? NEVER shift+drop the head — leave it queued. if the
      // socket is briefly closed but we're still marked ready, re-poll in 1s; if hard-unready,
      // the reconnect path re-kicks the pacer on rejoin and the drain resumes.
      if (!this.ircReady || (this.ircOnlyChannels.has(next.channel) && this.irc?.readyState !== WebSocket.OPEN)) {
        if (this.ircReady) this.pacerTimer = setTimeout(() => { this.pacerTimer = null; this.kickPacer() }, 1000)
        return
      }
      if (!this.canSend(next.channel)) { this.kickPacer(); return }
      this.ircQueue.shift()
      // hold the single-drain invariant across the async send: kickPacer() is guarded on
      // `draining`, so a concurrent say() queues its line but can't open a parallel drain.
      this.draining = true
      let ok: boolean
      try {
        ok = await this.sendOne(next.channel, next.text, next.replyTo)
      } finally {
        this.draining = false
      }
      if (!ok) {
        // both helix and IRC failed (e.g. token refresh window + socket mid-reconnect).
        // bump lastSendAt so SEND_GAP applies on the retry path, then re-arm with a fixed
        // 1s delay instead of looping back immediately — prevents ~930 POSTs/sec when
        // both transports are persistently down.
        const fails = (next.failCount ?? 0) + 1
        const MAX_SEND_FAILS = 8 // ~8s total at 1s cadence, then give up so a poison line drops
        if (fails >= MAX_SEND_FAILS) {
          log(`dropping undeliverable line after ${fails} failures (#${next.channel}): ${next.text.slice(0, 60)}`)
        } else {
          this.ircQueue.unshift({ ...next, failCount: fails })
          this.lastSendAt = Date.now()
          this.pacerTimer = setTimeout(() => { this.pacerTimer = null; this.kickPacer() }, 1000)
        }
        return
      }
      this.kickPacer()
    }, wait)
  }

  // privileged = we're vip/mod/broadcaster in this channel (our own channel = broadcaster).
  private isPrivileged(channel: string): boolean {
    return channel === this.config.botUsername.toLowerCase() || this.privilegedChannels.has(channel)
  }

  /** mod or broadcaster there, per the last USERSTATE — what moderator-scoped helix reads need. */
  isModIn(channel: string): boolean {
    const c = channel.toLowerCase()
    return c === this.config.botUsername.toLowerCase() || this.modChannels.has(c)
  }

  /** vip/mod/broadcaster there — the panel's "bot is mod" readout. */
  isPrivilegedIn(channel: string): boolean {
    return this.isPrivileged(channel.toLowerCase())
  }

  /** irc transport is up (joined and answering pings) — the panel's "chat link" dot. */
  isIrcReady(): boolean {
    return this.ircReady
  }

  /** this channel's send bucket right now — mod bucket (100/30s) when privileged there,
   * else the smaller user bucket (20/30s). the panel's "messages n/limit" readout. */
  sendBucketStatus(channel: string): { used: number; limit: number } {
    this.trimBuckets()
    return this.isPrivileged(channel.toLowerCase())
      ? { used: this.modSendTimes.length, limit: this.MOD_LIMIT }
      : { used: this.userSendTimes.length, limit: this.USER_LIMIT }
  }

  // twitch-side send drops (automod hold, dup, ratelimit, ban, suspension): log the line
  // it killed and tell listeners, so a feature that just announced something (a trivia
  // question) can find out chat never saw it. only fires with attribution — a drop with
  // no recent line of ours to pin it on is not something a listener can act on.
  private dropListeners = new Set<(d: { channel: string; reason: string; text: string }) => void>()
  onSendDropped(fn: (d: { channel: string; reason: string; text: string }) => void): () => void {
    this.dropListeners.add(fn)
    return () => this.dropListeners.delete(fn)
  }

  handleDropNotice(raw: string): void {
    const drop = raw.match(/^\[(msg_automod_held|msg_rejected\w*|msg_duplicate|msg_ratelimit|msg_banned|msg_channel_suspended)\] #(\S+):/)
    if (!drop) return
    const channel = drop[2].toLowerCase()
    this.lastDrop = { channel, reason: drop[1], at: Date.now() }
    const last = this.lastSentByChannel.get(drop[2]) ?? this.lastSentByChannel.get(channel)
    const age = last ? Date.now() - last.at : Infinity
    if (last && age < 15_000) {
      log(`send dropped by twitch (${drop[1]}) #${drop[2]} after ${age}ms: ${JSON.stringify(last.text.slice(0, 80))}`)
      for (const fn of this.dropListeners) {
        try { fn({ channel, reason: drop[1], text: last.text }) } catch (e) { log(`drop listener failed: ${e}`) }
      }
    } else log(`send dropped by twitch (${drop[1]}) #${drop[2]} — no recent line to attribute it to`)
  }

  /** the most recent twitch-side send drop for this channel, or null. */
  getLastDrop(channel: string): { at: number; reason: string } | null {
    return this.lastDrop && this.lastDrop.channel === channel.toLowerCase()
      ? { at: this.lastDrop.at, reason: this.lastDrop.reason }
      : null
  }

  private trimBuckets() {
    const cutoff = Date.now() - this.SEND_WINDOW
    while (this.modSendTimes.length > 0 && this.modSendTimes[0] < cutoff) this.modSendTimes.shift()
    while (this.userSendTimes.length > 0 && this.userSendTimes[0] < cutoff) this.userSendTimes.shift()
  }

  private canSend(channel: string): boolean {
    this.trimBuckets()
    if (this.modSendTimes.length >= this.MOD_LIMIT) return false
    // non-privileged channels are additionally bound by the smaller user bucket
    if (!this.isPrivileged(channel) && this.userSendTimes.length >= this.USER_LIMIT) return false
    return true
  }

  // record a send against the buckets it consumes from.
  private recordSend(channel: string) {
    const now = Date.now()
    this.modSendTimes.push(now)
    if (!this.isPrivileged(channel)) this.userSendTimes.push(now)
  }

  hasChannel(name: string): boolean {
    return this.config.channels.some((c) => c.name === name)
  }

  getChannels(): ChannelInfo[] {
    return this.config.channels
  }

  async joinChannel(channel: ChannelInfo) {
    if (this.config.channels.some((c) => c.name === channel.name)) return
    this.config.channels.push(channel)
    this.rebuildChannelMap()
    this.ircSend(`JOIN #${channel.name}`)
    if (this.sessionId) {
      try {
        await this.subscribe(channel.userId)
      } catch (e) {
        log(`subscribe error for ${channel.name}: ${e}`)
      }
    }
    log(`joined channel: ${channel.name}`)
  }

  leaveChannel(name: string) {
    this.config.channels = this.config.channels.filter((c) => c.name !== name)
    this.rebuildChannelMap()
    this.ircSend(`PART #${name}`)
    log(`left channel: ${name}`)
  }

  private async helixSend(channel: string, text: string, retried = false, replyTo?: string): Promise<boolean> {
    const broadcasterId = this._channelIdMap[channel]
    if (!broadcasterId) return false
    try {
      const body: Record<string, string> = {
        broadcaster_id: broadcasterId,
        sender_id: this.config.botUserId,
        message: text,
      }
      if (replyTo) body.reply_parent_message_id = replyTo
      const res = await fetchWithTimeout(`${HELIX_URL}/chat/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          'Client-Id': this.config.clientId,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      if (res.status === 401 && !retried && this.onAuthFailure) {
        log('helix send 401 — refreshing token and retrying')
        const newToken = await this.onAuthFailure()
        this.config.token = newToken
        return this.helixSend(channel, text, true, replyTo)
      }
      if (!res.ok) {
        const err = await res.text()
        log(`helix send failed (${channel}): ${res.status} ${err}`)
        return false
      }
      const data = (await res.json()) as HelixSendResponse
      if (!data.data?.[0]?.is_sent) {
        log(`helix send dropped (${channel}): ${data.data?.[0]?.drop_reason?.message ?? 'unknown'}`)
        return false
      }
      return true
    } catch (e) {
      log(`helix send error (${channel}): ${e}`)
      return false
    }
  }

  // returns the string actually put on the wire (after stripping + truncation) so a
  // caller that logs/echoes its own reply doesn't drift from what chat really saw.
  // the one place every outgoing line passes: lets index.ts honor per-chatter send rules
  // (ping opt-out) without each of the ~10 send paths remembering to
  private outgoing?: (channel: string, text: string, replyTo?: string) => { text: string; replyTo?: string }
  setOutgoingFilter(fn: (channel: string, text: string, replyTo?: string) => { text: string; replyTo?: string }) { this.outgoing = fn }

  async say(channel: string, text: string, replyTo?: string): Promise<string> {
    if (this.outgoing) {
      try { ({ text, replyTo } = this.outgoing(channel, text, replyTo)) } catch (e) { log(`outgoing filter failed: ${e}`) }
    }
    // strip leading command prefixes (/ . ! \) to prevent the bot timing itself out
    text = stripOutgoingCommands(text)
    // count by code points, not utf-16 units: twitch's ~500-char limit counts each
    // supplementary-plane glyph (fancy font, emoji) as one char. slicing the codepoint
    // array can never split a surrogate pair, so this is orphan-safe by construction.
    const cps = [...text]
    if (cps.length > 490) text = cps.slice(0, 487).join('') + '...'
    // every send goes through the single FIFO pacer — preserves order and guarantees
    // spacing, so no two replies can ever land in the same instant.
    if (this.ircQueue.length >= MAX_QUEUE) {
      // NEVER evict the head the pacer is holding through a reconnect — it can't be sent yet
      // but will once the socket recovers, and it's often a trivia reveal/win line; dropping
      // it silently kills the round (the wave-2 "round went dead" vanish, via this 2nd path).
      // when the head is held, shed the next-oldest instead so the held message survives.
      const head = this.ircQueue[0]
      const headHeld = head && (!this.ircReady ||
        (this.ircOnlyChannels.has(head.channel) && this.irc?.readyState !== WebSocket.OPEN))
      if (headHeld && this.ircQueue.length > 1) {
        log('queue full, dropping second-oldest (head held by pacer)')
        this.ircQueue.splice(1, 1)
      } else {
        log('queue full, dropping oldest')
        this.ircQueue.shift()
      }
    }
    this.ircQueue.push({ channel, text, replyTo })
    this.kickPacer()
    return text
  }
}

// --- Helix user data ---

export interface HelixUserData {
  id: string
  login: string
  display_name: string
  created_at: string
}

export async function getUserInfo(
  token: string,
  clientId: string,
  login: string,
): Promise<HelixUserData | null> {
  try {
    const res = await fetchWithTimeout(`${HELIX_URL}/users?login=${encodeURIComponent(login)}`, {
      headers: { Authorization: `Bearer ${token}`, 'Client-Id': clientId },
    })
    if (!res.ok) return null
    const data = await res.json() as { data: HelixUserData[] }
    return data.data[0] ?? null
  } catch {
    return null
  }
}

export async function getFollowage(
  token: string,
  clientId: string,
  userId: string,
  broadcasterId: string,
): Promise<string | null | undefined> {
  // null = not following (a 200 with no row); undefined = unreadable (missing scope, not a
  // mod there, network) — never cache that, or "not following" becomes a lie.
  try {
    const res = await fetchWithTimeout(
      `${HELIX_URL}/channels/followers?broadcaster_id=${broadcasterId}&user_id=${userId}`,
      { headers: { Authorization: `Bearer ${token}`, 'Client-Id': clientId } },
    )
    if (!res.ok) return undefined
    const data = await res.json() as { data: { followed_at: string }[] }
    return data.data[0]?.followed_at ?? null
  } catch {
    return undefined
  }
}

export async function getUserId(
  token: string,
  clientId: string,
  login: string,
  onAuthFailure?: AuthRefreshFn,
): Promise<string> {
  const res = await fetchWithTimeout(`${HELIX_URL}/users?login=${encodeURIComponent(login)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Client-Id': clientId,
    },
  })
  if (res.status === 401 && onAuthFailure) {
    log(`getUserId 401 for ${login}, refreshing token and retrying`)
    const newToken = await onAuthFailure()
    return getUserId(newToken, clientId, login, onAuthFailure)
  }
  if (!res.ok) throw new Error(`getUserId failed: ${res.status}`)
  const data = (await res.json()) as HelixUsersResponse
  const id = data.data[0]?.id
  if (!id) throw new Error(`user not found: ${login}`)
  return id
}
