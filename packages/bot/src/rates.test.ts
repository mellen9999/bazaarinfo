import { beforeEach, describe, expect, it } from 'bun:test'
import { rateAsk, ratesLive, resetRates } from './rates'

const RATES = { BTC: '0.00002', EUR: '0.93402', JPY: '161.93', USD: '1' }
const ok = (async () => new Response(JSON.stringify({ data: { rates: RATES } }))) as unknown as typeof fetch
const down = (async () => new Response('', { status: 503 })) as unknown as typeof fetch
beforeEach(resetRates)

describe('rates', () => {
  it('coins and conversions', async () => {
    expect((await ratesLive('whats bitcoin at right now', ok))?.plain).toBe('1 Bitcoin is $50,000.00 right now')
    expect((await ratesLive('bitcoin price', ok))?.plain).toBe('1 Bitcoin is $50,000.00 right now')
    expect((await ratesLive('how much is 100 usd in euros', ok))?.plain).toBe('100 US dollars is 93.40 euros right now')
    expect((await ratesLive('how many yen is 5 dollars', ok))?.plain).toBe('5 US dollars is 809.65 Japanese yen right now')
  })
  it('stays out of asks that only mention money', () => {
    for (const q of ['how much is a 5090 in euros', 'how much is a dollar menu burger', 'how much is stardew valley', 'bitcoin miner price', 'what was bitcoin worth in 2015', 'will bitcoin hit 200k', 'how much is that', 'who won', 'can i pay in dollars']) expect([q, rateAsk(q)]).toEqual([q, null])
  })
  it('unreadable is no answer, not an old one', async () => {
    expect(await ratesLive('bitcoin price', down)).toBeNull()
  })
})
