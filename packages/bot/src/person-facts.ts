// "two truths and a lie with mellen facts", "fun facts about dongblob": a game that needs TRUE
// things about a real chatter. with nothing about them in context the model made all three up
// ("added keyboard shortcuts to bazaardb.gg at 2am", "cried at a Jules reveal trailer"), and
// when told "stop making up things!" made up three more (live 2026-12-22). this hands it what
// the bot really knows — memo, facts, the chat record, their own lines — and the rule that
// nothing else about them may be said as true.
import { findReferencedUser } from './ai-query'
import { buildPersonDossier } from './person-dossier'
import type { HotExchange } from './ai-cache'
import type { RemoteHistory } from './hslogs-context'

const FACTS_GAME = /\b(?:(?:two|2)[ -]truths?|truths?[ -]and[ -]a[ -]lie|(?:fun |random |personal )?facts? (?:about|on|of)\b|\w+ facts?\b(?= *(?:#|game|round|quiz))|guess the lie|pick the lie)/i
// the bot's own game lines: "mellen fact #1: …", "two-truths-and-a-lie but with mellen facts"
const FACT_LINE = /\b@?(\w{3,25}) facts?(?: #\d|\b)/i
const NOT_A_NAME = /^(?:fun|random|personal|some|the|three|two|real|true|fake|more|any|these|those|with|about|lore)$/i

function subjectIn(text: string, channel: string): string | null {
  const m = FACT_LINE.exec(text)
  if (m && !NOT_A_NAME.test(m[1])) return m[1].toLowerCase()
  return findReferencedUser(text, channel)
}

/** the person a running facts game is about: named in the ask, or in the bot's last game line to this asker */
export function factsGameSubject(query: string, channel: string, hot: HotExchange[]): string | null {
  const last = hot.at(-1)?.response ?? ''
  const inGame = FACTS_GAME.test(last) || /\bfact #\d/i.test(last)
  if (!FACTS_GAME.test(query) && !inGame) return null
  return findReferencedUser(query, channel) ?? (inGame ? subjectIn(last, channel) : null)
}

/** context for a facts game: the real record, or the plain statement that there is none */
export function factsGameLine(query: string, channel: string, hot: HotExchange[], history?: RemoteHistory | null): string {
  const who = factsGameSubject(query, channel, hot)
  if (!who) return ''
  let dossier: string | null = null
  try { dossier = buildPersonDossier(who, channel, history) } catch {}
  const rule = `the ONLY true things you know about ${who}. a "truth" must come from here; never present anything else about a real person as fact, and a game's lie must be clearly made up`
  return dossier
    ? `\nFacts about ${who} (${rule}):\n${dossier}`
    : `\nFacts about ${who}: you have nothing real on them. say so and offer a game that doesn't need facts about them; never make facts up.`
}
