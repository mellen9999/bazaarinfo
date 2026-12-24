// what the last looked-up answer in each chat was about, so "how much is that" right after it is
// looked up too, by name. chat lines are ai-referent.ts's job; this is for a "that" that means the
// bot's own reply. in memory only.
import { cleanLine, REFERENT_RE } from './ai-referent'

const TTL_MS = 5 * 60_000
const MAX_CHANNELS = 200
const MAX_WORDS = 9
type Subject = { /** its plain name, when a free source gave one */ name: string | null; ask: string; reply: string; at: number }
const last = new Map<string, Subject>()
// the last few looked-up replies per chat. the model sees its own lines without knowing they were
// looked up: asked about a build next, it "corrected" a true answer it had no memory of
const found = new Map<string, { reply: string; at: number }[]>()
const KEEP = 3
const FOUND_TTL_MS = 15 * 60_000
export const resetSubjects = () => { last.clear(); found.clear() }

const POINTER = /\b(?:that|it|this|these|those|they|them)\b(?:'s)?/i

export const pointsBack = (query: string): boolean => REFERENT_RE.test(query) && query.trim().split(/\s+/).length <= MAX_WORDS

export function noteSubject(channel: string, ask: string, reply: string, name: string | null): void {
  last.delete(channel)
  if (last.size >= MAX_CHANNELS) last.delete(last.keys().next().value!)
  last.set(channel, { name, ask: cleanLine(ask).replace(/"/g, "'"), reply: cleanLine(reply).replace(/"/g, "'"), at: Date.now() })
}
export const dropSubject = (channel: string): void => { last.delete(channel) }

/** the thing "that" means here, or null when the ask names its own subject or nothing was just looked up */
export function subjectOf(channel: string, query: string): Subject | null {
  const s = last.get(channel)
  return s && Date.now() - s.at < TTL_MS && pointsBack(query) ? s : null
}

/** "how much is that" + "Left 4 Dead 2" -> "how much is Left 4 Dead 2" */
export const nameSubject = (query: string, name: string): string => query.replace(POINTER, () => name)

export function noteLookedUp(channel: string, reply: string): void {
  const list = [...(found.get(channel) ?? []), { reply: cleanLine(reply).replace(/"/g, "'"), at: Date.now() }].slice(-KEEP)
  found.delete(channel)
  if (found.size >= MAX_CHANNELS) found.delete(found.keys().next().value!)
  found.set(channel, list)
}

/** the prompt line that lets a looked-up answer stand; '' when there was none lately */
export function lookedUpLine(channel: string): string {
  const recent = (found.get(channel) ?? []).filter((r) => Date.now() - r.at < FOUND_TTL_MS)
  if (!recent.length) return ''
  return `\nYou looked these up live minutes ago, so they are right even where you don't remember it (your memory is older): ${recent.map((r) => `"${r.reply}"`).join(' / ')}. Never correct, retract or bring them up unless [USER] asks about them.\n`
}
