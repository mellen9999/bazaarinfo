import type { SteamResult } from './steam-price'

// the reply, held to what Steam's store returned: the price now has to be in it, and no other
// price, percent, sale or "free" may be. a sale answered with the regular price is a wrong answer.
const MONEY = /([$€£])\s?(\d+(?:,\d{3})*(?:\.\d+)?)|\b(\d+(?:,\d{3})*(?:[.,]\d+)?)\s?(usd|dollars?|bucks|eur|euros?|cents)\b|(?<![\d.$€£])(\d+\.\d\d)(?![\d%])/gi
const FREE = /(?<!\b(?:not|isn'?t|never|no longer|aren'?t)\s(?:\w+\s)?)\b(?:free[- ]to[- ]play|f2p|(?:is|it'?s|its|goes?|currently|now|been|actually|totally|completely)\s+free)\b/i
const ON_SALE = /(?<!\b(?:not|isn'?t|no|never|without a)\s(?:\w+\s)?)\b(?:on sale|discounted|marked down)\b|\bhalf off\b/i
const NOT_ON_SALE = /\b(?:not|isn'?t|no longer)\s(?:\w+\s)?(?:on sale|discounted)\b|\bfull price\b/i
const ENDS = /\b(?:until|till|through|thru|ends?|ending|expires?)\s+(?:on\s+|in\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|\d|tomorrow|tonight|today)/i
const DENIES = /\b(?:not|isn'?t|never) (?:\w+ )?on steam\b|\b(?:can'?t|couldn'?t|unable to) (?:check|find|look|verify)\b/i

/** what the reply says about the price that Steam did not. [] = safe to send */
export function findSteamFaults(reply: string, query: string, r: SteamResult | null): string[] {
  if (!r) return []
  const g = r.hit
  const asked = new Set((query.match(/\d+(?:\.\d+)?/g) ?? []).map(Number))
  const text = g ? reply.replaceAll(new RegExp(g.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ') : reply
  const out: string[] = []
  const known = g?.now != null ? [g.now, g.full!, g.full! - g.now].filter((c) => c > 0).map((c) => c / 100) : []
  let saidNow = false
  for (const m of text.matchAll(MONEY)) {
    const foreign = /[€£]/.test(m[1] ?? '') || /^eur/i.test(m[4] ?? '')
    const n = Number((m[2] ?? m[3] ?? m[5]).replace(/,/g, '')) / (/^cents$/i.test(m[4] ?? '') ? 100 : 1)
    const near = (p: number) => n === p || (Number.isInteger(n) && n === Math.round(p))
    if (!foreign && g?.now != null && near(g.now / 100)) saidNow = true
    else if (foreign || !(asked.has(n) || known.some(near))) out.push(m[0].trim())
  }
  if (FREE.test(text) && !g?.free) out.push('that it is free')
  if (!g) return out
  if (g.now !== null && g.now > 0 && !saidNow) out.push(`no price now (${g.now / 100})`)
  if (g.free && !/\bfree\b|\bf2p\b/i.test(text)) out.push('no mention that it is free')
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s?(?:%|percent\b)/gi)) if (Number(m[1]) !== g.off) out.push(m[0])
  if (!g.off && ON_SALE.test(text)) out.push('that it is on sale')
  if (g.off && NOT_ON_SALE.test(text)) out.push('that it is not on sale')
  if (ENDS.test(text)) out.push('when the sale ends')
  if (!r.edition && DENIES.test(text)) out.push('that it could not be found')
  return [...new Set(out)]
}
