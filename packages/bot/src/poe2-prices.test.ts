import { describe, expect, it } from 'bun:test'
import {
  pickPoe2League, parseOverview, formatPrice, matchPrices, formatPoe2Prices, isPoe2EconIntent, weekChange,
  getPoe2PricesLine, __setPoe2Prices, type Poe2Prices,
} from './poe2-prices'

// poe.ninja ships a league index and per-type overviews. never the network here.

const L = (name: string, o: Record<string, unknown> = {}) => ({ name, hardcore: false, isPrivate: false, indexed: false, ...o })

describe('pickPoe2League', () => {
  it('takes the first softcore challenge league, whatever it is called this season', () => {
    const state = { economyLeagues: [L('Conquerors of Wraeclast', { indexed: true }), L('HC Conquerors of Wraeclast', { hardcore: true }), L('Standard'), L('Hardcore', { hardcore: true }), L('Early Access'), L('HC Early Access', { hardcore: true })] }
    expect(pickPoe2League(state)).toBe('Conquerors of Wraeclast')
    // next season, a different name — nothing hardcoded
    expect(pickPoe2League({ economyLeagues: [L('Rise of the Abyssal'), L('Standard')] })).toBe('Rise of the Abyssal')
  })

  it('skips hardcore, private, ssf, standard and early access wherever they are listed', () => {
    const state = { economyLeagues: [L('HC Foo', { hardcore: true }), L('Private Race (PL1)', { isPrivate: true }), L('SSF Foo'), L('Standard'), L('Early Access'), L('Real League')] }
    expect(pickPoe2League(state)).toBe('Real League')
  })

  it('an unindexed (not yet traded) league is still the league — emptiness is handled at the prices', () => {
    expect(pickPoe2League({ economyLeagues: [L('Fresh League', { indexed: false })] })).toBe('Fresh League')
  })

  it('nothing eligible, or garbage → null, never a throw', () => {
    expect(pickPoe2League({ economyLeagues: [L('Standard'), L('Early Access')] })).toBeNull()
    expect(pickPoe2League({ economyLeagues: [] })).toBeNull()
    expect(pickPoe2League({})).toBeNull()
    expect(pickPoe2League(null)).toBeNull()
    expect(pickPoe2League('<html>')).toBeNull()
  })
})

const OVERVIEW = {
  core: { items: [], rates: { exalted: 1056, chaos: 35.44 }, primary: 'divine', secondary: 'chaos' },
  lines: [
    { id: 'divine', primaryValue: 1 },
    { id: 'exalted', primaryValue: 1 / 1056 },
    { id: 'chaos', primaryValue: 1 / 35.44 },
    { id: 'mirror', primaryValue: 420.2 },
    { id: 'alch', primaryValue: 0.004975 },
    { id: 'broken', primaryValue: 0 },
    { id: 'ghost', primaryValue: 2 }, // no matching item → no name → dropped
  ],
  items: [
    { id: 'divine', name: 'Divine Orb' }, { id: 'exalted', name: 'Exalted Orb' }, { id: 'chaos', name: 'Chaos Orb' },
    { id: 'mirror', name: 'Mirror of Kalandra' }, { id: 'alch', name: 'Orb of Alchemy' }, { id: 'broken', name: 'Broken Thing' },
  ],
}

describe('parseOverview', () => {
  it('names each priced line, drops zero/unnamed ones, keeps the conversion table', () => {
    const p = parseOverview(OVERVIEW)!
    expect(p.primary).toBe('divine')
    expect(p.rates).toEqual({ exalted: 1056, chaos: 35.44 })
    expect(p.items.map((i) => i.n)).toEqual(['Divine Orb', 'Exalted Orb', 'Chaos Orb', 'Mirror of Kalandra', 'Orb of Alchemy'])
  })

  it('an empty league (launch day, nobody has traded) is null — never fabricated prices', () => {
    expect(parseOverview({ core: { items: [], rates: {}, primary: 'chaos' }, lines: [], items: [] })).toBeNull()
    expect(parseOverview({})).toBeNull()
    expect(parseOverview(null)).toBeNull()
  })
})

const PRICES: Poe2Prices = { fetchedAt: 1_000_000, league: 'Conquerors of Wraeclast', ...parseOverview(OVERVIEW)! }
const NOW = 1_000_000 + 5 * 60_000

describe('formatPrice', () => {
  it('uses the biggest unit that reads as at least 1', () => {
    expect(formatPrice(PRICES, 1)).toBe('1 divine')
    expect(formatPrice(PRICES, 420.2)).toBe('420 divine')
    expect(formatPrice(PRICES, 0.5)).toBe('17.7 chaos')
    expect(formatPrice(PRICES, 0.004975)).toBe('5.25 exalted')
    expect(formatPrice(PRICES, 1 / 1056)).toBe('1 exalted')
  })
})

describe('matchPrices', () => {
  const names = (q: string) => matchPrices(PRICES.items, q).map((i) => i.n)
  it('matches full names, no-"orb" names, ids and chat aliases', () => {
    expect(names('how much is a mirror of kalandra')).toEqual(['Mirror of Kalandra'])
    expect(names('price of alchemy')).toEqual(['Orb of Alchemy'])
    expect(names('what is an exalt worth')).toEqual(['Exalted Orb'])
    expect(names('divs to ex')).toEqual(expect.arrayContaining(['Divine Orb', 'Exalted Orb']))
    expect(names('3 chaos orbs')).toEqual(['Chaos Orb'])
  })
  it('does not match substrings of other words', () => {
    expect(names('explain the exalted dining hall')).toEqual(['Exalted Orb']) // whole word, fine
    expect(names('exhale')).toEqual([])
    expect(names('chaosmonger')).toEqual([])
  })
})

describe('formatPoe2Prices', () => {
  it('prints league, age and the rates; the base currencies are the rates line, not a second entry', () => {
    const line = formatPoe2Prices(PRICES, 'how much is a divine', NOW)
    expect(line).toContain('Conquerors of Wraeclast softcore')
    expect(line).toContain('updated 5m ago')
    expect(line).toContain('1 divine = 35.4 chaos = 1056 exalted')
    expect(line).not.toContain('Divine Orb')
  })

  it('adds matched non-base items in a sensible unit', () => {
    expect(formatPoe2Prices(PRICES, 'how much is a mirror', NOW)).toContain('Mirror of Kalandra 420 divine')
  })

  it('no data / empty items / stale data → "", never a guess', () => {
    expect(formatPoe2Prices(null, 'divine', NOW)).toBe('')
    expect(formatPoe2Prices({ ...PRICES, items: [] }, 'divine', NOW)).toBe('')
    expect(formatPoe2Prices(PRICES, 'divine', 1_000_000 + 7 * 3600_000)).toBe('')
  })

  it('getPoe2PricesLine reads the cache; an empty cache is ""', () => {
    __setPoe2Prices(null)
    expect(getPoe2PricesLine('how much is a divine')).toBe('')
    __setPoe2Prices({ ...PRICES, fetchedAt: Date.now() })
    expect(getPoe2PricesLine('how much is a divine')).toContain('1 divine =')
    __setPoe2Prices(null)
  })
})

describe('isPoe2EconIntent', () => {
  it.each(['how much is a divine', 'price of a mirror', 'what is an exalt worth', 'divine to chaos ratio', 'is it worth it to trade', 'how much ex for a div'])('econ: %s', (q) => {
    expect(isPoe2EconIntent(q)).toBe(true)
  })
  it.each(['what does headhunter do', 'best ascendancy for spark', 'chaos damage scaling', 'is the campaign long'])('not econ: %s', (q) => {
    expect(isPoe2EconIntent(q)).toBe(false)
  })
})

describe('empty current league', () => {
  it('says the new market is empty instead of leaving room for an old league price', () => {
    __setPoe2Prices(null, { league: 'Conquerors of Wraeclast', at: Date.now() })
    const line = getPoe2PricesLine('how much is a divine')
    expect(line).toContain('Conquerors of Wraeclast')
    expect(line).toMatch(/no trades indexed yet/)
    expect(line).not.toMatch(/\d+ chaos/)
  })
  it('real prices win once the market fills', () => {
    __setPoe2Prices({ ...PRICES, fetchedAt: Date.now() }, null)
    expect(getPoe2PricesLine('how much is a divine')).toMatch(/updated \d+m ago/)
  })
  it('a stale empty note drops out', () => {
    __setPoe2Prices(null, { league: 'Conquerors of Wraeclast', at: Date.now() - 7 * 60 * 60 * 1000 })
    expect(getPoe2PricesLine('how much is a divine')).toBe('')
  })
})

describe('7-day trend', () => {
  it('only reads a complete week', () => {
    expect(weekChange({ totalChange: 40.84, data: [5.86, -24.78, -27.43, -47.62, -19.35, 0.03, 40.84] })).toBe(41)
    expect(weekChange({ totalChange: 300, data: [0, 300] })).toBeUndefined() // launch day: one swing is not a week
    expect(weekChange({ totalChange: 12, data: [1, 2, null, 4, 5, 6, 12] })).toBeUndefined()
    expect(weekChange(null)).toBeUndefined()
  })
  it('prints the trend on a matched item, never on the base rates', () => {
    const parsed = parseOverview({
      core: { rates: { exalted: 1000, chaos: 40 }, primary: 'divine' },
      lines: [
        { id: 'exalted', primaryValue: 0.001, sparkline: { totalChange: 79.5, data: [1, 2, 3, 4, 5, 6, 79.5] } },
        { id: 'mirror', primaryValue: 400, sparkline: { totalChange: -12.2, data: [0, -1, -2, -3, -4, -5, -12.2] } },
      ],
      items: [{ id: 'exalted', name: 'Exalted Orb' }, { id: 'mirror', name: 'Mirror of Kalandra' }],
    })!
    const line = formatPoe2Prices({ fetchedAt: Date.now(), league: 'L', ...parsed }, 'how much is a mirror vs an exalt')
    expect(line).toMatch(/Mirror of Kalandra 400 divine \(-12% 7d\)/)
    expect(line).not.toMatch(/\+80% 7d/) // exalted is a base rate: it's the ladder, not a hit
  })
})
