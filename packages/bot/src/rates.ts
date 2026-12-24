// what a coin or a currency is worth right now, from Coinbase's public rate table (free, keyless).
import { FACT_PHRASE_RE, QUESTION_RE } from './ask-shape'
import { log } from './log'
import type { LiveHit } from './live-lookup'

const API = 'https://api.coinbase.com/v2/exchange-rates?currency=USD'
const TTL_MS = 60_000
const TIMEOUT_MS = 5_000

type Money = { code: string; one: string; many: string; re: RegExp }
const m = (code: string, one: string, many: string, re: RegExp): Money => ({ code, one, many, re })
// only words that can't mean something else in a chat about games: no bare "sol", "won", "try", "pepe"
const COINS: Money[] = [
  m('BTC', 'Bitcoin', 'Bitcoin', /\b(?:bitcoins?|btc)\b/i), m('ETH', 'Ethereum', 'Ethereum', /\b(?:ethereum|eth)\b/i),
  m('SOL', 'Solana', 'Solana', /\bsolana\b/i), m('DOGE', 'Dogecoin', 'Dogecoin', /\b(?:dogecoins?|doge ?coin)\b/i),
  m('XRP', 'XRP', 'XRP', /\bxrp\b/i), m('LTC', 'Litecoin', 'Litecoin', /\b(?:litecoins?|ltc)\b/i),
  m('ADA', 'Cardano', 'Cardano', /\bcardano\b/i), m('SHIB', 'Shiba Inu coin', 'Shiba Inu coin', /\bshib\b/i),
]
const FIAT: Money[] = [
  m('CAD', 'Canadian dollar', 'Canadian dollars', /\b(?:cad|canadian dollars?)\b/i), m('AUD', 'Australian dollar', 'Australian dollars', /\b(?:aud|australian dollars?)\b/i),
  m('NZD', 'New Zealand dollar', 'New Zealand dollars', /\b(?:nzd|new zealand dollars?)\b/i),
  m('USD', 'US dollar', 'US dollars', /\b(?:usd|(?:us |american )?dollars?|bucks)\b|\$/i), m('EUR', 'euro', 'euros', /\b(?:eur|euros?)\b|€/i),
  m('GBP', 'British pound', 'British pounds', /\b(?:gbp|pounds?|quid|sterling)\b|£/i), m('JPY', 'Japanese yen', 'Japanese yen', /\b(?:jpy|yen)\b/i),
  m('CNY', 'Chinese yuan', 'Chinese yuan', /\b(?:cny|rmb|yuan)\b/i), m('KRW', 'Korean won', 'Korean won', /\b(?:krw|korean won)\b/i),
  m('BRL', 'Brazilian real', 'Brazilian reais', /\b(?:brl|reais|brazilian real)\b/i), m('MXN', 'Mexican peso', 'Mexican pesos', /\b(?:mxn|(?:mexican )?pesos?)\b/i),
  m('INR', 'Indian rupee', 'Indian rupees', /\b(?:inr|rupees?)\b/i), m('CHF', 'Swiss franc', 'Swiss francs', /\b(?:chf|(?:swiss )?francs?)\b/i),
  m('PLN', 'Polish zloty', 'Polish zloty', /\b(?:pln|zloty)\b/i), m('SEK', 'Swedish krona', 'Swedish kronor', /\b(?:sek|swedish kron\w+)\b/i),
  m('NOK', 'Norwegian krone', 'Norwegian kroner', /\b(?:nok|norwegian kron\w+)\b/i), m('RON', 'Romanian leu', 'Romanian lei', /\b(?:romanian (?:leu|lei)|ron)\b/i),
  m('TRY', 'Turkish lira', 'Turkish lira', /\b(?:turkish lira|lira)\b/i), m('RUB', 'Russian ruble', 'Russian rubles', /\brubles?\b/i),
]
const WORTH = /\b(?:prices?|worth|how (?:much|many)|cost|value|rate|trading|going for|at (?:right )?now|convert|in|to)\b/i

export type RateAsk = { from: Money; to: Money; amount: number }

/** null when the ask is not a conversion or a coin's price (or is about another year) */
export function rateAsk(query: string): RateAsk | null {
  if (!(QUESTION_RE.test(query) || FACT_PHRASE_RE.test(query) || /\b(?:to|in)\b/i.test(query)) || !WORTH.test(query)) return null
  if (/\b(?:19|20)\d\d\b/.test(query) || /\b(?:will|would|was|were|gonna|going to|ago|yesterday|last)\b/i.test(query)) return null
  let rest = query
  const found: { money: Money; at: number; coin: boolean }[] = []
  for (const [list, coin] of [[COINS, true], [FIAT, false]] as const) {
    for (const money of list) {
      const hit = money.re.exec(rest)
      if (!hit) continue
      found.push({ money, at: hit.index, coin })
      rest = rest.replace(money.re, (s) => ' '.repeat(s.length)) // "canadian dollars" is not also "dollars"
    }
  }
  found.sort((a, b) => a.at - b.at)
  if (found.length > 2 || !found.length || (found.length === 1 && !found[0].coin)) return null
  // words left over mean the money is only the unit: "how much is a 5090 in euros", "bitcoin miner price"
  const left = rest.replace(/[\d.,?!$€£]+/g, ' ').replace(/\b(?:hey|yo|so|whats?|what's|is|are|the|an?|one|of|for|in|to|from|into|how|much|many|price|prices|worth|cost|costs|value|exchange|rate|convert|current|currently|right|now|rn|today|trading|at|going|does|do|equals?|you|tell|me|can|please|pls|coin|crypto|'?s)\b/gi, ' ').trim()
  if (left) return null
  const usd = FIAT.find((x) => x.code === 'USD')!
  const amount = Number(/\d[\d,]*(?:\.\d+)?/.exec(query)?.[0].replace(/,/g, '') ?? 1)
  if (!(amount > 0) || amount > 1e12) return null
  // "how many yen is 5 dollars": the amount sits on the second one
  const [a, b] = found.map((x) => x.money)
  if (!b) return { from: a, to: usd, amount }
  const flip = /\bhow many\b/i.test(query)
  return flip ? { from: b, to: a, amount } : { from: a, to: b, amount }
}

let cache: { at: number; rates: Record<string, string> } | null = null
export const resetRates = () => { cache = null }

async function table(f: typeof fetch): Promise<Record<string, string> | null> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.rates
  try {
    const res = await f(API, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    const rates = res.ok ? ((await res.json()) as any)?.data?.rates : null
    if (!rates || typeof rates !== 'object') return null
    cache = { at: Date.now(), rates }
    return rates
  } catch {
    return null
  }
}

const show = (n: number): string => (n >= 1 ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(Number(n.toPrecision(3))))

export async function ratesLive(query: string, f: typeof fetch = fetch): Promise<LiveHit | null> {
  const ask = rateAsk(query)
  if (!ask) return null
  const rates = await table(f)
  const [from, to] = [Number(rates?.[ask.from.code]), Number(rates?.[ask.to.code])]
  if (!(from > 0) || !(to > 0)) { log(`rates: ${ask.from.code}->${ask.to.code} unavailable`); return null }
  const got = show((ask.amount * to) / from)
  const plain = `${ask.amount.toLocaleString('en-US')} ${ask.amount === 1 ? ask.from.one : ask.from.many} is ${ask.to.code === 'USD' ? `$${got}` : `${got} ${ask.to.many}`} right now`
  log(`rates: ${plain}`)
  return { name: 'rates', plain, subject: ask.from.one, text: `\nRate you just looked up on Coinbase, live to the minute: ${plain}. That figure is the answer: one short sentence, the number as written, no other price, percent, high, low or prediction.\n` }
}
