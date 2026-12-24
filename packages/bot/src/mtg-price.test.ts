// live 2026-12-24: "!b whats alliances force of will worth" was told no such card exists, then
// "!b what set is it i forget" was told it is card #0. every row here is a way chat can put a set
// and a card in one line; the last block is what a reply may and may not say about the result.
import { beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { initDb } from './db'
import { loadStore } from './store'
import { resetMtgCache } from './mtg-api'
import { askText, trimEdges } from './mtg-ask'
import { fakeScryfall, SETS } from './mtg-fake'
import { forgetMtgCards, prefetchMtg } from './mtg-price'
import { cardFallback, findCardFaults } from './mtg-verify'

beforeAll(async () => { initDb(':memory:'); await loadStore() })
beforeEach(() => { resetMtgCache(); forgetMtgCards() })

const who = { channel: 'mtgtest', user: 'asker' }
const ask = async (q: string, lines: string[] = [], as = who, s = fakeScryfall()) => {
  const r = await prefetchMtg(q, lines, as, s.f)
  const h = r.result?.hit
  return { ...r, calls: s.calls, got: h ? `${h.name}|${h.code}|${h.usd}` : null }
}

describe('the set in the question picks the printing', () => {
  const FOW = 'Force of Will|ALL|69.81'
  for (const [q, want] of [
    ['whats alliances force of will worth', FOW],
    ['how much is force of will from alliances', FOW],
    ['price of force of will alliances', FOW],
    ['force of will price alliances', FOW],
    ['how much is an alliances copy of force of will worth rn', FOW],
    ['how much does the alliance force of will go for', FOW],
    ['whats alliances forse of will worth', FOW],
    ['whats aliances force of will worth', FOW],
    ['how much is force of will (all)', FOW],
    ['how much is alliances force of will lol', FOW],
    ['how much is mtg alliances force of will', FOW],
    ['how much is force of will', 'Force of Will|DMR|61.59'],
    ['how much is dominaria remastered force of will', 'Force of Will|DMR|61.59'],
    ['whats 2xm force of will worth', 'Force of Will|2XM|59.97'],
    ['how much is tempest wasteland', 'Wasteland|TMP|25.10'],
    ['wasteland ema price', 'Wasteland|EMA|22.51'],
    ['how much is a legends mana drain worth', 'Mana Drain|LEG|200.00'],
    ['how much is an alpha black lotus', 'Black Lotus|LEA|null'],
    ['how much is ragavan from modern horizons 2', 'Ragavan, Nimble Pilferer|MH2|38.00'],
    ['whats neon dynasty boseiju worth', 'Boseiju, Who Endures|NEO|30.00'],
    ['whats the dark maze of ith worth', 'Maze of Ith|DRK|30.50'],
    ['how much is dominaria opt', 'Opt|DOM|0.10'],
    // a set that is also a video game
    ['how much is cloud midgar mercenary from final fantasy', 'Cloud, Midgar Mercenary|FIN|20.00'],
  ] as const) it(q, async () => { expect((await ask(q)).got).toBe(want) })
})

describe('a card whose own name holds a set name or a price word is still that card', () => {
  for (const [q, want] of [
    ["how much is urza's saga", "Urza's Saga|MH2|41.95"],
    ['how much is urzas saga modern horizons 2', "Urza's Saga|MH2|41.95"],
    ['how much is tempest djinn', 'Tempest Djinn|DOM|0.40'],
    ['how much is the dark ritual', 'Dark Ritual|ICE|2.00'],
    ['how much is price of progress worth', 'Price of Progress|EXO|8.71'],
    ['price of progress price', 'Price of Progress|EXO|8.71'],
    ['how much is go for the throat', 'Go for the Throat|MBS|1.50'],
    ['whats mirrodin besieged go for the throat worth', 'Go for the Throat|MBS|1.50'],
    ['how much is the one ring', 'The One Ring|LTR|115.79'],
    ['how much is counterspell worth', 'Counterspell|ICE|1.90'],
  ] as const) it(q, async () => { expect((await ask(q)).got).toBe(want) })
})

describe('misses are honest', () => {
  it('a real card, not in the set they named: says so, with the printing the price is for', async () => {
    const r = await ask('whats homelands force of will worth')
    expect(r.got).toBe('Force of Will|DMR|61.59')
    expect(r.result!.setMiss).toBe('Homelands')
    expect(r.section).toContain('NO printing of it was found in "Homelands"')
    expect(r.section).toContain('Alliances 1996')
    expect(cardFallback(r.result)).toBe("couldn't find a Homelands printing. Force of Will, Dominaria Remastered #50 (mythic): $61.59")
  })
  it('nothing found: a note that never says the card does not exist', async () => {
    const r = await ask('whats alliances blorbo the grand worth')
    expect(r.result!.hit).toBeUndefined()
    expect(r.section).toContain('never say a card does not exist or is not in a set')
  })
  it('the set list is down: "could not check", not "no such card"', async () => {
    const f = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch
    expect((await prefetchMtg('whats alliances force of will worth', [], who, f)).section).toContain('could not be reached')
  })
  it('the set lookup failing is "could not check", never "not in that set"', async () => {
    const { f } = fakeScryfall()
    const flaky = (async (u: string) => (u.includes('&set=') ? new Response('{}', { status: 500 }) : f(u))) as unknown as typeof fetch
    const r = await prefetchMtg('whats alliances force of will worth', [], who, flaky)
    expect(r.result!.setMiss).toBeUndefined()
    expect(r.section).toContain('could not be reached')
  })
  it('a 429 stops every request until the lockout is over', async () => {
    let n = 0
    const f = (async () => { n++; return new Response('{}', { status: 429 }) }) as unknown as typeof fetch
    await prefetchMtg('whats alliances force of will worth', [], who, f)
    const r = await prefetchMtg('how much is black lotus', [], who, f)
    expect(n).toBe(1)
    expect(r.section).toContain('could not be reached')
  })
  it('never more than four card requests, half a second apart', async () => {
    const at: number[] = []
    const f = (async (u: string) => { if (u.includes('/cards/')) at.push(Date.now()); return u.endsWith('/sets') ? Response.json({ data: SETS }) : new Response('{}', { status: 404 }) }) as unknown as typeof fetch
    await prefetchMtg('how much is that worth', ['alliances aaaa bbbb cccc', 'tempest dddd eeee ffff'], who, f)
    expect(at.length).toBeLessThanOrEqual(4)
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(480)
  })
})

describe('follow-ups are looked up, not remembered by the model', () => {
  const s = () => fakeScryfall()
  it('"what set is it i forget" after the price ask', async () => {
    await ask('whats alliances force of will worth')
    const r = await ask('what set is it i forget')
    expect(r.got).toBe('Force of Will|ALL|69.81')
    expect(r.section).toContain('set="Alliances" (ALL) collector number=28')
    expect(r.section).toContain('All printings: Alliances 1996, Eternal Masters 2016')
  })
  for (const [q, want] of [
    ['whats the collector number', 'Force of Will|ALL|69.81'], ['how much is it', 'Force of Will|ALL|69.81'],
    ['what about the eternal masters one', 'Force of Will|EMA|63.20'], ['was it printed in eternal masters', 'Force of Will|EMA|63.20'],
    ['is it legal in legacy', 'Force of Will|ALL|69.81'], ['what about tempest wasteland', 'Wasteland|TMP|25.10'],
  ] as const) it(q, async () => { await ask('whats alliances force of will worth'); expect((await ask(q)).got).toBe(want) })

  it('another chatter\'s "how much is it", or another channel, does not get this card', async () => {
    await ask('whats alliances force of will worth')
    expect((await ask('how much is it', [], { ...who, user: 'someone_else' })).got).toBeNull()
    expect((await ask('what set is it', [], { ...who, channel: 'elsewhere' })).got).toBeNull()
  })
  it('right after a card ask, an ask about something else stays about something else', async () => {
    await ask('whats alliances force of will worth')
    for (const q of ['is it raining', 'is it over', 'what about vanessa', 'did he win it', 'is it legal to own a tiger in ohio as a normal person']) expect((await ask(q)).section).toBe('')
  })
  it('asks with no card in them make no request at all', async () => {
    const f = s()
    for (const q of ['who won last night', 'is it raining', 'best vanessa build', 'why was doctor banned', 'how much is that']) await ask(q, [], who, f)
    expect(f.calls.filter((c) => c !== '/sets')).toEqual([])
  })
})

describe('a reply may only say what the lookup returned', () => {
  const Q = 'whats alliances force of will worth'
  const faults = async (reply: string, q = Q, searched = false) => { const r = (await ask(q)).result; return findCardFaults(reply, q, r, searched) }

  it('both live replies are caught', async () => {
    expect(await faults('found nothing - Scryfall\'s got no Magic card named "Alliances Force of Will." Force of Will is its own card (Alliances set doesn\'t have it), might be crossing wires with that.')).not.toEqual([])
    expect(await faults("it's actually in Alliances, my earlier answer was wrong. Force of Will is card #0 in the Alliances set")).toEqual(['card number 0'])
  })
  for (const bad of ['Force of Will from Alliances runs about $85', 'Force of Will is in Eternal Masters', 'its card number 27 in Alliances', 'Force of Will came out in 1998', 'the Alliances Force of Will is a mythic', "Alliances doesn't have it", 'around 90 bucks']) {
    it(`blocked: ${bad}`, async () => { expect(await faults(bad)).not.toEqual([]) })
  }
  for (const ok of ['Force of Will from Alliances is $69.81', 'Alliances Force of Will is about $70 for the Magic: The Gathering card', "it's Alliances, #28, uncommon, 1996"]) {
    it(`fine: ${ok}`, async () => { expect(await faults(ok)).toEqual([]) })
  }
  it('no lookup hit: no price, number or set from memory; a searched price stands, a card number never', async () => {
    const q = 'whats alliances blorbo the grand worth'
    expect(await faults('about $12, card #4 from Tempest', q)).toEqual(['card number 4', '$12', 'the set Tempest'])
    expect(await faults('about $12', q, true)).toEqual([])
    expect(await faults('card #0 in the set', q, true)).toEqual(['card number 0'])
  })
  it('no lookup at all: Magic prices from memory are caught, everything else is left alone', () => {
    expect(findCardFaults('that Magic card is like $400', 'thoughts', null, false)).toEqual(['$400'])
    for (const t of ['a 5090 is $2000', 'he is #1 on the ladder', 'Magic Carpet is a small item']) expect(findCardFaults(t, 'x', null, false)).toEqual([])
  })
  it('the last resort is the lookup in plain words', async () => {
    expect(cardFallback((await ask(Q)).result)).toBe('Force of Will, Alliances #28 (uncommon): $69.81')
  })
})

it('ask words come off the ends, never out of the middle', () => {
  expect(askText('whats alliances force of will worth')).toBe('whats alliances force of will')
  expect(trimEdges('whats alliances force of will')).toBe('alliances force of will')
  expect(trimEdges(askText('how much is the one ring'))).toBe('the one ring')
})
