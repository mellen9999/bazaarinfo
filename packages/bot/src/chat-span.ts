// the stretch of time a chat-history ask is about, as real start and end instants. "yesterday" is
// yesterday, not "yesterday and today"; "last night" and "2 days ago" used to mean nothing at all.
// days are eastern, the clock the bot already speaks in.
import { etClock, etDayIndex, etParts } from './et'
import { formatAge } from './ai-cache'

// epoch ms, inclusive. rolling = runs up to now ("this week")
export interface ChatSpan { from: number; to: number; label: string; rolling?: boolean }

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, 'a couple': 2, 'a couple of': 2, couple: 2, few: 3, 'a few': 3 }
const AGO = /\b(\d{1,3}|a couple(?: of)?|couple|a few|few|an?|one|two|three|four|five|six|seven|eight|nine|ten)\s+(minute|min|hour|hr|day|week|month|year)s?\s+(?:ago|back)\b/
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const ON_DAY = /\b(?:on|last|this past|from)\s+(sun|mon|tues|wednes|thurs|fri|satur)day\b/
// "on monday" can be the future: only a past-tense ask is about what was said
const PAST = /\b(?:said|say|saying|did|was|were|happen(?:ed)?|talk(?:ed|ing)?|asked|told|typed|wrote|logs?|chat(?:ted)?|quote|seen)\b/

/** epoch ms of `hour`:00 eastern on the day `back` days before `now` */
export function etAt(now: number, back: number, hour: number): number {
  const noon = now - etParts(now).hour * HOUR + 12 * HOUR - back * DAY // same or neighbouring hour across a clock change, always the right date
  const p = etParts(noon)
  const guess = noon - p.hour * HOUR - p.minute * 60_000 - (noon % 60_000) + hour * HOUR
  // a clock change inside the day moves the guess by an hour: put it back
  const got = etParts(guess).hour
  return guess + (((hour - got + 36) % 24) - 12) * HOUR
}
const dateOf = (t: number) => { const p = etParts(t); return `${p.year}-${String(p.month + 1).padStart(2, '0')}-${String(p.day).padStart(2, '0')}` }
export const etDate = dateOf
const day = (now: number, back: number, name?: string): ChatSpan => {
  const from = etAt(now, back, 0)
  return { from, to: Math.min(now, etAt(now, back - 1, 0) - 1000), label: `${name ? `${name}, ` : ''}${dateOf(from)}` }
}

export function parseChatSpan(query: string, now = Date.now()): ChatSpan | null {
  const q = query.toLowerCase()
  if (/\blast night\b/.test(q)) {
    const from = etAt(now, 1, 18)
    return { from, to: Math.min(now, etAt(now, 0, 6)), label: `last night, ${dateOf(from)}` }
  }
  if (/\bday before yesterday\b/.test(q)) return day(now, 2)
  if (/\byesterday\b/.test(q)) return day(now, 1, 'yesterday')
  const ago = AGO.exec(q)
  if (ago) {
    const n = /^\d/.test(ago[1]) ? +ago[1] : NUM[ago[1]]
    if (!n) return null
    const unit = ago[2]
    if (unit === 'day') return day(now, n, `${n} day${n > 1 ? 's' : ''} ago`)
    const [ms, half] = unit.startsWith('min') ? [60_000, 10 * 60_000] : unit.startsWith('h') ? [HOUR, Math.max(1, n * 0.4) * HOUR]
      : unit === 'week' ? [7 * DAY, 3.5 * DAY] : unit === 'month' ? [30 * DAY, 15 * DAY] : [365 * DAY, 60 * DAY]
    const mid = now - n * ms
    return { from: mid - half, to: Math.min(now, mid + half), label: `about ${n} ${unit}${n > 1 ? 's' : ''} ago, ${dateOf(mid)}` }
  }
  const wd = ON_DAY.exec(q)
  if (wd && PAST.test(q)) {
    const want = WEEKDAYS.findIndex((d) => d.startsWith(wd[1]))
    const back = ((((etDayIndex(now) + 4) % 7) - want + 7) % 7) || 7 // 1970-01-01 was a thursday
    return day(now, back, WEEKDAYS[want])
  }
  return null
}

const LAST_N = /\b(?:last|past)\s+(\d{1,3}|couple(?: of)?|few|two|three|four|five|six|seven|eight|nine|ten)\s+(hour|day|week|month)s\b/
/** a stretch that runs up to now: "today", "this week", "the last 3 days". "last week" reaches back
 *  over the week before too: chat means either, and every line shown carries its date */
export function parseRollingSpan(query: string, now = Date.now()): ChatSpan | null {
  const q = query.toLowerCase()
  const since = (from: number, label: string): ChatSpan => ({ from, to: now, label: `${label}, since ${dateOf(from)}`, rolling: true })
  // "today" at 1am et is still last evening's stream
  if (/\b(?:today|tonight|this (?:morning|afternoon|evening))\b/.test(q)) return since(etParts(now).hour < 6 ? etAt(now, 1, 18) : etAt(now, 0, 0), 'today')
  const n = LAST_N.exec(q)
  if (n) {
    const count = /^\d/.test(n[1]) ? +n[1] : NUM[n[1]]
    const unit = n[2] === 'hour' ? HOUR : n[2] === 'day' ? DAY : n[2] === 'week' ? 7 * DAY : 30 * DAY
    if (count) return since(now - count * unit, `last ${count} ${n[2]}s`)
  }
  if (/\b(?:this|past) week\b/.test(q)) return since(now - 7 * DAY, 'this week')
  if (/\blast week\b/.test(q)) return since(now - 14 * DAY, 'last week')
  if (/\b(?:this|past) month\b/.test(q)) return since(now - 30 * DAY, 'this month')
  if (/\blast month\b/.test(q)) return since(now - 60 * DAY, 'last month')
  return null
}

/** 'YYYY-MM-DD HH:MM:SS' utc, the shape chat rows carry */
export const rowTs = (t: number): string => new Date(t).toISOString().slice(0, 19).replace('T', ' ')

/** how old a chat line is and when it was typed: "21d ago, 2026-12-06" / "3h ago, 14:02 ET" */
export function stamp(createdAt: string, now: number): string {
  const t = Date.parse(createdAt.replace(' ', 'T') + 'Z')
  return `${formatAge(createdAt, now)}, ${now - t < DAY ? etClock(t) : dateOf(t)}`
}
