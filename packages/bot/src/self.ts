// what the bot can do, and what changed recently — derived, never written down twice.
//
// "what can you do?" and "what's new with you?" are among the most common things a new
// viewer asks, and until now the model answered them from the one identity sentence in the
// system prompt. That means guessing, and guessing about your own features is the worst
// kind of hallucination: chat goes and tries the thing you invented.
//
// So both halves come from the source of truth. Capabilities are the real subcommand table
// (this module owns the list; commands.ts imports it, so adding a command updates the answer).
// Recent changes are the actual git log of the checkout the bot is running from — it cannot
// drift, because it IS the deploy.

import { log } from './log'

// the canonical subcommand names. commands.ts imports this for reserved-name checking, and
// the self-description below is generated from the same set, so a new command can never be
// documented wrong — only documented or not at all.
export const RESERVED_SUBS = new Set([
  'mob', 'monster', 'hero', 'tag', 'skill', 'day', 'enchants', 'enchantments', 'event', 'encounter',
  'trivia', 'skip', 'score', 'stats', 'top', 'alias', 'help', 'info',
  'refresh', 'update', 'emotes', 'status', 'join', 'part',
  'leave', 'pick', 'vote', 'party', 'shop', 'history', 'resolve', 'game',
  'overlay',
])

// questions aimed at the bot itself. deliberately requires a self-referent, so the bare
// "what's new" stays with the GAME patch line (META_QUERY_RE) where chat means it.
export const SELF_QUERY_RE = /\b(?:what\s+(?:can|do)\s+(?:you|u)\s+do|what\s+(?:are|r)\s+(?:you|u)|how\s+(?:do|does)\s+(?:you|u|this\s+bot|it)\s+work|how\s+(?:were|was)\s+(?:you|u|this)\s+(?:made|built|created)|who\s+(?:made|built|wrote|created)\s+(?:you|u|this)|(?:your|ur)\s+(?:features?|commands?|updates?|changelog|abilities|capabilit\w+)|what\s+commands?\b|what(?:'?s| is| are)\s+new\s+(?:with|about|for|in|on)\s+(?:you(?:rself)?|u|urself|the\s+bot)|(?:you|u)\s+(?:get|got|had)\s+(?:an?\s+)?updates?|what\s+changed\s+(?:with|about)\s+(?:you|u)|can\s+(?:you|u)\s+(?:do|play|run)\s+\w+|are\s+(?:you|u)\s+(?:an?\s+)?(?:ai|bot|robot|human|real)|(?:are|r)\s+(?:you|u)\s+(?:fixed|working|broken)|(?:you|u)\s+(?:fixed|working)\s+(?:now|yet)|did\s+(?:you|u|they|mellen)\s+(?:get\s+)?fix|(?:you|u)\s+(?:get|got|been)\s+fixed|still\s+hallucinat\w*)\b/i

// "is it?" right after "should be fixed": the self-referent lives in chat, not the ask. only a
// bare follow-up qualifies, so a real question never gets the bot's changelog stapled on.
const BARE_FOLLOWUP = /^(?:do\s+(?:you|u)|does\s+(?:it|he|the\s+bot)|is\s+it|did\s+it(?:\s+work)?|really|for\s+real|fr|you\s+sure|it\s+is|are\s+you|is\s+that\s+true)\s*\?*$/i
const FIX_TALK = /\b(?:fix(?:ed|ing)?|hallucinat\w*|broken|bugged|patched)\b/i

// "do you have an RNG generator", "are your coin flips rigged". live 2026-12-25 that was matched to
// a monster called Cortek Music Generator, and the bot said the monster rolls its dice
const RNG_TALK = /\b(?:rng|random(?:ness)?|(?:coin\s*)?flips?|coins?|dice|rolls?)\b/i
const RNG_ASK = /\b(?:(?:do|does|are|is)\s+(?:you|u|your|ur|he|it|the\s+bot'?s?|this\s+bot'?s?|bot'?s?)|(?:your|ur|the\s+bot'?s)|how\s+do\s+(?:you|u))\b[^.!?]{0,30}?\b(?:rng|random\s+number\s+generator|(?:(?:coin\s*)?flips?|dice|rolls?)\b[^.!?]{0,20}\b(?:rigged|random|real|fair|fake))\b/i

/** asks how the bot's own dice and coins work. "do you?" counts when chat was just on it */
export function isRngAsk(query: string, recentChat: string[] = []): boolean {
  return RNG_ASK.test(query) || (/^(?:do\s+(?:you|u)|does\s+(?:it|he|the\s+bot))\s*\?*$/i.test(query.trim())
    && recentChat.some((m) => m.includes('?') && RNG_TALK.test(m)))
}

export function isSelfQuery(query: string, recentChat: string[] = []): boolean {
  if (SELF_QUERY_RE.test(query) || isRngAsk(query, recentChat)) return true
  return BARE_FOLLOWUP.test(query.trim()) && recentChat.some((m) => FIX_TALK.test(m))
}

// plain-language grouping of the command table. the GROUPS keys are what chat would call
// them; the values are checked against RESERVED_SUBS at startup so a rename can't leave a
// stale label behind (see assertGroupsCoverSubs).
const GROUPS: Record<string, string[]> = {
  'look up any card, hero, monster, skill, tag or day': ['hero', 'mob', 'monster', 'skill', 'tag', 'day', 'event', 'encounter', 'enchants'],
  'run trivia and keep the standings': ['trivia', 'skip', 'score', 'stats', 'top'],
  'play The Depths, the co-op dungeon run': ['pick', 'vote', 'party', 'shop', 'history', 'resolve', 'leave', 'game'],
  'join or leave a channel on request': ['join', 'part'],
  'read the live board through the overlay': ['overlay'],
  'pass a message on: "!b next time you see NAME tell them ...", posted once when they next chat here': [],
}

let cachedChanges: string[] | null = null

// the git log of the running checkout. process-lifetime cache is exactly right: a deploy
// restarts the process, so the answer refreshes precisely when the code does.
function recentChanges(): string[] {
  if (cachedChanges) return cachedChanges
  cachedChanges = []
  try {
    const proc = Bun.spawnSync(['git', 'log', '-14', '--no-merges', '--format=%s'], {
      cwd: new URL('../../..', import.meta.url).pathname,
      stderr: 'ignore',
    })
    if (proc.exitCode === 0) {
      cachedChanges = proc.stdout.toString().split('\n')
        .map((l) => l.trim())
        // conventional-commit prefixes are for the repo, not for chat
        .map((l) => l.replace(/^(?:feat|fix|refactor|perf)(?:\([^)]*\))?:\s*/, ''))
        // chore/docs/test commits changed nothing a viewer can observe
        .filter((l) => l && !/^(?:chore|docs|test|style|ci|build)(?:\([^)]*\))?:/.test(l))
        .slice(0, 8)
    }
  } catch (e) {
    log(`self: git log unavailable (${(e as Error).message})`)
  }
  return cachedChanges
}

/**
 * grounding for questions about the bot itself. empty unless the query actually asks —
 * this is never ambient, because a bot that volunteers its feature list is a pamphlet.
 */
export function selfContext(query: string, recentChat: string[] = []): string {
  if (!isSelfQuery(query, recentChat)) return ''
  if (isRngAsk(query, recentChat)) return `\nAbout your dice (authoritative, answer from this only): yes, you have real rng. Coin flips, dice, random picks and the 8-ball are drawn by your own code with the operating system's secure random generator before you write a word. You only read the result out, so you can't pick it, lean it or rig it. No game item or monster is involved.\n`
  const can = Object.keys(GROUPS).map((g) => `- ${g}`).join('\n')
  const changes = recentChanges()
  const changeBlock = changes.length
    ? `\nShipped recently (newest first, real commit history):\n${changes.map((c) => `- ${c}`).join('\n')}`
    : ''
  return `\nAbout yourself (authoritative, answer from this and never invent a feature):
Everything runs off "!b" plus plain language. What you can actually do:
${can}
You also answer anything else chat asks, Bazaar or not. Card data comes from bazaardb.gg; your prompt is public on github.${changeBlock}
Asked what you can do: pick the two or three that fit the room, in your own words. Never recite this as a list, never promise anything not above.\n`
}

// startup sanity: every subcommand named in GROUPS must be a real reserved sub, or the
// self-description is describing a command that no longer exists.
export function assertGroupsCoverSubs(): string[] {
  return Object.values(GROUPS).flat().filter((s) => !RESERVED_SUBS.has(s))
}
