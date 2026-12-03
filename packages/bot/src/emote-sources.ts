// every emote a channel's chat can type, from every source, as one describable list: 7TV
// (channel + global — the only ones the bot posts), BTTV, and the channel's own twitch
// sub/follower emotes. feeds the emote glossary (emote-describe.ts). the live list the bot
// posts from stays 7TV-only (emotes.ts) — chatters see bttv/twitch ones, the bot can't send them.
import { log } from './log'
import type { EmoteData } from './emotes'

export type EmoteSrc = '7tv' | 'bttv' | 'twitch'

export interface EmoteSource {
  name: string
  src: EmoteSrc
  /** the biggest image the cdn has, gif when animated */
  url: string
  animated: boolean
  /** 7TV zero-width: draws on top of the emote before it */
  overlay: boolean
}

const TIMEOUT = 10_000

function validName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 64 && !/\s/.test(name)
}

// animated ones come as gif: frames can be pulled from it, and when they can't, the API still
// reads a gif's first frame (an animated webp it may refuse outright)
export function from7tv(e: EmoteData): EmoteSource {
  const id = encodeURIComponent(e.id)
  return {
    name: e.name,
    src: '7tv',
    url: `https://cdn.7tv.app/emote/${id}/4x.${e.animated ? 'gif' : 'webp'}`,
    animated: e.animated,
    overlay: e.overlay,
  }
}

async function getJson(url: string, headers?: Record<string, string>): Promise<any> {
  const where = url.replace(/\?.*$/, '')
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT) })
    // a channel with no bttv account is a 404 — normal, not worth a log line
    if (res.status === 404) return null
    if (!res.ok) { log(`emote-sources: ${res.status} from ${where}`); return null }
    return await res.json()
  } catch (e) {
    log(`emote-sources: ${where} failed: ${e instanceof Error ? e.message : e}`)
    return null
  }
}

export async function fetchBttv(twitchId: string): Promise<EmoteSource[]> {
  const d = await getJson(`https://api.betterttv.net/3/cached/users/twitch/${encodeURIComponent(twitchId)}`)
  const list: any[] = [...(d?.channelEmotes ?? []), ...(d?.sharedEmotes ?? [])]
  return list
    .filter((e) => validName(e?.code) && typeof e?.id === 'string')
    .map((e) => ({
      name: e.code,
      src: 'bttv' as const,
      url: `https://cdn.betterttv.net/emote/${encodeURIComponent(e.id)}/3x.${e.animated ? 'gif' : 'webp'}`,
      animated: e.animated === true,
      overlay: false,
    }))
}

/** the channel's own twitch emotes (sub tiers, follower). any user or app token reads them. */
export async function fetchTwitch(broadcasterId: string, token: string, clientId: string): Promise<EmoteSource[]> {
  if (!token || !clientId) return []
  const d = await getJson(
    `https://api.twitch.tv/helix/chat/emotes?broadcaster_id=${encodeURIComponent(broadcasterId)}`,
    { Authorization: `Bearer ${token}`, 'Client-Id': clientId },
  )
  const list: any[] = d?.data ?? []
  return list
    .filter((e) => validName(e?.name) && typeof e?.id === 'string')
    .map((e) => {
      const animated = Array.isArray(e.format) && e.format.includes('animated')
      return {
        name: e.name,
        src: 'twitch' as const,
        url: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(e.id)}/${animated ? 'animated' : 'static'}/dark/3.0`,
        animated,
        overlay: false,
      }
    })
}

/** one entry per name; an earlier list wins a name clash, so pass the postable 7TV lists first. */
export function mergeSources(...lists: EmoteSource[][]): EmoteSource[] {
  const byName = new Map<string, EmoteSource>()
  for (const list of lists) {
    for (const e of list) if (!byName.has(e.name)) byName.set(e.name, e)
  }
  return [...byName.values()]
}
