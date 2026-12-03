// nightly: describe the emotes chat started typing since the last glossary pass. a new 7TV add
// (or bttv / sub emote) lands with no entry, and an emote without one is invisible to the bot —
// never spotlighted, never explained when a chatter uses it. bounded and usage-first: only
// emotes chat actually typed in the last 30 days, most-used first, at most NIGHTLY_CAP a night.
// (the feb 2026 startup describer did every emote at once and ate the whole rate limit — this
// is the shape that can't.)
import { log } from './log'
import { getChatterLines } from './db'
import { BOT_LOGINS } from './hslogs'
import { getAccessToken } from './auth'
import type { EmoteData } from './emotes'
import { from7tv, fetchBttv, fetchTwitch, mergeSources } from './emote-sources'
import { loadDescriptionCache, getDescriptions, emoteUsage, describeEmotes, type DescribeItem } from './emote-describe'

const NIGHTLY_CAP = 25
const USAGE_DAYS = 30

export interface ChannelEmotes {
  name: string
  userId: string
  sevenTv: EmoteData[]
}

/** every emote #channel's chat can type with no glossary entry, with how chat used it */
export async function missingEmotes(ch: ChannelEmotes, globals: EmoteData[], token: string, clientId: string): Promise<DescribeItem[]> {
  const [bttv, twitch] = await Promise.all([fetchBttv(ch.userId), fetchTwitch(ch.userId, token, clientId)])
  const sources = mergeSources(ch.sevenTv.map(from7tv), globals.map(from7tv), bttv, twitch)
  const descriptions = getDescriptions()
  const missing = sources.filter((s) => !descriptions[s.name]?.desc)
  if (missing.length === 0) return []
  const usage = emoteUsage(getChatterLines(ch.name, USAGE_DAYS, [process.env.TWITCH_USERNAME ?? '', ...BOT_LOGINS]), missing.map((m) => m.name))
  return missing.map((m) => ({ ...m, usage: usage.get(m.name) }))
}

export async function describeNewEmotes(channels: ChannelEmotes[], globals: EmoteData[]): Promise<void> {
  // the describe script may have rewritten the file since startup — start from disk
  await loadDescriptionCache()
  const token = getAccessToken()
  const clientId = process.env.TWITCH_CLIENT_ID ?? ''
  const queued: { channel: string; item: DescribeItem }[] = []
  const seen = new Set<string>()
  for (const ch of channels) {
    for (const item of await missingEmotes(ch, globals, token, clientId)) {
      if ((item.usage?.count ?? 0) === 0 || seen.has(item.name)) continue
      seen.add(item.name)
      queued.push({ channel: ch.name, item })
    }
  }
  if (queued.length === 0) return
  queued.sort((a, b) => (b.item.usage?.count ?? 0) - (a.item.usage?.count ?? 0))
  const tonight = queued.slice(0, NIGHTLY_CAP)
  let described = 0
  for (const channel of new Set(tonight.map((q) => q.channel))) {
    const items = tonight.filter((q) => q.channel === channel).map((q) => q.item)
    const r = await describeEmotes(items, { channel })
    described += r.described.length
    if (r.failed.length) log(`emote catch-up: #${channel} could not describe ${r.failed.join(' ')}`)
  }
  log(`emote catch-up: described ${described} new emotes${queued.length > tonight.length ? `, ${queued.length - tonight.length} left for later nights` : ''}`)
}
