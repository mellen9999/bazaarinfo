// a reply that says one fact twice ("Left 4 Dead 2 is $9.99 on Steam. l4d2 is $9.99 on Steam",
// live 2026-12-24): a searched turn can come back as a draft and then the answer. the second
// telling goes. only a sentence wholly contained in another is a repeat, so nothing new is lost.
const FILLER = new Set("a an the is are was were be it its it's that that's this on in at of for to from by with and so just right now currently actually rn i my what based know".split(' '))
const words = (s: string): string[] => (s.toLowerCase().match(/\$?\d+(?:[.,]\d+)*%?|[\p{L}\p{N}][\p{L}\p{N}'’]*/gu) ?? []).map((w) => w.replace(/['’]s$/, ''))

/** a word is in the sentence as itself, or as initials of words in it ("l4d2" for "left 4 dead 2") */
function covers(sentence: string[], w: string): boolean {
  if (sentence.includes(w)) return true
  if (w.length < 3 || !/^[a-z\d]+$/.test(w)) return false
  return sentence.map((x) => (/^\d+$/.test(x) ? x : x[0])).join('').includes(w)
}

/** everything `b` says is already in `a` */
function restates(a: string, b: string): boolean {
  const all = words(a)
  const said = words(b).filter((w) => !FILLER.has(w))
  // names spelled out in b but short in a: "l4d2 is $9.99" then "Left 4 Dead 2 is $9.99"
  const spelled = new Set<number>()
  const initials = said.map((x) => (/^\d+$/.test(x) ? x : x[0]))
  for (const w of all) {
    if (w.length < 3 || !/^[a-z\d]+$/.test(w) || said.includes(w)) continue
    for (let i = 0; i < said.length; i++) {
      for (let j = i + 2; j <= said.length; j++) if (initials.slice(i, j).join('') === w) for (let k = i; k < j; k++) spelled.add(k)
    }
  }
  // short echoes are how chat talks ("no. no no", an emote twice); a fact has a number or some substance
  if (said.length < (said.some((w) => /\d/.test(w)) ? 3 : 5)) return false
  return said.every((w, i) => spelled.has(i) || covers(all, w))
}

/** the reply with any restated sentence dropped, or null when it repeats nothing */
export function dropRestated(text: string): string | null {
  const parts = text.split(/(?<=[.!?;])\s+|\s+[;|]\s+/).filter((p) => /[\p{L}\p{N}]/u.test(p))
  if (parts.length < 2) return null
  const keep = parts.filter((p, i) => !parts.some((q, j) => j !== i && restates(q, p) && (!restates(p, q) || j < i)))
  return keep.length && keep.length < parts.length ? keep.join(' ').replace(/[\s;,]+$/, '') : null
}
