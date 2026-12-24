// a reply about live data may only carry numbers the lookup returned (or the asker typed). pure.
const NUM = /\d[\d,]*(?:\.\d+)?\s?(?:[km]\b)?/gi
const SCORE = /\b(\d{1,3})\s?(?:-|–|to)\s?(\d{1,3})\b/g

function value(s: string): number {
  const n = Number(s.replace(/[^\d.]/g, ''))
  return /k\s*$/i.test(s) ? n * 1e3 : /m\s*$/i.test(s) ? n * 1e6 : n
}
const numbers = (s: string): number[] => (s.match(NUM) ?? []).map(value).filter(Number.isFinite)

/** "3,141" may be said as "3141", "3.1k" or "about 3,100"; "$29.99" as "$30". never as anything further off */
function says(n: number, known: number): boolean {
  if (n === known || (Number.isInteger(n) && n === Math.round(known))) return true
  return known >= 100 && Math.abs(n - known) / known <= 0.05
}

/** numbers in the reply that nobody gave it. small counts ("one of 3 ways") are only checked as scores */
export function findLooseNumbers(reply: string, source: string, query: string): string[] {
  const known = [...numbers(source), ...numbers(query), new Date().getFullYear()]
  const out: string[] = []
  for (const m of reply.match(NUM) ?? []) {
    const n = value(m)
    if (n > 12 && !known.some((k) => says(n, k))) out.push(m.trim())
  }
  for (const m of reply.matchAll(/\$\s?(\d+(?:\.\d+)?)(?![\d,.]*\d)/g)) if (!known.some((k) => says(Number(m[1]), k))) out.push(m[0])
  const pairs = [...source.matchAll(SCORE)].flatMap((m) => [`${m[1]}-${m[2]}`, `${m[2]}-${m[1]}`])
  if (pairs.length) for (const m of reply.matchAll(SCORE)) if (!pairs.includes(`${m[1]}-${m[2]}`)) out.push(m[0])
  return [...new Set(out)]
}
