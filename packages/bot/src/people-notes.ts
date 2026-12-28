// what the bot keeps about a person, held to that person's own words. the extractor and the
// memo writer are a small model: left alone they stored its own chatter ("The conversation
// only contains:"), bits the bot made up (a nickname nobody chose), and things said once,
// weeks ago, as if they were a habit. nothing is kept unless a line the chatter typed backs it.
// pure: no db, no model.

const STOP = new Set(('the is it in to an of for on at by and or but not with from that this what how why who when where can you your are was were '
  + 'has have had do does did will would could should may might must just about so if then than too very really also still some any all been being '
  + 'tell me think know get got his her him she he they them its my our im ive dont didnt cant wont isnt wasnt havent hasnt doesnt wouldnt couldnt shouldnt arent werent aint youre theyre hes shes thats whats theres because there their here now '
  + 'one out off over yes yeah nah').split(' '))
// words the note writer adds around the point; they back nothing on their own
const FILLER = new Set(('likes like liked love loves prefer prefers want wants wanted play plays played playing main mains ask asks asked asking says said say '
  + 'mention mentions mentioned talk talks joke jokes joking bit bits running run runs call called calls name named nickname preferred favorite favourite fav '
  + 'user chatter person someone thing things stuff often always usually sometimes once repeat repeats enjoys enjoy hates feels use uses using make makes '
  + 'currently own owns owned goes').split(' '))

const stem = (w: string) => w.length > 4 ? w.replace(/(?:ing|ies|ed|es|s|y)$/, '') : w.replace(/s$/, '')

/** the words of a text that carry its point, stemmed. scripts without spaces keep whole runs */
export function pointWords(text: string): string[] {
  const words = text.toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}_]+/u)
    .filter((w) => (w.length >= 3 || /\p{Script=Han}|\d/u.test(w)) && !STOP.has(w) && !FILLER.has(w))
  return [...new Set(words.map(stem))]
}

const same = (a: string, b: string) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)))

/** share of `claim`'s point words that appear in `source`; 0 when the claim has none */
export function overlap(claim: string, source: string | string[]): number {
  const want = pointWords(claim)
  if (!want.length) return 0
  const have = Array.isArray(source) ? source : pointWords(source)
  return want.filter((w) => have.some((h) => same(w, h))).length / want.length
}

// "call me bob one more time" is a complaint, not a preferred nickname
const GRIPE = /\bcall(?:ed|ing)? me\b.*\b(?:again|one more time|once more)\b|\b(?:stop|don'?t|do not|quit) call(?:ing)? me\b/i
// one line is never a habit
const HABIT = /\b(?:keeps?|always|repeatedly|often|constantly|frequently|every ?(?:day|time)|catch ?phrase|signature)\b/i

/** a note backed by the line it came from. a note of short words only ("goes by al") needs them all */
export function isGrounded(note: string, line: string): boolean {
  if (GRIPE.test(line) || (HABIT.test(note) && !HABIT.test(line))) return false
  if (pointWords(note).length) return overlap(note, line) >= 0.5
  const words = (t: string) => t.toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}_]+/u).filter((w) => w && !STOP.has(w) && !FILLER.has(w) && !/^(?:go|goes|by|i|a|as)$/.test(w))
  const want = words(note), have = new Set(words(line))
  return want.length > 0 && want.every((w) => have.has(w))
}

// the note writer talking about its own task instead of a person
const JUNK = /^(?:no output|the (?:conversation|exchange|message|chat|response|only|user|bot)\b|user(?: said)?:|bot(?: respon\w+)?:|bot responded|i'?ve analy[sz]ed|there (?:is|are)$|an? (?:user|bot|unnamed user)\b|an identity\/name|personal background|no identity|clear personal|direct self-id|could you clar)|\b(?:contains?|references|shows|lacks|mentioned are)(?: a question)?:?$|:$|^a conversation where\b|\(mentioned as\b|\(user asks bot\b|^"[^"]*" \($/i
export const isJunkNote = (note: string): boolean => JUNK.test(note.trim())

/** a memo's clauses, split on top-level , and ; */
export function memoClauses(memo: string): string[] {
  const out: string[] = []
  let depth = 0, quoted = false, start = 0
  for (let i = 0; i < memo.length; i++) {
    const c = memo[i]
    if (c === '"' || c === '“' || c === '”') quoted = !quoted
    else if (c === '(') depth++
    else if (c === ')') depth = Math.max(0, depth - 1)
    else if ((c === ',' || c === ';') && !depth && !quoted) { out.push(memo.slice(start, i)); start = i + 1 }
  }
  out.push(memo.slice(start))
  return out.map((c) => c.trim().replace(/^and\s+/i, '').replace(/[.\s]+$/, '')).filter(Boolean)
}

// a clause the model ran together: `repeats "a" and says "b"` is two claims
const NEXT_CLAIM = /\s+and\s+(?=(?:says?|repeats?|jokes?|asks?|plays?|mains?|likes?|calls?|hates?|writes?|talks?)\b)/i
// how someone feels today is not who they are: it goes stale in days, and it is theirs to bring up
const PASSING = /\b(?:sore|sick|ill|fever|flu|headache|migraines?|hurts?|sleepy|tired|exhausted|hungry|thirsty|drunk|hungover|sad|depress\w*|lonely|empty|bored|stressed|anxious|life difficult|right now|currently|today|tonight|waiting (?:for|on))\b/i
export const isPassing = (note: string): boolean => PASSING.test(note)
/** a move in a dice bit ("i chug a beer at the dragon. roll"), not a thing about the person */
export const isGameMove = (line: string): boolean => /\broll\s*[.!?]*$|\broll (?:a |the |for )?(?:d\d+|dice|initiative|damage)\b/i.test(line)

const EMOTE_TALK = /\b(?:emotes?|spams?|spamming|posts?|types?|reacts?|uses?)\b/i
/** an emote by its exact name that can't be mistaken for a word: "SmadgenotL", "KEKW", never "Bazaar" */
const emoteShaped = (w: string, isEmote: (w: string) => boolean) => /[a-z][A-Z]|^[A-Z]{4,}\d*$/.test(w) && isEmote(w)
const bareWord = (w: string) => w.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, '')
/** a typed line without emotes or invisible characters: "mad at the movie SmadgenotL" has no title in it */
export const withoutEmotes = (line: string, isEmote: (w: string) => boolean): string =>
  line.replace(/[\p{Cc}\p{Cf}\u{E0000}-\u{E0FFF}]/gu, ' ').split(/\s+/).filter((w) => w && !emoteShaped(bareWord(w), isEmote)).join(' ')
/** the note took an emote for a name or a title. a note about using the emote is fine */
export const emoteAsWord = (note: string, isEmote: (w: string) => boolean): boolean =>
  !EMOTE_TALK.test(note) && note.split(/\s+/).some((w) => emoteShaped(bareWord(w), isEmote))

/** lines that say the same thing count once; the "!b" in front of an ask is not part of it */
export function distinctLines(lines: string[]): string[] {
  const seen = new Map<string, string>()
  for (const l of lines) {
    const k = l.replace(/^\s*!\w+\s*/, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    if (k && !seen.has(k)) seen.set(k, k)
  }
  return [...seen.values()]
}

const HABIT_CLAUSE = /["“]|\b(?:repeats?|jokes?|says?|running|mentions?|brings? up|talks?)\b/i

export interface MemoProof { recent: string[]; all: string[]; denied?: string[]; objections?: string[]; isEmote?: (w: string) => boolean }

/** is this memo clause something they do? twice in their own lines, or at least in a recent one for a plain topic */
function shown(clause: string, recent: string[][], all: { text: string; words: string[] }[]): boolean {
  for (const m of clause.matchAll(/["“]([^"”]{2,100})["”]/g)) {
    const phrase = distinctLines([m[1]])[0]
    if (phrase && all.filter((l) => ` ${l.text} `.includes(` ${phrase} `)).length < 2) return false
  }
  const points = pointWords(clause)
  if (!points.length) return false
  const habit = HABIT_CLAUSE.test(clause) || HABIT.test(clause)
  const ok = points.filter((p) => all.filter((l) => l.words.some((w) => same(p, w))).length >= 2 || (!habit && recent.some((l) => l.some((w) => same(p, w)))))
  return ok.length / points.length >= 0.5
}

/** the memo without passing moods, emotes read as words, and anything they objected to. safe on any memo */
export function cleanMemo(memo: string, p: Pick<MemoProof, 'denied' | 'objections' | 'isEmote'>): string[] {
  return memoClauses(memo).flatMap((c) => c.split(NEXT_CLAIM)).map((c) => c.trim().replace(/[.,\s]+$/, '').replace(/,(["”])$/, '$1')).filter((c) => c
    && !isPassing(c)
    && !(p.isEmote && emoteAsWord(c, p.isEmote))
    && !(p.denied ?? []).some((d) => overlap(d, c) >= 0.5)
    && !(p.objections ?? []).some((o) => overlap(c, o) >= 0.5))
}

/** the memo with every clause cut that their own lines don't show */
export function groundMemo(memo: string, p: MemoProof): string {
  const all = distinctLines([...p.recent, ...p.all]).map((text) => ({ text, words: pointWords(text) }))
  const recent = distinctLines(p.recent).map(pointWords)
  return cleanMemo(memo, p).filter((c) => shown(c, recent, all)).join(', ')
}
