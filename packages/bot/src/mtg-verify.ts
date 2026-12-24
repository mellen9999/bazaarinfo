import { knownSets, type MtgCard } from './mtg-api'
import { norm } from './mtg-sets'
import type { MtgResult } from './mtg-price'

// the reply, held to what the lookup returned. live 2026-12-24 the bot told chat Alliances
// doesn't have Force of Will, then that it is "card #0" there: both invented. every price, card
// number, set, year and rarity in a card answer has to be in the result, or it doesn't ship.
const DENIAL_RE = /\b(?:found nothing|no such card|(?:got|has|have|is|there'?s) no (?:such )?(?:magic |mtg )?(?:card|listing)|(?:doesn'?t|does not) exist|(?:isn'?t|is not|not) a (?:real )?(?:magic |mtg )?card|(?:doesn'?t|does not|didn'?t) (?:have|include|contain) (?:it|that|this)|(?:isn'?t|is not|wasn'?t|was not|never) (?:printed )?in)\b/i
const MAGIC_RE = /\b(?:mtg|magic: the gathering|magic cards?|scryfall)\b/i
const DOLLARS_RE = /\$\s?(\d+(?:,\d{3})*(?:\.\d+)?)|\b(\d+(?:,\d{3})*(?:\.\d+)?)\s?(?:usd|dollars|bucks)\b/gi
const NUMBER_RE = /(?:#|\b(?:collector'?s?|card)\s+(?:number|no\.?|num)\s*(?:is\s+)?#?)\s?(\d+)/gi

const allPrices = (h: MtgCard) => [h.usd, h.foil, h.etched].filter((v): v is string => !!v).map(Number)
/** "$69.81", "$70", "$69" and "$69.8" all say 69.81 */
const saysPrice = (n: number, p: number) => [p, Math.round(p), Math.floor(p), Math.round(p * 10) / 10].includes(n)

/** set names the reply uses as sets: "in Alliances", "the Homelands printing", or any name of two words and up */
function setsNamed(reply: string): string[] {
  const r = ` ${norm(reply)} `
  return knownSets().filter(({ name }) => {
    const n = norm(name)
    if (n.length < 5 || !r.includes(` ${n} `)) return false
    return (n.includes(' ') && !n.startsWith('the ')) || new RegExp(` (?:in|from|its|the) ${n} | ${n} (?:set|printing|version|edition|copy) `).test(r)
  }).map((s) => s.name)
}

/**
 * What a reply says about a card that the lookup did not return, phrased for the retry note.
 * `searched`: the web answered instead, so its prices and sets stand when scryfall had no card.
 * With no lookup at all, only a reply that is openly about Magic is held to it.
 */
export function findCardFaults(reply: string, query: string, r: MtgResult | null, searched: boolean): string[] {
  const h = r?.hit
  if (!r && (searched || !MAGIC_RE.test(reply))) return []
  const asked = new Set((query.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => Number(n.replace(/,/g, ''))))
  const out: string[] = []
  // names are not claims: the card's own name, and the text that was looked up
  let text = reply
  for (const n of [h?.name, h?.altName, ...(r?.tried ?? [])]) if (n) text = text.replaceAll(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ')

  for (const m of text.matchAll(NUMBER_RE)) {
    if (!h || Number(m[1]) !== parseInt(h.number.replace(/^\D+/, ''), 10)) out.push(`card number ${m[1]}`)
  }
  if (h || !searched) {
    for (const m of text.matchAll(DOLLARS_RE)) {
      const n = Number((m[1] ?? m[2]).replace(/,/g, ''))
      if (!asked.has(n) && !(h && allPrices(h).some((p) => saysPrice(n, p)))) out.push(m[0].trim())
    }
    const ok = h ? [h.set, r!.setMiss ?? '', ...(h.printings ?? []).map((p) => p.set)].map(norm) : []
    for (const s of setsNamed(text)) if (!ok.some((k) => k.includes(norm(s)))) out.push(`the set ${s}`)
  }
  if (h) {
    const years = new Set([h.year, ...(h.printings ?? []).map((p) => p.year)])
    for (const y of text.match(/\b(?:199[3-9]|20[0-4]\d)\b/g) ?? []) if (!years.has(y) && !asked.has(Number(y)) && !h.set.includes(y)) out.push(`the year ${y}`)
    const rarity = /\b(mythic|uncommon)\b/i.exec(text)?.[1].toLowerCase()
    if (rarity && rarity !== h.rarity) out.push(`${rarity} as its rarity`)
    if (!r!.setMiss && DENIAL_RE.test(text)) out.push('that the card or its printing was not found')
  } else if (r && !searched && /\b(?:doesn'?t|does not) (?:exist|have it|include it)\b|\bno such card\b/i.test(text)) out.push('that the card does not exist or is not in a set')
  return [...new Set(out)]
}

/** the answer in plain words, straight from the lookup: what ships when the model won't stick to it */
export function cardFallback(r: MtgResult | null): string {
  const h = r?.hit
  if (h) {
    const price = h.usd ? `$${h.usd}` : h.foil ? `$${h.foil} foil` : h.etched ? `$${h.etched} etched` : 'no USD price listed'
    return `${r!.setMiss ? `couldn't find a ${r!.setMiss} printing. ` : ''}${h.name}, ${h.set} #${h.number} (${h.rarity}): ${price}`
  }
  if (r?.unavailable) return "couldn't reach the card database just now, ask me again in a minute"
  if (r) return `couldn't match "${r.tried[0]}" to a Magic card, what's the exact name?`
  return "haven't looked that card up, so no numbers from me. ask with the card's name and i'll check"
}
