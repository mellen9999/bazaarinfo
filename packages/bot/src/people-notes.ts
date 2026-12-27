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

/** the memo with every clause the chatter's own lines don't back, or that they have denied, cut out */
export function groundMemo(memo: string, lines: string[], denied: string[] = []): string {
  const have = [...new Set(lines.flatMap(pointWords))]
  return memoClauses(memo).filter((c) => overlap(c, have) >= 0.5 && !denied.some((d) => overlap(d, c) >= 0.5)).join(', ')
}
