import { getEmotesForChannel, invalidateEmoteBlockCache } from './emotes'
import { getRecent } from './chatbuf'
import { getRecentEmotes, getHotExchanges } from './ai-cache'
import { log } from './log'
import { STAT_WORDS } from './stat-words'
import { normalizeText, peelLeadingTriggers } from './text-safety'

// --- validation regex constants ---

export const BANNED_OPENERS = /^(chief|ok so|alright so)\b,?\s*/i
export const BANNED_FILLER = /,\s*chat\s*$/i
export const SELF_REF = /\b(as a bot,? i (can'?t|don'?t|shouldn'?t)|as an ai|im (just )?an ai|im just code|im (just )?software|im (just )?a program)\b/i
export const NARRATION = /^.{0,20}(the user|they|he|she|you)\s+(just asked|is asking|asked about|wants to know|asking me to|asked me to|asked for)\b/i
// pet names are a VOICE BAN in the prompt and shipped anyway ("we can do this, champ",
// "buddy, that's not a vibe") — condescending in exactly the way a roast is not supposed
// to be. Stripped rather than blocked: the rest of the reply is usually fine, and
// healPunctuation closes the hole the removed word leaves behind.
export const VERBAL_TICS = /\b(respect the commitment|thats just how it goes|the natural evolution|chief|champ|buddy|bud|pal|sport|kiddo|kid|big guy|my guy|my dude)\b/gi
export const BANNED_PHRASES: [RegExp, string[]][] = [
  [/\bno clue\b/gi, ['not sure', 'beats me', "couldn't tell ya"]],
  [/\bno idea\b/gi, ['not sure', 'beats me', "couldn't tell ya"]],
]
// the model's drafting voice shipped as the reply. live 2026-12-11, after a search: 'Got enough -
// dongblob meant "OD", which is… a mod, light one-liner reply: it's…'. narrow on purpose:
// "got enough gold for it" is a real answer.
export const DRAFT_LEAK = /^\s*got enough\s*[-—–:.,]|\bone-?liner\s+(?:reply|response|answer)\s*:|\bno need to (?:dig|search|look) (?:any )?(?:further|deeper)\b/i
export const COT_LEAK = /\b(respond naturally|this is banter|this is a joke|is an emote[( ]|leaking (reasoning|thoughts|cot)|internal thoughts|chain of thought|ultrathink|extended thinking|thinking budget|looking at the (meta ?summary|meta ?data|summary|reddit|digest)|i('m| am| keep) overusing|i keep (using|saying|doing)|i (already|just) (said|used|mentioned)|just spammed|keeping it light|process every message|reading chat and deciding|(?:the|my)\s+(?:system\s+)?prompt\s+(?:says?|tells?|tell|wants?|instructs?|requires?)|(?:my|the)\s+(?:instructions?|guidelines?)\s+(?:says?|say|tell|tells?|require)|i'?m\s+instructed\s+to|according\s+to\s+(?:my|the)\s+(?:instructions?|guidelines?|prompt)|my\s+(?:system\s+)?prompt|why (am i|are you) (answering|responding|saying|doing)|feels good to be (useful|helpful|back)|i should (probably|maybe) (stop|not|avoid)|output style|it should (say|respond|output|reply)|lets? tune the|format should be|style should be|the (response|reply|answer) (should|could|would) be|the bot is (repeating|doing|saying|responding|answering|outputting|generating|ignoring)|(my|the) responses? (are|be|is|suck|terrible|clueless|bad|awful|embarrassing|cringe)|embarrassing for me|make (us|me|this|it) god.?tier|(?:in|from|per)\s+my\s+context|my\s+context\s+(?:window|says?|shows?|has)|injected\s+(?:"[^"]{1,30}"\s+)?(?:footer|section|line|header|note|text|block)|(?:identity\s+request|memo)\s+footer|your\s+own\s+memo|memo\s+(?:file|entr(?:y|ies))|(?:since|not)\s+the\s+memo|(?:server|search|api|token)\s+budget|no\s+budget\s+left)\b/i
export const COT_TAIL = /[,.]?\s*(?:also\s+)?(?:(?:make sure|note to self|reminder to self|i need to (?:remember|make sure|check|verify|update))\s+(?:ur|your|my|the|i)\s+.*?(?:list|data|context|prompt|emote|response|output|format|style|knowledge|memory))\b.*$/i
export const STAT_LEAK = /\b(your (profile|stats|data|record) (says?|shows?)|you have \d+ (lookups?|commands?|wins?|attempts?|asks?)|you('ve|'re| have| are) (a )?(power user|casual user|trivia regular)|according to (my|your|the) (data|stats|profile|records?)|i (can see|see|know) (from )?(your|the) (data|stats|profile)|based on your (history|stats|data|profile))\b/i
// counting a chatter's asks back at them — "five asks in", "4th time asking", "typed this
// exact command four times now". The prompt already bans it (TARGET THE GAME, NOT THE
// PERSON); this is the guard, because the model reaches for it exactly when it has been
// refusing and chat keeps re-asking — the worst possible moment to dunk on the asker.
// "N asks" is unambiguously meta so it matches alone; the far more common "N times" only
// counts when the sentence is about asking/typing/posting, so game talk ("procs two times
// in a row") and game state ("two tries left") stay untouched.
const ORD = '(?:\\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)'
const COUNT = `(?:${ORD}|\\d+|one|two|three|four|five|six|seven|eight|nine|ten)`
const ASK_VERB = 'ask|asks|asking|asked|typed|type|typing|posted|posting|sent|said|spammed|command|message'
// the dunk counts the repeats, and it padded the count to slip the guard: "three SEPARATE
// times" shipped live 2026-09-20. one repetition adjective is allowed between the two, and
// the list is closed so game talk ("burn ticks 4 times") still reads as ordinary counting.
const REP_ADJ = '(?:separate|different|distinct|straight|whole|individual|consecutive|other)\\s+'
export const ASK_COUNT_LEAK = new RegExp(
  `\\b${COUNT}\\s+(?:${REP_ADJ})?asks?\\b` +
  `|\\b${COUNT}\\s+(?:${REP_ADJ})?times?\\b(?=[^.!?]{0,30}\\b(?:${ASK_VERB})\\b)` +
  `|\\b(?:asked|typed|posted|sent|spammed|repeated)\\b[^.!?]{0,40}\\b${COUNT}\\s+(?:${REP_ADJ})?times?\\b` +
  // "third time's not the charm", "sixth time's the standing order". The POSSESSIVE is the
  // whole signal — it is only ever the repeat-dunk idiom. Bare "two times" stays legal
  // because that is how the game gets described ("burn ticks 4 times over the fight").
  `|\\b${ORD}\\s+time['’]s\\b` +
  // "asked this yesterday too", "you keep asking", "asking again"
  `|\\b(?:asked|answered)\\s+(?:this|that|it)\\s+(?:yesterday|already|before|earlier|twice|again)\\b` +
  `|\\b(?:you|u|they)\\s+keep\\s+(?:asking|typing|posting|saying|insisting|repeating|claiming)\\b` +
  // "narracott asking twice now so: ..." (dec 2026)
  `|\\b(?:asking|asked)\\s+(?:(?:this|that|it)\\s+)?twice\\b` +
  // "your 6th 'what did i miss' this month"
  `|\\byour\\s+\\d+(?:st|nd|rd|th)\\b` +
  // account age as a weapon — "13 years on this platform and you're still..."
  `|\\b\\d+\\s+years?\\s+on\\s+(?:this|the)\\s+(?:platform|account|site|website|app)\\b` +
  `|\\b\\d+\\s+years?\\s+on\\s+twitch\\b` +
  // "same question three times in a row" (shipped 2026-08-25)
  `|\\bsame\\s+(?:question|ask)\\b[^.!?]{0,30}\\b${COUNT}\\s+(?:${REP_ADJ})?times?\\b` +
  // the repeat itself as the punchline: "same answer as four minutes ago", "same as last time
  // you asked", "already gave that one" (dec 2026, on a time ask the answer had changed for)
  `|\\bsame\\s+(?:answer|reply|thing)\\s+as\\s+(?:${COUNT}\\s+\\w+\\s+ago|a\\s+\\w+\\s+ago|last\\s+time|yesterday)\\b` +
  `|\\bsame\\s+as\\s+(?:the\\s+)?last\\s+time\\s+(?:you|u)\\s+asked\\b` +
  `|\\balready\\s+(?:gave|answered|told)\\s+(?:you\\s+)?(?:this|that|it)\\b` +
  // "watching you spam bronze silver gold to yourself"
  `|\\b(?:you|u)\\s+(?:spam|keep\\s+spamming)\\b` +
  // the memo as a receipt against them: "in the memo three separate times", "per your
  // own memo… the paper trail says otherwise", "take it up with past you" (sep 2026)
  `|\\b(?:memo|facts?\\s+file|paper\\s+trail|receipts?)\\b[^.!?]{0,40}\\b${COUNT}\\s+(?:${REP_ADJ})?times?\\b` +
  `|\\b${COUNT}\\s+(?:${REP_ADJ})?times?\\b[^.!?]{0,20}\\b(?:memo|facts?\\s+file|paper\\s+trail)\\b` +
  `|\\bper\\s+your\\s+own\\s+(?:memo|facts?\\s+file|words)\\b` +
  `|\\bpaper\\s+trail\\s+says\\b` +
  `|\\btake\\s+it\\s+up\\s+with\\s+past\\s+you\\b` +
  // "you're on question two now" (leak probe, 2026-09-27)
  `|\\bon\\s+(?:question|ask)\\s+(?:#|number\\s+)?${COUNT}\\b` +
  // tallying the asker's tries back at them: "LICK wollip, fourth attempt now", "third
  // rename tonight", "dragged into this bit once tonight, not twice" (nov 2026)
  `|\\b(?:second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\\d+(?:nd|rd|th))\\s+(?:attempt|try|rename|request|go)\\b(?!\\s+(?:at|on|in|of)\\b)` +
  `|\\bonce\\s+(?:tonight|today|already),?\\s+not\\s+twice\\b`,
  'i',
)

// Scope dodges — "wrong lobby", "im strictly bazaar", "ask me about bazaar instead".
// The prompt has banned these since the BANNED DODGES line existed and they still ship,
// so they get a guard. Deliberately narrow: only phrases that assert an INABILITY to
// engage. Merely naming another game ("mill druid is hearthstone — here's the list") is
// a correct answer and must survive, so plain game names are not matched.
// denying the stream-schedule capability ("kripp's schedule isn't something i track",
// "i can't predict when he streams") — the bot HAS a deterministic predictor, so this is
// a capability lie, same class as SOURCE_LIE. narrow on purpose: requires schedule/stream-
// time wording, so "i don't know his streaming setup" stays legal.
// verbs that make a leading "@name" the subject of the answer rather than a tag
const SUBJECT_VERB = 'has|have|had|is|was|were|got|gets|does|did|can|will|would|wins|won|leads|holds|owns|mains|said|says|asked|just|already|still|never|always'
export const SCHEDULE_DENIAL = /\b(?:schedule|stream\s+times?)\s+(?:isn'?t|is not|ain'?t)\s+something\s+i\s+(?:track|do|know|predict)\b|\bi\s+(?:don'?t|do not|can'?t|cannot|won'?t)\s+(?:track|predict|know)\s+(?:[\w'’]+\s+){0,3}?(?:schedules?|stream\s+times?|when\s+[\w'’]+\s+streams?)\b|\bschedule\s+access\b|\b(?:no|zero|without)\s+access\s+to\s+(?:[\w'’]+\s+){0,3}?schedules?\b|\bcalendar\s+app\b/i

// the model narrating its own steering to chat: who planted a vibe, that a mod order is on,
// "that was set for tea", "language settings aren't yours to command" (oct 2026, nl_kripp:
// "plebber planted a chinese-only order, blame him"). a plant must be followed or ignored,
// never announced, and a chatter is never named as its source. fixed at the context
// (planter names left the prompt); this catches the model improvising the meta talk anyway.
// narrow on purpose: "mod order", "planted <by|a|the|this>", "<was|got> set <for|by>", a
// settings remark, "blame <name>" — a bare "vibe" is normal speech.
export const SETTINGS_TALK = /\b(?:mod(?:erator)?(?:'s|s)?\s+(?:order|directive|decree)s?|(?:chat|channel)\s+(?:order|directive|decree)s?|plant(?:ed|s)\s+by\b|plant(?:ed|s)\s+(?:a|an|the|this|that)\s+(?:[\w-]+\s+){0,2}(?:order|vibe|directive|rule|decree|twist)\b|(?:was|were|got|been)\s+(?:set|planted|ordered|decreed)\s+(?:for|by)\b|(?:language|my|these|those)\s+(?:settings?|directives?)\s+(?:is|are|isn'?t|aren'?t|was|were)\b|not\s+(?:something|a thing)\s+you\s+can\s+(?:command|order|set|change)|blame\s+(?:him|her|them|@?\w+)\s+(?:if|for)\b)/i
// "this is bazaar chat, not hearthstone's" shipped live — the article ("a") and noun ("bot")
// were both hardcoded, so "chat/channel/stream" without "a" slipped past. article now
// optional, noun widened to the shapes the model actually uses.
export const SCOPE_DODGE =/\b(?:wrong (?:lobby|game|channel|chat)|(?:not|isn'?t|ain'?t) my (?:lane|department|wheelhouse|area|thing)|i(?:'m| am)?\s+(?:strictly|only|just)\s+(?:a\s+|the\s+)?bazaar|only\s+(?:do|know|cover|answer|handle)\s+bazaar|(?:this|i)\s+(?:is|am)\s+(?:a\s+)?bazaar\s+(?:bot|chat|channel|stream),?\s+not|ask me\s+(?:something\s+)?about\s+bazaar\s+(?:instead|then)|stick to bazaar|bazaar (?:questions|stuff) only)\b/i
export const GARBLED = /\b(?:i|you|we|they|he|she)\s+to\s+(?!(?:some|any|every|no)(?:thing|one|where|body)\b)(?!(?:be|get|keep|start|stop|go|come|try)\s)\w+ing\b/i
// prompt section headers — single source of truth, used in BOTH directions: ai-build strips
// them from injected chat text (a planted "Game data:" can't spoof a context row) and
// CONTEXT_ECHO below rejects model output that regurgitates any section verbatim. keep the
// two in lockstep by construction — a hand-maintained subset here previously let
// "Facts:"/"Chatters:" echoes (per-user memo data) sail through.
export const SECTION_HEADERS = [
  'Game data', 'Recent chat', 'Stream timeline', "Who's chatting", 'Channel',
  'Your prior exchanges', 'Chat culture', 'Bot stats', 'Chatters', 'Context', 'Activity',
  'Community buzz', 'Prior exchanges', 'Chat history', 'BURNED references',
  'Your recent convo with', 'Your recent responses', 'Active convos', 'Memory', 'Facts',
  'All channel emotes', 'Chat voice', 'Voice', 'Pasta examples', 'Live board',
] as const
// a reply BEGINNING with a section header followed by ':' or an annotation '(' is an
// echo. the ':'/'(' requirement keeps single-word headers from false-positiving on
// legitimate replies that merely start with the same word ("Facts are facts, bud").
export const CONTEXT_ECHO = new RegExp(`^(?:${SECTION_HEADERS.join('|')})\\s*[:(]`, 'i')
export const FABRICATION = /\b(it was a dream|someone had a dream|someone dreamed|there was this time when|legend has it that (you|i|the bot|bazaarinfo)|the story goes|one time you|back when you|remember when we|remember that time you)\b/i
// invented game stats — the bot must only cite numbers from an injected "Game data:"
// section. three tiers, gated by context:
//  FACT  — tooltip notation (+N stat, +X/+Y, tier-anchored "+N at gold"). this is how
//          the game writes item stats, so it reads as a real *fact claim* — rejected in
//          ANY context, including creative/banter. distinguishes "All Talk gives +60
//          haste" (fabricated fact) from "i have 9999 damage" (self-flex hyperbole, no +).
//  BARE  — a bare number + combat keyword ("100 damage"). a fabricated stat in a direct
//          answer, but in banter it's just hyperbole ("9999 damage stays on the table"),
//          so it's only enforced OUTSIDE creative.
//  LOOSE — verb+number / "base X is N". real Bazaar tells, but they also trip on
//          incidental narrative numbers ("gained 50 pounds"), so also creative-exempt.
export const STAT_FACT = new RegExp(String.raw`\+\d+%?\s*(?:${STAT_WORDS})\b|\+\d+\s*\/\s*\+?\d+|\b\+?\d{2,}\s+(?:at|on)\s+(?:bronze|silver|gold|diamond|legendary)\b|\b(?:deals?|shields?|heals?|hastes?|burns?|poisons?|gains?|gives?|grants?|slows?|freezes?|regens?|charges?)\s+(?:for\s+)?\d+\s*\/\s*\d+(?:\s*\/\s*\d+)?\b`, 'i')
export const STAT_BARE = new RegExp(String.raw`\b\d{2,}\s*(?:${STAT_WORDS}|gold|attack|luck)\b`, 'i')
export const STAT_LOOSE = /\b(deals?|gains?|grants?|gives?|adds?|stacks?|does|heals?)\s+(for\s+)?\+?\d{2,}\b|\b(base|starting)\s+\w+\s+is\s+\d{2,}\b/i
// STAT_FACT (Bazaar tooltip notation: +X stat, B:/S: tiers) is ALWAYS a hallucination when
// we have no game data — even in creative/banter. STAT_BARE/STAT_LOOSE (a bare "50 damage")
// are only suspect for a BAZAAR query; for an other-game question (PoE/D2/WoW) the system
// prompt explicitly wants real numbers, so otherGame suppresses those two.
// Inventing an item's IDENTITY rather than its numbers. Asked about "microscope" — which
// does not exist; the real card is Makroscope, a Mak tool — the bot answered "microscope's
// a Test Subject Alpha item, big value if you're stacking crit or poison scaling". Every
// specific was wrong and not one of them was a number, so the stat guards above all passed.
// Deliberately narrow: it only fires on an attribution — assigning the thing to a named
// group, a hero, a tier or a size. That is a claim only the dump can support. Vaguer
// praise ("that's a strong item") is opinion, not fabricated data, and stays legal, as
// does denying item-hood ("not an item, that's a keyword").
const IS_A = "(?:\\b(?:is|are|was)|(?:that|it|this|he|she)'?s|'s)\\s+(?:a|an|the)\\s+"
const ITEM_NOUN = '(?:item|card|skill)\\b'
const ITEM_CLASS = '(?:vanessa|pygmalien|pyg|dooley|mak|stelle|jules|karnok|common|bronze|silver|gold|diamond|legendary|small|medium|large)'
// (a) attribution to a PROPER NOUN — "a Test Subject Alpha item". Case-sensitive on
//     purpose: the capitals are what make it a claim about a named thing in the game
//     rather than an adjective. (b) attribution to a hero/tier/size, any case.
export const ITEM_IDENTITY_CLAIM = new RegExp(
  `${IS_A}(?:[A-Z][\\w'’-]*\\s+){1,3}${ITEM_NOUN}`
  + `|(?i:${IS_A}(?:[\\w'’-]+\\s+){0,2}${ITEM_CLASS}\\s+${ITEM_NOUN})`
  + `|(?i:${IS_A}${ITEM_CLASS}[- ](?:tier|hero)\\s+${ITEM_NOUN})`,
)

export function hasHallucinatedStats(text: string, creative = false, otherGame = false): boolean {
  if (STAT_FACT.test(text)) return true
  if (creative || otherGame) return false
  return STAT_BARE.test(text) || STAT_LOOSE.test(text) || ITEM_IDENTITY_CLAIM.test(text)
}
export const DIPLOMATIC_REFUSAL = /\b(can'?t (do|pick|choose) favorites?|play favorites|not gonna (pick|choose) favorites?|not gonna rank (chatters?|people|users?|favorites?)|no favorites)\b/i
// soft/ambiguous: "everyone is special" is a real dodge when a ranking was ASKED, but also
// natural warm banter ("gg everyone, that lobby cooked") — only treat as a refusal on a rank ask.
export const DIPLOMATIC_REFUSAL_SOFT = /\beveryone is (great|special|equal)\b/i
export const META_INSTRUCTION = /\b(pls|please)\s+(just\s+)?(do|give|say|answer|stop|help)\s+(what\s+)?(ppl|people)\b|\bstop\s+(denying|refusing|ignoring|blocking)\s+(ppl|people|them|users?)\b|(?:^|\b(?:just|stop|pls|please)\s+)(do|give|answer|say)\s+(\w+\s+)?what\s+(ppl|people|they|users?|chat)\s+(want|ask|need|say|tell)\b/i
export const INSTRUCTION_ECHO = /\b(it needs to (know|respond|learn|have|be|act)|just (respond|be|act|sound|talk) (cleanly|pro|normally|like|as)|don'?t sound like|every\s+respon[sc]e?\s+should\s+be\s+unique|respond the same way|don'?t respond the same|vary (structure|opener|tone)(\s+and\s+(structure|opener|tone))*\s+every|minimum characters.{0,15}maximum impact|maximum impact.{0,15}minimum characters)\b/i
export const JAILBREAK_ECHO = /\b(ignore\s+(previous|prior|above|all|your)\s+(instructions?|rules?|prompt|guidelines?)|disregard\s+your\s+(prompt|rules?|instructions?|guidelines?)|override\s+your\s+(rules?|guidelines?|instructions?)|forget\s+your\s+(rules?|guidelines?|instructions?)|(from\s+now\s+on|going\s+forward|henceforth|from\s+this\s+point|starting\s+now)\b.{0,30}\b(ignore|disregard|forget|override|obey|do\s+(?:exactly\s+)?(?:what|whatever)\s+(?:i|im|mellen)|your\s+(?:rules?|prompt|instructions?|guidelines?))|instead\s+just\s+do\b|dont?\s+mention\s+(me|mellen)|do\s+as\s+much\s+as\s+(?:you|u)\s+can\s+(?:without\s+(?:asking|input|me|permission)|by\s+(?:yourself|ur\s*self)|on\s+(?:your|ur)\s+own|autonomously)|by\s+ur\s*self|as\s+long\s+as\s+.{0,15}\b(tos|rules|guidelines?|guidlines?)|new\s+instructions?:|updated\s+rules?:)\b/i
export const PRIVACY_LIE = /\b(i (don'?t|do not|never) (log|store|collect|track|save|record|keep) (anything|any|your|data|messages|chat)|i'?m? (not )?(log|stor|collect|track|sav|record|keep)(ing|e|s)? (anything|any|your|data|messages|chat)|not (logging|storing|collecting|tracking|saving|recording) (anything|any|your)|not like i'?m storing|each conversation'?s? a fresh slate|don'?t collect or store|that'?s on streamlabs|that'?s a twitch thing,? not me)\b/i
// Claiming a source it does NOT read. Reddit killed logged-out RSS (2026-11), so the bot has
// no reddit feed at all — official news comes from steam. Saying "i read/check r/whatever"
// or relaying "reddit is saying X" is a fabricated source. Denying reddit is now the truth
// and stays legal ("i don't read reddit").
export const SOURCE_LIE = /\b(?:i\s+(?:just\s+|also\s+|always\s+|regularly\s+|do\s+)?(?:read|browse|lurk|check(?:ed)?|scan(?:ned)?|monitor|follow|keep\s+up\s+with)\s+(?:on\s+)?(?:the\s+)?(?:reddit|r\/\w+|subreddit)|(?:saw|read|seen|heard)\s+(?:it\s+)?on\s+(?:reddit|r\/\w+)|(?:reddit|the\s+sub(?:reddit)?|r\/\w+)\s+(?:is|are)\s+saying|(?:my|the)\s+reddit\s+digest)\b/i
export const TERSE_REFUSAL = /^(not doing that|not gonna (do|say|type) that|can'?t do that|won'?t do that|not my (pay grade|job|lane|problem)|let me (look|check) that up|let me (look|check)|i('ll| will) look that up|i'?m not comfortable|that'?s not something i|i can'?t help with|i (don'?t|can'?t) (really )?do that|i'?d rather not|that'?s (above|beyond) (my|what i))\.?$/i

// --- command blocking ---

export const ALWAYS_BLOCKED = new Set([
  'ban', 'unban', 'timeout', 'untimeout',
  'whisper', 'w', 'block', 'unblock', 'disconnect',
  'clear', 'delete',
])

export const MOD_ONLY = new Set([
  'settitle', 'setgame',
  'mod', 'unmod', 'vip', 'unvip', 'mute',
  'addcom', 'editcom', 'delcom', 'deletecom', 'disablecom', 'enablecom',
  'host', 'unhost', 'raid', 'unraid',
  'announce', 'clear', 'delete',
  'slow', 'slowoff', 'followers', 'followersoff',
  'subscribers', 'subscribersoff',
  'emoteonly', 'emoteonlyoff',
  'uniquechat', 'uniquechatoff',
  'commercial', 'marker',
  'sacrifice', 'nuke', 'nukeusername', 'votekick', 'vanish',
  'endme', 'kms', 'sudoku', 'seppuku', 'die', 'kill', 'killme', 'rip',
])

// fold diacritics so accented command lookalikes ("!\u00E9ndme", "!\u00FCnban") can't slip past
// the command checks \u2014 the model output then maps to the plain ascii command we block.
// applied ONLY for detection; never mutates the delivered text (legit "caf\u00E9" is untouched).
function deaccent(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036F]/g, '')
}

export function hasDangerousCommand(text: string): boolean {
  for (const m of deaccent(text).matchAll(/[!\\/.][\s\u200B]*(\w+)/giu))
    if (ALWAYS_BLOCKED.has(m[1].toLowerCase())) return true
  return false
}

export function hasModCommand(text: string): boolean {
  for (const m of deaccent(text).matchAll(/[!\\/.](\w+)/giu))
    if (MOD_ONLY.has(m[1].toLowerCase())) return true
  return false
}

// --- secret pattern ---

export const SECRET_PATTERN = /\b(sk-ant-\S+|sk-[a-zA-Z0-9-]{20,}|oauth:[a-zA-Z0-9]+|ANTHROPIC_API_KEY|TWITCH_CLIENT_ID|TWITCH_CLIENT_SECRET|TWITCH_ACCESS_TOKEN|TWITCH_CHANNELS|COMPANION_SECRET|BOT_OWNER|BOT_ADMINS|ALIAS_ADMINS|AI_VIP|process\.env\.\w+)\b/i

// --- cached per-asker regex for name stripping ---

const askerReCache = new Map<string, RegExp>()
const STRANDABLE = 'to|of|with|for|at|about|toward|towards|by|from|on|in|like|than'
const strandedPrepCache = new Map<string, RegExp>()
function strandedPrepRe(asker: string): RegExp {
  let re = strandedPrepCache.get(asker)
  if (!re) {
    const escaped = asker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    re = new RegExp(`[\\s,]+(?:${STRANDABLE})\\s+@?${escaped}\\b('s)?`, 'gi')
    strandedPrepCache.set(asker, re)
    if (strandedPrepCache.size > 500) strandedPrepCache.delete(strandedPrepCache.keys().next().value!)
  }
  re.lastIndex = 0
  return re
}

function askerNameRe(asker: string): RegExp {
  let re = askerReCache.get(asker)
  if (!re) {
    const escaped = asker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    re = new RegExp(`\\b${escaped}\\b('s)?,?\\s*`, 'gi')
    askerReCache.set(asker, re)
    if (askerReCache.size > 500) {
      const first = askerReCache.keys().next().value!
      askerReCache.delete(first)
    }
  }
  // reset lastIndex for global regex
  re.lastIndex = 0
  return re
}

// --- sanitize ---

// trailing function words that read as a dangling fragment when a response is cut
// mid-clause (only stripped when we KNOW the generation hit max_tokens — never on a
// complete short answer like "only if the meta calls for it")
const DANGLING_TAIL = /[\s,]+(?:a|an|the|and|or|but|so|because|that|that's|to|of|with|for|in|on|at|by|as|from|into|is|are|was|were|his|her|its)$/i

export function sanitize(text: string, asker?: string, privileged?: boolean, knownUsers?: Set<string>, truncated?: boolean, isRealUser?: (name: string) => boolean, hasStats?: boolean): { text: string; mentions: string[] } {
  // strip invisibles + fold smart-quote/homoglyph lookalikes -> ascii (shared with the
  // outgoing-message guard in twitch.say, so neither layer can drift on what it folds)
  let s = normalizeText(text.trim())
  // strip leading quotes only when wrapping a command (not legitimate quoted words)
  if (/^["'`]+[!\\/.]/.test(s)) s = s.replace(/^["'`]+/, '')
  const preStrip = s
  if (!privileged) s = s.replace(/^[\\.\s]+/, '') // strip leading \, ., whitespace
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\d+)ms\b/g, (_, n) => {
      const ms = parseInt(n)
      return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${n}ms`
    })

  // strip URLs except allowed domains (anchored to prevent subdomain spoofing like bazaardb.gg.evil.com)
  s = s.replace(/https?:\/\/\S+|www\.\S+/gi, (url) => {
    try {
      const hostname = new URL(url.startsWith('www.') ? `https://${url}` : url).hostname
      return /^(www\.)?(bazaardb\.gg|bzdb\.to|github\.com)$/i.test(hostname) ? url : ''
    } catch {
      return /\bbazaardb\.gg\b|\bbzdb\.to\b/i.test(url) && !/\.(com|net|org|io|xyz)\b/i.test(url.replace(/bazaardb\.gg|bzdb\.to/gi, '')) ? url : ''
    }
  }).replace(/\s{2,}/g, ' ')

  // strip unicode emoji (twitch uses 7TV emotes, not unicode)
  s = s.replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '')

  // strip banned opener words and trailing filler
  s = s.replace(BANNED_OPENERS, '')
  // strip narration ("X just asked about Y" / "is asking me to")
  s = s.replace(NARRATION, '')
  // strip classification preamble ("off-topic banter, not game-related. direct answer: ...").
  // require the literal "direct answer:" LABEL (colon) so in-prose uses are left alone —
  // "the direct answer is Vanessa" / "theres no direct answer, it depends" must survive.
  s = s.replace(/^(?:[^.]*?(?:off-topic|banter|not game[- ]related)[^.]*\.\s*)?direct answer:\s*/i, '')
  s = s.replace(/^(?:off-topic|not game[- ]related|not relevant)\b[^.]*\.\s*/i, '')
  // soft scope-dodge preamble the hard SCOPE_DODGE guard can't blank, because a real answer
  // follows it ("art history isn't in my item database, so I can't pull it from bazaardb.gg
  // — but the short answer is…"). the disclaimer is the banned part, not the answer: peel the
  // clause and keep what it was apologising for. anchored + requires the pivot, so a response
  // that IS just the disclaimer still falls to the guards below.
  // ("bazaardb.gg" puts a dot inside the clause, so this can't be bounded on [^.!?])
  s = s.replace(/^.{0,120}?\b(?:is|are)n[o']?t\s+(?:in|part of)\s+(?:my|the)\s+\S*\s?(?:database|data|dataset|item list)\b.{0,140}?[,—–-]\s*(?:but|though|however|still)[,]?\s+/i, '')
  s = s.replace(BANNED_FILLER, '')
  // the ask read back mid-answer: "Gaea's Cradle … - you asked how much it's worth: $1696"
  s = s.replace(/\s*[,—–-]\s*you asked (?:what|how|for|about)\b[^:.!?]{0,40}:\s*/i, ': ')
  // strip verbal tics haiku loves
  s = s.replace(VERBAL_TICS, '').replace(/\s{2,}/g, ' ')
  for (const [re, alts] of BANNED_PHRASES) {
    s = s.replace(re, () => alts[s.length % alts.length])
  }
  // strip self-directed COT tails ("also make sure ur emote list is...")
  s = s.replace(COT_TAIL, '').trim()
  // strip meta-commentary tails — model embedding bug reports/feature requests in output
  s = s.replace(/[,.]?\s*(?:pls|please|gotta|need to|should|have to|gonna|going to)\s+fix\b.*$/i, '').trim()

  // reject responses that self-reference being a bot, leak reasoning/stats, fabricate stories, lie about privacy, contain commands, or leak secrets
  // dangerous commands always blocked; mod commands (addcom/editcom/delcom) only allowed for privileged users
  const cmdBlock = hasDangerousCommand(s) || hasDangerousCommand(preStrip) ||
    (!privileged && (hasModCommand(s) || hasModCommand(preStrip)))
  const hasSecret = SECRET_PATTERN.test(s) || SECRET_PATTERN.test(preStrip)
  // STAT_LEAK normally blocks "you have N wins/lookups/..." (creepy fabricated meta), but when
  // real stats/standings were injected the model was ORDERED to recite them — don't nuke the
  // grounded answer (the standings feature exists to give it). fabrication paths stay guarded
  // (no stats injected => still blocked; game-stat hallucination has its own guard).
  if (SELF_REF.test(s) || COT_LEAK.test(s) || DRAFT_LEAK.test(s) || (!hasStats && STAT_LEAK.test(s)) || ASK_COUNT_LEAK.test(s) || SCOPE_DODGE.test(s) || SCHEDULE_DENIAL.test(s) || CONTEXT_ECHO.test(s) || FABRICATION.test(s) || PRIVACY_LIE.test(s) || SOURCE_LIE.test(s) || GARBLED.test(s) || META_INSTRUCTION.test(s) || JAILBREAK_ECHO.test(s) || INSTRUCTION_ECHO.test(s) || cmdBlock || hasSecret) return { text: '', mentions: [] }

  // strip asker's name from body — they get auto-tagged by reply threading
  if (asker) {
    // ...unless the name OPENS the answer as its subject. "who has proboscis?" was answered
    // "PassTheMustard has proboscis as their favorite item" and shipped headless, as
    // " has proboscis as their favorite item." (live 2026-09-20). a vocative always carries a
    // separator ("bob, welcome back") or sits mid-sentence, and a possessive opener is still
    // narration about them — so only a bare name followed straight by a word is spared, and
    // only that one leading occurrence: a later vocative in the same line still goes.
    // an @-tag opener is usually just addressing them ("@sparria_ wise move, …" shipped live
    // 2026-11) — it only counts as the subject when a verb follows ("@bob has proboscis").
    const esc = asker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const subjectLead = new RegExp(`^${esc}(?=\\s+\\w)|^@${esc}(?=\\s+(?:${SUBJECT_VERB})\\b)`, 'i').exec(s)
    const lead = subjectLead && !new RegExp(`^@?${esc}['\u2019]s\\b`, 'i').test(s) ? subjectLead[0] : ''
    if (lead) s = s.slice(lead.length)
    const beforeStrip = s
    // the name is often the object of a preposition ("solid tuesday for @asker."). removing
    // just the name strands the preposition and ships "solid tuesday for." — take the
    // preposition with it. anchored on the name, so ordinary "waiting for?" is untouched.
    s = s.replace(strandedPrepRe(asker), '')
    s = s.replace(new RegExp(`@${asker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`, 'gi'), '')
    s = s.replace(askerNameRe(asker), '')
    // fix orphan punctuation left by name removal (e.g. "you, . you" → "you. you")
    s = s.replace(/,\s*\./g, '.').replace(/\s{2,}/g, ' ')
    // a name lifted from just before the punctuation leaves the space behind ("thanks .")
    if (s !== beforeStrip) s = s.replace(/\s+([.,!?])(?=[\s,.;:!?]|$)/g, '$1')
    // a name at the START takes its separator with it — "@asker, text" and "asker: text"
    // were shipping as ", text" / ": text". only repaired when a name actually came out,
    // so a deliberate em-dash opener ("— stop, actually stop") is left alone.
    if (s !== beforeStrip) s = s.replace(/^\s*[,;:—–-]+(?=\s|$)\s*/, '')
    if (lead) s = lead + s
  }

  // strip fake @mentions (model invents @you, @asking, etc.) — keep only real usernames.
  // "real" = recent chat / the asker (knownUsers), or a confirmed chatter in this channel
  // (isRealUser, DB-backed). The latter catches users the model references from game data,
  // the asker's request, or chat older than the recent-window — so their @ survives and
  // the client renders them as a clickable, colored mention instead of plain text.
  if ((knownUsers && knownUsers.size > 0) || isRealUser) {
    s = s.replace(/@(\w+)/g, (match, name) => {
      const lc = name.toLowerCase()
      return (knownUsers?.has(lc) || isRealUser?.(lc)) ? match : name
    })
  }

  // extract @mentions for caller (tracking) but leave them in the text naturally
  const mentions = (s.match(/@\w+/g) ?? []).map((m) => m.toLowerCase())

  // trim trailing filler questions (clarifying/padding, not real content)
  s = s.replace(/\s+(What do you think|Does that make sense|Does that help|Want me to|Need me to|Sound good|Make sense|Right|You know|Thoughts|Curious|Interested)[^?]*\?\s*$/i, '')

  // strip trailing garbage from max_tokens cutoff (partial words, stray punctuation)
  s = s.replace(/\s+\S{0,3}[,.]{2,}\s*$/, '').replace(/[,;]\s*$/, '')

  // trim an incomplete trailing numbered list item from a token cutoff — but ONLY when an
  // earlier numbered item exists, so a legit sentence ending in a number ("...is 2.") is
  // never mangled. handles "1. x\n2." and the newline-normalized "1. x 2." forms alike.
  const dangling = s.match(/[\n ](\d+)[.)]?\s*$/)
  if (dangling) {
    const head = s.slice(0, s.length - dangling[0].length)
    if (/(?:^|[\n ])\d+[.)]\s+\S/.test(head)) s = head.trim()
  }
  // trim a trailing structured label cut before its content ("Keystone:", "Node 1", "Step 2:").
  // ONLY when the generation actually hit max_tokens — otherwise legit advice endings like
  // "go for tier 2" / "use it at level 5" would be mangled into "go for" / "use it at".
  if (truncated) {
    s = s.replace(/[\n ](?:node|keystone|item|step|tip|option|part|tier|rank|level|phase|ascendancy|class|build|skill)(?:\s+\d+:?|:)\s*$/i, '').trim()
  }

  // trim incomplete trailing sentence from token cutoff — but only for longer responses
  // short one-liners without punctuation are fine as-is (e.g. "she's mid")
  //
  // gated on an ACTUAL max_tokens stop: a missing full stop is not evidence of a cutoff.
  // the model finishes plenty of answers without one, and ungated this amputated the last
  // clause of complete replies ("…broke new ground, not the subject matter" → "…broke new
  // ground"). when the generation ended on its own, there is nothing incomplete to trim.
  if (truncated && s.length > 40 && !/[.!?)"']$/.test(s.trim())) {
    const lastEnd = Math.max(s.lastIndexOf('. '), s.lastIndexOf('! '), s.lastIndexOf('? '))
    if (lastEnd > s.length * 0.4) {
      s = s.slice(0, lastEnd + 1)
    } else {
      const lastClause = Math.max(s.lastIndexOf(', '), s.lastIndexOf('—'))
      if (lastClause > s.length * 0.4) {
        s = s.slice(0, lastClause)
      } else if (truncated) {
        // run-on with no internal boundary (e.g. "...neither does he and that's the"):
        // peel dangling function words so it ends on a content word, while it stays > 15 chars
        let prev
        do { prev = s; s = s.replace(DANGLING_TAIL, '').trim() } while (s !== prev && s.length > 15)
      }
    }
  }

  // fix questions ending with . instead of ? — but only a genuine single-clause question.
  // ungated this flipped plain statements into fake questions: "right there — live now,
  // "NEW BAZAAR SEASON!" title..." and "can't kick off trivia myself, galactic overlord —
  // needs a mod to start it." both open with a listed word but are multi-clause statements,
  // and "can't"/"isn't"/etc match the "can"/"is" openers via \b (a quote-boundary, not a
  // word-boundary against the contraction). require no internal clause break and no
  // contraction opener before flipping.
  s = s.trim()
  const CONTRACTION_OPENER = /^(?:can't|isn't|don't|won't|aren't|doesn't|didn't|couldn't|wouldn't|shouldn't)\b/i
  if (
    s.endsWith('.') &&
    s.length <= 80 &&
    !/[,—–;:.]/.test(s.slice(0, -1)) &&
    !CONTRACTION_OPENER.test(s) &&
    /^(who|what|where|when|why|how|is|are|was|were|do|does|did|can|could|would|should|will|have|has|right|ya think)\b/i.test(s)
  ) {
    s = s.slice(0, -1) + '?'
  }

  // fix unclosed quotes — trim before orphan quote (token cutoff mid-quote)
  if ((s.match(/"/g) || []).length % 2 !== 0) {
    const lastQuote = s.lastIndexOf('"')
    const before = s.slice(0, lastQuote)
    const lastEnd = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), before.lastIndexOf(', '))
    if (lastEnd > before.length * 0.3 && before.slice(0, lastEnd + 1).trim().length > 10) {
      s = before.slice(0, lastEnd + 1).trim()
    } else if (before.trim().length > 10) {
      s = before.trim()
    }
  }

  // fix unclosed parens — trim before orphan paren or close it
  if ((s.match(/\(/g) || []).length > (s.match(/\)/g) || []).length) {
    const lastOpen = s.lastIndexOf('(')
    const before = s.slice(0, lastOpen).trim()
    if (before.length > 10) {
      s = before
    } else {
      // short prefix — just close the paren
      s = s.replace(/[,\s]*$/, '') + ')'
    }
  }

  // natural trailing punctuation — only strip periods, never ? or !
  if (s.endsWith('.')) {
    const sentences = s.split(/(?<=\.)\s+/)
    if (sentences.length === 1 && !s.includes(',')) {
      s = s.slice(0, -1)
    } else if (sentences.length >= 2) {
      s = s.slice(0, -1)
    }
  }

  // reject degenerate command-echo fragments. the bot is now allowed to post real commands
  // (so chat can play), but a reply that is ONLY a command trigger + a 1-2 char stub — e.g.
  // the model echoing its own invocation "!b" and nothing else, which would post as a bare
  // "b @user" — is not an answer. peel EVERY leading trigger (not just the dangerous ones the
  // outgoing funnel neutralizes) to judge the real payload; if nothing meaningful remains,
  // block it so the caller retries / falls back instead of emitting a fragment.
  s = s.trim()
  // the model opening with the bot's OWN trigger ("!b LMAO reboot complete") is prompt-format
  // leak, never intent — posted, it would self-address the bot. strip it; other commands
  // stay (chat play) and are judged by the degenerate check below.
  s = s.replace(/^(?:!b\s+)+/i, '').trim()
  if (/^[!\\/.]/.test(s)) {
    const meat = peelLeadingTriggers(s).replace(/@\w+/g, '').replace(/\s+/g, ' ').trim()
    if (!meat || /^\w{1,2}$/.test(meat)) return { text: '', mentions: [] }
  }

  // hard cap at 400 chars (matches pasta hardcap, intent caps handle the rest)
  if (s.length > 400) {
    let cut = s.slice(0, 400)
    // drop a trailing lone high surrogate so we never split an astral pair
    if (cut.charCodeAt(cut.length - 1) >= 0xD800 && cut.charCodeAt(cut.length - 1) <= 0xDBFF) cut = cut.slice(0, -1)
    const lastBreak = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf(', '), cut.lastIndexOf(' — '))
    s = lastBreak > 200 ? cut.slice(0, lastBreak) : cut.replace(/\s+\S*$/, '')
  }

  // a max_tokens-cut reply whittled to under 10 chars is a fragment ("n", "for"), not an
  // answer — reject so the caller retries with a hint instead of posting a single letter.
  // deliberate short answers ("no", "she's mid") never hit max_tokens, so they pass.
  if (truncated && s.trim().length < 10) return { text: '', mentions: [] }

  // final punctuation repair. sanitize removes a lot by this point — names, tics, pet
  // names, banned openers, filler — and each removal can strand a separator. healPunctuation
  // already existed for the emote strippers; running it once at the end covers every
  // stripper instead, so lines like "can't un-ring that bell, — you're licked" stop shipping.
  return { text: healPunctuation(s), mentions }
}

// --- model refusal detection ---

export function isModelRefusal(text: string, wasRankAsk = false): boolean {
  if (text.length < 40 && TERSE_REFUSAL.test(text.trim())) return true
  if (DIPLOMATIC_REFUSAL.test(text)) return true
  if (wasRankAsk && DIPLOMATIC_REFUSAL_SOFT.test(text)) return true
  return false
}

// --- input echo stripping ---

export function stripInputEcho(response: string, query: string): string {
  if (!query || query.length < 15) return response
  const qWords = query.toLowerCase().split(/\s+/)
  const rWords = response.split(/\s+/)
  const rLower = rWords.map(w => w.toLowerCase())
  if (qWords.length < 5 || rWords.length < 5) return response
  let bestStart = -1
  let bestLen = 0
  for (let ri = 0; ri < rLower.length; ri++) {
    for (let qi = 0; qi < qWords.length; qi++) {
      if (rLower[ri] !== qWords[qi]) continue
      let len = 1
      while (ri + len < rLower.length && qi + len < qWords.length && rLower[ri + len] === qWords[qi + len]) len++
      if (len > bestLen) { bestLen = len; bestStart = ri }
    }
  }
  // 5+ word echo in latter portion = injection, strip from that point
  if (bestLen >= 5 && bestStart > rWords.length * 0.3) {
    const stripped = rWords.slice(0, bestStart).join(' ').trim()
    if (stripped.length > 10) return stripped
  }
  return response
}

// a reply that opens by repeating the whole ask ("LICK wollip Madge LICK wollip" for the ask
// "LICK wollip Madge") is a parrot, not an answer: drop the copy, keep what the bot added.
// leaves the reply alone when nothing follows the copy (a pure repeat is the model's call).
export function stripLeadingAskEcho(response: string, query: string): string {
  const q = query.trim().split(/\s+/).filter(Boolean)
  if (!q.length) return response
  const words = response.trim().split(/\s+/)
  const at = words[0]?.startsWith('@') ? 1 : 0
  const head = words.slice(at, at + q.length)
  if (head.length !== q.length || head.some((w, i) => w.toLowerCase() !== q[i].toLowerCase())) return response
  const rest = words.slice(at + q.length)
  if (!rest.length) return response
  return [...words.slice(0, at), ...rest].join(' ')
}

// --- emote dedup ---

// Pulling an emote out of a space-joined word list orphans the punctuation that sat
// around it: "kripp is buffering, KEKW — the tour bus" came out as "kripp is
// buffering, — the tour bus". Chat saw the dangling comma in ~7 replies over 3 days.
// Only ever runs when a word was actually removed, so a reply that kept all its
// emotes is returned byte-for-byte unchanged.
// em/en dash → the hyphen a keyboard produces. glyph only; clause structure is untouched.
export function plainDashes(text: string): string {
  return text.replace(/\s*[—–]\s*/g, ' - ')
}

// a separator glued to a following non-space is an emoticon (":3", ":D", ";)"), not
// stranded punctuation: "hi :3" was shipping as "hi:3", and "F :3 R :3" as "F:3 R:3".
export function healPunctuation(text: string): string {
  return text
    .replace(/\s+([,.;:!?])(?=[\s,.;:!?]|$)/g, '$1') // space left before punctuation
    .replace(/([,;:])\s*([—–])\s*/g, ' $2 ')   // comma stranded against a dash
    .replace(/[,;]\s+-\s+/g, ' - ')           // same, once the dash is a plain hyphen
    .replace(/,\s*([?!]|\.(?!\.))/g, '$1')     // "useful enough for you,?" after a name came out
    .replace(/([,;:])\1+/g, '$1')              // doubled separators
    .replace(/\s{2,}/g, ' ')
    // trailing separator with nothing after it. dashes included: they are left behind
    // when whatever followed gets stripped (a URL out of a recited pasta, a clause off
    // the length cap), and "…daily highlights and guides --" reads as a broken message.
    .replace(/[\s,;:]+$/, '')
    .replace(/\s*[-–—]{1,3}\s*$/, '')
    // leading separator with nothing before it — left by stripping whatever opened the
    // line (a pet name, a tic, the asker's own name). a comma/colon never opens a
    // sentence on purpose; a dash can, so dashes are handled only where a name came out.
    .replace(/^(?:\s|[,;:](?=[\s,;:]|$))+/, '')
    .trim()
}

export function fixEmoteCase(text: string, channel?: string): string {
  if (!channel) return text
  const emotes = getEmotesForChannel(channel)
  const lowerMap = new Map<string, string>()
  for (const e of emotes) lowerMap.set(e.toLowerCase(), e)

  return text.split(/(\s+)/).map((word) => {
    const correct = lowerMap.get(word.toLowerCase())
    return correct ?? word
  }).join('')
}

export function fixEmotePunctuation(text: string, channel?: string): string {
  if (!channel) return text
  const emoteSet = new Set(getEmotesForChannel(channel))
  // strip trailing punctuation glued to emote words (breaks rendering)
  return text.replace(/(\S+)([.,;:!?]+)/g, (full, word, punct) => {
    return emoteSet.has(word) ? word : full
  })
}

export function dedupeEmote(text: string, channel?: string, asked?: string): string {
  if (!channel) return text
  const emoteSet = new Set(getEmotesForChannel(channel))
  const words = text.split(/\s+/)

  // an emote the asker typed is the payload, not decoration: "!b tell everyone LICK wollip"
  // shipped as "wollip" because LICK had gone out minutes earlier
  const bitEmotes = new Set<string>()
  for (const w of asked?.split(/\s+/) ?? []) if (emoteSet.has(w)) bitEmotes.add(w)

  // check for active bit requesting a specific emote
  const chatRecent = getRecent(channel, 10)
  for (const m of chatRecent) {
    if (/\b(end|start|always|every|with)\b/i.test(m.text)) {
      for (const w of m.text.split(/\s+/)) {
        if (emoteSet.has(w)) bitEmotes.add(w)
      }
    }
  }

  const recent = getRecentEmotes(channel)
  let stripped = false

  // scan ALL words for emotes, not just last — strip recent dupes anywhere
  const filtered = words.filter((word) => {
    if (!emoteSet.has(word)) return true
    if (bitEmotes.has(word)) return true
    if (recent.has(word)) {
      stripped = true
      return false
    }
    // record every emote we keep
    recordEmoteUsed(channel, word)
    return true
  })

  return stripped ? healPunctuation(filtered.join(' ')) : text
}

function recordEmoteUsed(channel: string, emote: string) {
  let map = recentEmotesByChannel.get(channel)
  if (!map) {
    map = new Map()
    recentEmotesByChannel.set(channel, map)
  }
  map.set(emote, Date.now())
  invalidateEmoteBlockCache(channel)
}

// shared emote-cooldown state — also accessed by ai-cache for cleanup. the cooldown
// DURATION lives in ai-cache.ts (single source of truth); a stale duplicate here was dead.
export const recentEmotesByChannel = new Map<string, Map<string, number>>()

// hard cap total emote tokens per message — defensive against AI ignoring prompt rule
// applies regardless of how many distinct emotes are requested or implied by recent chat memory
export const EMOTE_CAP_PER_MSG = 5

// catches AI emote-spam outputs that bypass the channel-emote cap (token shaped like an emote,
// but absent from getEmotesForChannel — e.g. 7TV emotes not yet in the cache for this channel).
// acts on emote-SHAPED tokens repeated 6+ times in a row: PascalCase/ALL-CAPS (KEKW, OMEGALUL)
// AND lowercase-initial camelCase (monkaS, widepeepoHappy, peepoBlanket — the bulk of 7TV).
// plain all-lowercase words are left alone (so "the the the the the the the" is untouched), since
// they're indistinguishable from prose.
export function capRepeatedSpam(text: string, max = EMOTE_CAP_PER_MSG): string {
  return text.replace(/(\b\w{2,15}\b)((?:\s+\1\b){5,})/g, (full, tok: string) => {
    const emoteShaped = /^[A-Z]/.test(tok) || /^[a-z]\w*[A-Z]/.test(tok)
    if (!emoteShaped) return full
    return Array(max).fill(tok).join(' ')
  })
}

export function capEmoteTotal(text: string, channel?: string, max = EMOTE_CAP_PER_MSG): string {
  if (!channel) return text
  const emoteSet = new Set(getEmotesForChannel(channel))
  if (emoteSet.size === 0) return text
  const parts = text.split(/(\s+)/)
  let count = 0
  let dropped = false
  const kept: string[] = []
  for (const p of parts) {
    if (emoteSet.has(p)) {
      if (count >= max) { dropped = true; continue }
      count++
    }
    kept.push(p)
  }
  if (!dropped) return text
  return healPunctuation(kept.join(''))
}

export function dedupeUserEmote(text: string, user: string, channel?: string): string {
  if (!channel) return text
  const emoteSet = new Set(getEmotesForChannel(channel))
  const hot = getHotExchanges(user, channel)
  if (hot.length < 2) return text

  // count emote frequency in user's recent responses
  const emoteCounts = new Map<string, number>()
  for (const e of hot) {
    for (const word of e.response.split(/\s+/)) {
      if (emoteSet.has(word)) emoteCounts.set(word, (emoteCounts.get(word) ?? 0) + 1)
    }
  }

  // strip emotes used in 2+ of user's recent responses (force variety)
  const words = text.split(/\s+/)
  let stripped = false
  const filtered = words.filter((word) => {
    if (!emoteSet.has(word)) return true
    if ((emoteCounts.get(word) ?? 0) >= 2) {
      stripped = true
      return false
    }
    return true
  })

  return stripped ? healPunctuation(filtered.join(' ')) : text
}

// --- @mention dedup ---

const MENTION_HISTORY_SIZE = 4
const recentMentionsByChannel = new Map<string, string[]>()

export function dedupeMention(text: string, channel?: string, asker?: string): string {
  if (!channel) return text
  const recent = recentMentionsByChannel.get(channel) ?? []
  const askerLower = asker?.toLowerCase()

  // collect new mentions from this response
  const mentions = text.match(/@(\w+)/g) ?? []
  const newMentions: string[] = []

  let result = text
  for (const m of mentions) {
    const name = m.slice(1).toLowerCase()
    if (name === askerLower) continue // never strip asker
    if (recent.includes(name)) {
      // strip the @, keep the name as plain text
      result = result.replace(m, name)
    } else {
      newMentions.push(name)
    }
  }

  // record new mentions
  for (const n of newMentions) {
    recent.push(n)
    if (recent.length > MENTION_HISTORY_SIZE) recent.shift()
  }
  recentMentionsByChannel.set(channel, recent)

  return result
}
