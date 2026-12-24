// finding a Magic set's name inside what chat typed: "alliances force of will",
// "ragavan from modern horizons 2", "wasteland ema". pure; the list itself comes from mtg-api.ts.
export type MtgSet = { code: string; name: string; keys: string[] }
export type SetSplit = { set: MtgSet; rest: string }

export const norm = (s: string) => s.toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// what players call the oldest sets; every other name comes from scryfall
const NICKNAMES: Record<string, string[]> = {
  lea: ['alpha'], leb: ['beta'], '2ed': ['unlimited'], '3ed': ['revised'], '4ed': ['4th edition'], '5ed': ['5th edition'],
  '6ed': ['6th edition', 'sixth edition'], '7ed': ['7th edition'], '8ed': ['8th edition'], '9ed': ['9th edition'],
  '10e': ['10th edition'], sld: ['secret lair'],
}

/** scryfall's rows with the ways chat writes each name. "Kamigawa: Neon Dynasty" also answers to "neon dynasty", unless two sets would */
export function buildSets(rows: { code: string; name: string }[]): MtgSet[] {
  const full = new Set(rows.map((r) => norm(r.name)))
  const part = new Map<string, number>()
  const parts = (name: string) => (name.includes(':') ? name.split(':').map(norm).filter((p) => p.length >= 5 && !full.has(p)) : [])
  for (const r of rows) for (const p of parts(r.name)) part.set(p, (part.get(p) ?? 0) + 1)
  return rows.map((r) => ({
    code: r.code.toLowerCase(), name: r.name,
    keys: [norm(r.name), ...parts(r.name).filter((p) => part.get(p) === 1), ...(NICKNAMES[r.code.toLowerCase()] ?? [])].filter(Boolean),
  }))
}

/** edit distance, capped work: names are short */
export function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}

const same = (typed: string, key: string) => typed === key || `${typed}s` === key || typed === `${key}s`
const near = (typed: string, key: string) => key.length >= 7 && Math.abs(typed.length - key.length) <= 1 && distance(typed, key) === 1

/**
 * Every way to read `text` as a set plus a rest, the longest set name first. `loose` is the
 * second look, for a text that matched nothing as written: one typo in the set name, or a bare
 * set code at either end ("wasteland ema") — too eager to try first, since "all" and "one" are codes.
 */
export function splitSets(text: string, sets: MtgSet[], loose = false): SetSplit[] {
  const words = text.split(/\s+/).filter((w) => norm(w))
  const out: (SetSplit & { size: number })[] = []
  for (let i = 0; i < words.length; i++) {
    for (let j = words.length; j > i; j--) {
      const typed = norm(words.slice(i, j).join(' '))
      const edge = j - i === 1 && (i === 0 || j === words.length)
      for (const set of sets) {
        const hit = set.keys.some((k) => (loose ? near(typed, k) : same(typed, k)))
          || (edge && typed === set.code && (loose || /\d/.test(typed)))
        if (hit) out.push({ set, rest: [...words.slice(0, i), ...words.slice(j)].join(' '), size: typed.length })
      }
    }
  }
  return out.sort((a, b) => b.size - a.size).map(({ set, rest }) => ({ set, rest }))
}
