// a chatter can ask the bot to stop pinging them ("Bro dont @ me", dec 2026: the bot said
// "no more pings" and then pinged him again — every reply was a twitch reply, which pings).
// once opted out their name goes out bare and replies to them are not threaded.
// self-service only, and one line undoes it.
import * as db from './db'

const PING = "(?:@|@'?(?:ing|s)|at|ping|pinging|tag|tagging|mention|mentioning)"
const OPT_OUT_RE = new RegExp(
  `\\b(?:don'?t|do not|stop|quit|not to|no need to)\\s+(?:ever\\s+)?${PING}\\s*me\\b` +
  `|\\bno more\\s+(?:pings|@s|tags|mentions)\\b` +
  `|\\bopt(?:ing)?[\\s-]*(?:me\\s+)?out\\b.*\\b(?:pings?|@s?|mentions?)\\b`,
  'i',
)
const OPT_IN_RE = new RegExp(`\\b(?:can|may|feel free to|go ahead and|pls|please|ok to)\\s+${PING}\\s*me\\b(?:\\s+again)?|\\b${PING}\\s*me\\s+again\\b|\\bpings?\\s+back\\s+on\\b`, 'i')

export const PING_OUT_LINE = 'got it, no more pings. your name goes out without the @. "ping me again" undoes it'
export const PING_IN_LINE = 'pings are back on'

export function isPingOptedOut(user: string): boolean {
  return db.pingOptedOutAmong([user]).length > 0
}

/** the reply when the ask is the asker opting out of / back into pings, else null */
export function handlePingOptOut(args: string, user: string): string | null {
  if (OPT_OUT_RE.test(args)) {
    db.setPingOptOut(user, true)
    return PING_OUT_LINE
  }
  if (OPT_IN_RE.test(args) && isPingOptedOut(user)) {
    db.setPingOptOut(user, false)
    return PING_IN_LINE
  }
  return null
}

/** "@name" → "name" for every opted-out name in an outgoing line */
export function unpingNames(text: string): string {
  const names = [...text.matchAll(/@(\w+)/g)].map((m) => m[1])
  if (names.length === 0) return text
  const out = new Set(db.pingOptedOutAmong(names))
  if (out.size === 0) return text
  return text.replace(/@(\w+)/g, (full, name: string) => out.has(name.toLowerCase()) ? name : full)
}
