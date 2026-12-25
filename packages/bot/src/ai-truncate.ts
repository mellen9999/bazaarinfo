// repairing a reply the model didn't finish. pure + testable on purpose: this ran inline in
// doAiCall for a long time and a gap in it shipped 3.6% of live replies cut mid-word
// ("...kripp exploding kripp mid-t"), which nothing could regression-test.
//
// two ways a reply arrives broken: it ran past the char cap, or the API stopped it on
// max_tokens. the second is the one that used to slip — a fragment that happens to land
// UNDER the cap looked like a normal short reply and shipped verbatim.

// walk back to the last clean stopping point at or under `hardCap`.
// `cutShort` = the API stopped on max_tokens, i.e. the tail is a fragment, not a choice.
export function repairTruncation(text: string, hardCap: number, cutShort: boolean): string {
  let t = text
  // a reply that lands exactly on the token ceiling but still ends on a terminator finished
  // its thought — max_tokens is not proof of damage, so don't amputate a good last word.
  const endsClean = /[.!?…)\]"”]\s*$/.test(t)
  if (t.length > hardCap || (cutShort && !endsClean)) {
    const cut = t.slice(0, hardCap)
    // thresholds are a fraction of what we actually HAVE, not of the cap. for an over-cap
    // reply the two are identical (cut is exactly hardCap long), but a max_tokens fragment
    // is shorter than the cap, and measuring against the cap there demanded a break past
    // 40% of 150 chars in an 86-char reply — unreachable, so every fragment fell through to
    // blunt amputation and kept its dangling clause.
    const ref = cut.length
    // prefer sentence-ending breaks; only fall back to comma/clause if none exist.
    // a digit before the dot is a list label ("1. dooley 2. vanessa"), not a sentence end —
    // treating it as one walked "top picks: 1. dooley 2. vanessa 3" back to just "1. dooley".
    // ...and a title/abbreviation isn't one either — breaking at "Dr. " turned a cut-off
    // bee-movie bit into "bee movie's copyrighted, and even Dr.", worse than the fragment.
    const ABBREV = /\b(?:dr|mr|mrs|ms|st|vs|jr|sr|prof|inc|etc|approx|dept|fig|no)$/i
    let sentenceBreak = -1
    for (const m of cut.matchAll(/(?<!\d)[.!?] /g)) {
      if (m[0][0] === '.' && ABBREV.test(cut.slice(0, m.index))) continue
      sentenceBreak = m.index
    }
    if (sentenceBreak > ref * 0.4) {
      t = cut.slice(0, sentenceBreak + 1).trim()
    } else {
      const clauseBreak = Math.max(cut.lastIndexOf(' — '), cut.lastIndexOf(', '))
      if (clauseBreak > ref * 0.5) {
        t = cut.slice(0, clauseBreak).trim()
      } else if (cutShort || t.length > 480) {
        // only amputate mid-thought when the model was actually cut off, or we're over the
        // hard 480-char Twitch limit. a COMPLETE slightly-over-cap one-liner ("she's the best
        // take here") keeps its last words instead of being clipped to a fragment.
        // the \s+ is required: with no space to cut at there is no partial word to drop, and
        // eating the only word would turn a short reply into nothing.
        t = cut.replace(/\s+\S*$/, '').trim()
      }
    }
  }
  // fix orphan quotes created by truncation
  if ((t.match(/"/g) || []).length % 2 !== 0) {
    const last = t.lastIndexOf('"')
    const before = t.slice(0, last).trim()
    if (before.length > 10) t = before
  }
  // fix unclosed parens created by truncation
  const openParens = (t.match(/\(/g) || []).length
  const closeParens = (t.match(/\)/g) || []).length
  if (openParens > closeParens) {
    const lastOpen = t.lastIndexOf('(')
    const before = t.slice(0, lastOpen).trim()
    if (before.length > 10) {
      t = before
    } else {
      t = t.replace(/[,\s]*$/, '') + ')'
    }
  }
  // truncation can leave a dangling list label ("...2. foo 3") — drop the orphan
  // ordinal, but only when an earlier numbered item proves it was a real list.
  if (/\b\d+[.)]\s+\S/.test(t) && /(?:\n|\s)\d+[.):]?\s*$/.test(t)) {
    t = t.replace(/(?:\n|\s)+\d+[.):]?\s*$/, '').trim()
  }
  return t
}

// did repair leave something too small to be worth sending? a one-word stub is worse than a
// retry, and the caller already has a fragment-retry hint wired up for exactly this.
export function isStub(text: string): boolean {
  return text.trim().split(/\s+/).filter(Boolean).length < 3
}


// web-page chrome the model sometimes emits after (or instead of) its answer, with no search
// anywhere near the call: "2°C is 35.6°F Latest Anthropic says… Reading Time: 2 minutes",
// "…go outside for once Sadeg Latest Flash News Loading...", "yourself Latest", "…bestseller.
// Latest from Anthropic". a capital "Latest" glued on mid-sentence, loader text, read-time
// badges and log-style timestamps never belong in a chat reply.
const PAGE_CHROME = /(?<![.!?:]) Latest\b(?= [A-Z]|\s*$)|(?<=[.!?] )Latest from [A-Z]|\bLoading(?: \w+)?\.\.\.|\bExpand \((?:less|more)\)|\bReading Time: \d+ min|\b\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\b/
// a whole markdown document dumped after the reply ("…Crowge **4bytes\nDungeon Hunter … ## Table
// of Contents\n1. [Introduction](#introduction)", live 2026-12-22). a chat line has no headings
// and no in-page anchors; the document starts at the line break before them.
const DOC_DUMP = /(?:^|\s)#{2,6} \S|\]\(#[\w-]+\)/

// the reply with everything from the first piece of page chrome on cut away, or null when
// there was none. what's left may be a stub; the caller decides whether that's worth a retry.
export function cutPageChrome(text: string): string | null {
  const doc = DOC_DUMP.exec(text)
  if (doc) {
    const nl = text.indexOf('\n')
    const at = nl >= 0 && nl < doc.index ? nl : doc.index
    // a bold marker the dump opened on the reply's own line ("Crowge **4bytes") goes with it
    return text.slice(0, at).replace(/\s*\*\*\S*$/, '').trim()
  }
  const m = PAGE_CHROME.exec(text)
  if (!m) return null
  return text.slice(0, m.index).trim()
}

// words stapled through the whole reply: a vibe that swaps words in ("it's kripp unlucky deep
// kripp, Silver kripp sweats kripp 450HP kripp day 3 kripp") or a model stuck in a loop. one
// word 4+ times as a quarter of the reply, or two words repeated that make up 40% of it. a
// rhetorical triple ("still lounging, still unbothered, still getting licked") is one word 3x
// and stays legal; emotes (a LICK chant is a bit) and function words never count.
const FUNCTION_WORDS = new Set(['the', 'and', 'you', 'that', 'this', 'for', 'with', 'but', 'not', 'are', 'was', 'his', 'her', 'its', 'they', 'them', 'all', 'one', 'can', 'just', 'has', 'have', 'who', 'what'])
export function isWordSalad(text: string, isEmote: (w: string) => boolean = () => false): boolean {
  const words = text.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean)
  if (words.length < 10) return false
  const counts = new Map<string, number>()
  for (const w of words) {
    if (isEmote(w)) continue
    const k = w.toLowerCase()
    if (k.length < 3 || FUNCTION_WORDS.has(k)) continue
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const repeats = [...counts.values()].filter((n) => n >= 2).sort((a, b) => b - a)
  if (repeats[0] >= 4 && repeats[0] / words.length >= 0.25) return true
  return repeats.length >= 2 && repeats.reduce((a, b) => a + b, 0) / words.length >= 0.4
}

// the model's notes to itself before the real answer, both shipped: "subbed vegan mascarpone,
// aquafaba … - solid swap list, no need to dig further. subbed cashew or coconut cream for
// mascarpone …" (live 2026-12-22, after a web search). everything through the note is the
// draft; the answer after it stands alone. null when there's no note or nothing after it.
const DRAFT_NOTE = /^[\s\S]{0,500}?\bno need to (?:dig|search|look|check|keep (?:digging|searching|looking))(?: any)?(?: further| more| deeper| again)?\b[^.!?]*[.!?]\s+(?=\S)/i
// more of the same, each one shipped in dec 2026 in front of a real answer
const PRELUDES = [
  /^\s*(?:i(?:'ve| have)?\s+)?got\s+(?:what|all|everything)\s+i\s+need(?:ed)?\b[^.!?—–]*?(?:[.!?—–]+|\s-)\s+/i, // "Got what I need from the first search. …"
  /^\s*this is an? (?:\w+ )?(?:death|tragedy|joke|question|fact|topic|claim)\b[^.!?]*\b(?:treat|handle|keep|answer|play|punchline)\b[^.!?]*[.!?]\s+/i, // "This is a real death - treat it straight, no punchline about it. …"
  /^\s*i know this\b[^.!?]*\bwithout (?:needing|having) to\b[^.!?]*[.!?]\s+/i, // "I know this one cold without needing to verify further …"
  /^\s*based on what i(?:'ve got| have| know| found)\s*[:,]\s*/i,
  /^[\s\S]{0,300}?\btime to (?:concede|own it|pivot)\b[^.!?]*[.!?]\s+/i, // "… Time to concede gracefully. …"
  /^[\s\S]{0,300}?\b(?:light|gentle|quick|small)\s+nudge\s+(?:toward|to)s?\b[^.!?:]*:\s+/i, // "… light nudge toward actual content: …"
]
export function cutDraftPrelude(text: string): string | null {
  const m = DRAFT_NOTE.exec(text) ?? PRELUDES.map((re) => re.exec(text)).find(Boolean)
  if (!m) return null
  const rest = text.slice(m[0].length).trim()
  return rest.split(/\s+/).length >= 4 ? rest : null
}

// a thought trailed off on purpose-looking dots after a word that can't end one: "Samantha's
// growth outpaces attachment and then just..." — chat asked "then just what?". the dots make
// it look finished to every max_tokens check, so it needs its own.
export function endsDangling(text: string): boolean {
  return /\b(?:and|but|or|then|just|so|because|until|which|that|the|a|an|to|of|with|into|like)\s*(?:\.{2,}|…)\s*$/i.test(text)
}
