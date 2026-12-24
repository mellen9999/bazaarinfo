// does what chat typed name this Steam title? "l4d2" is Left 4 Dead 2, "gta 5" is Grand Theft
// Auto V, and "half life 3" is NOT "Half-Life: A Place in the West - Chapter 3", which is what
// Steam's own search answers with. pure.
const NUMERALS: Record<string, string> = {
  ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', two: '2', three: '3', four: '4', for: '4',
}
/** short forms Steam's search returns nothing for */
const SHORT: Record<string, string> = {
  tboi: 'the binding of isaac', rdr: 'red dead redemption', rdr2: 'red dead redemption 2', silksong: 'hollow knight silksong',
  bg3: "baldur's gate 3", poe2: 'path of exile 2', poe: 'path of exile', sts: 'slay the spire', sts2: 'slay the spire 2',
  ds3: 'dark souls iii', er: 'elden ring', kcd2: 'kingdom come deliverance ii', dbd: 'dead by daylight', d4: 'diablo iv',
}
// what may follow the typed name and still be that game: "cyberpunk 2077", "gta 5 enhanced". any
// other word is another game ("minecraft dungeons"), and so is a sequel's number
const SAME_GAME = /^(?:\d{3,}|enhanced|remastered|remake|definitive|complete|goty|legacy|edition|directors|cut|hd)$/
const EXTRAS = /\b(?:soundtrack|demo|artbook|playtest|toolkit|pack|mod|server|season pass|editor|dlc)\b/i

export const isShortForm = (t: string): boolean => t.toLowerCase().trim() in SHORT || /^(?=.*\d)(?=.*[a-z])[a-z\d]{3,6}$/i.test(t.trim())
/** "silksong" becomes the full title, unless chat already typed the rest of it ("hollow knight silksong") */
export const expandShort = (t: string): string => t.replace(/[a-z\d]+/gi, (w) => {
  const full = SHORT[w.toLowerCase()]
  const first = full?.split(/[^a-z\d]+/i)[0].toLowerCase()
  return !full || (first !== w.toLowerCase() && t.toLowerCase().split(/[^a-z\d]+/).includes(first)) ? w : full
})

const words = (s: string): string[] =>
  s.toLowerCase().normalize('NFKD').replace(/[\p{M}'’®™©]/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => NUMERALS[w] ?? w)

/** how many title words from `at` this typed word stands for: itself, or their initials ("l4d2") */
function spans(w: string, title: string[], at: number, loose: boolean): number {
  const t = title[at]
  if (t === undefined) return 0
  if (w === t || (loose && w.length >= 3 && !/\d/.test(w) && t.startsWith(w))) return 1
  let rest = w
  let n = 0
  while (rest && title[at + n] !== undefined) {
    const next = title[at + n]
    if (/^\d/.test(next)) {
      if (!rest.startsWith(next)) return 0
      rest = rest.slice(next.length)
    } else {
      if (rest[0] !== next[0]) return 0
      rest = rest.slice(1)
    }
    n++
  }
  return !rest && n >= 2 ? n : 0
}

/** 3 = the whole title, 2 = a whole part of it ("silksong", "witcher 3"), 1 = all but its year or edition (loose only), 0 = another title */
export function titleFit(typed: string, title: string, loose: boolean): 0 | 1 | 2 | 3 {
  const want = words(typed)
  if (!want.length) return 0
  const parts = title.split(/\s*(?::|\s[-–—]\s|\()\s*/).map(words).filter((p) => p.length)
  const all = parts.flat()
  const starts = new Set([0])
  const ends = new Set([all.length])
  parts.reduce((sum, p) => { starts.add(sum); ends.add(sum + p.length); return sum + p.length }, 0)
  for (const s of [...starts]) if (all[s] === 'the') starts.add(s + 1)
  let best: 0 | 1 | 2 | 3 = 0
  for (const typedWords of want[0] === 'the' && want.length > 1 ? [want, want.slice(1)] : [want]) {
    for (let s = 0; s < all.length; s++) {
      if (!starts.has(s) && !loose) continue
      let at = s
      for (const w of typedWords) {
        const n = spans(w, all, at, loose)
        if (!n) { at = -1; break }
        at += n
      }
      if (at < 0) continue
      const whole = at === all.length && (s === 0 || (s === 1 && all[0] === 'the'))
      const score = whole ? 3 : ends.has(at) ? 2 : loose && starts.has(s) && all.slice(at).every((w) => SAME_GAME.test(w)) ? 1 : 0
      if (score > best) best = score
    }
  }
  return best
}

/** the search result that is the title asked for. extras (soundtracks, demos, packs) only when asked for */
export function pickTitle<T extends { name: string }>(typed: string, items: T[], loose: boolean): T | null {
  let best: T | null = null
  let top = 0
  for (const i of items) {
    if (EXTRAS.test(i.name) && !EXTRAS.test(typed)) continue
    const fit = titleFit(typed, i.name, loose)
    if (fit > top) { best = i; top = fit }
  }
  return best
}
