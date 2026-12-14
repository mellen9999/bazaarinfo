import { describe, expect, it } from 'bun:test'
import { CHANCE_HEAD, drawChance, findWrongChance, getChanceLine, parseOptions, type Pools } from './chance'

const fixed = (...seq: number[]) => {
  let i = 0
  return () => seq[i++ % seq.length]
}
const pools: Pools = {
  heroes: () => ['Dooley', 'Jules', 'Karnok', 'Mak', 'Pygmalien', 'Stelle', 'Vanessa'],
  items: () => ['Magic Carpet', 'Proboscis', 'Rowboat'],
  chatters: () => ['luna_bright', 'd0ud', 'alice', 'chris92'],
}
const kinds = (q: string) => drawChance(q, 'alice', pools, fixed(1)).map((d) => d.kind)

describe('drawChance — what counts as a chance ask', () => {
  // real asks from chat that the model answered by picking itself
  it('random number', () => expect(kinds('give me a random number')).toEqual(['number 1-100']))
  it('real random number', () => expect(kinds('give a real random number')).toEqual(['number 1-100']))
  it('number in a range', () => expect(kinds('pick a number between 5 and 10')).toEqual(['number 5-10']))
  it('random hero', () => expect(kinds('random hero now')).toEqual(['random hero']))
  it('random chatter', () => expect(kinds('roast a random chatter not me definitely')).toEqual(['random chatter']))
  it('two random chatters', () => expect(kinds('its time... marry 2 random chatters... you are a priest')).toEqual(['random chatters']))
  it('coin', () => {
    expect(kinds('flip a coin')).toEqual(['coin'])
    expect(kinds('heads or tails?')).toEqual(['coin'])
    expect(kinds('coin toss for first pick')).toEqual(['coin'])
  })
  it('8-ball', () => expect(kinds('magic 8 ball, will kripp hit legend')).toEqual(['8-ball']))
  it('random pick among options', () =>
    expect(kinds('randomly pick between darktide, drg, or sf6')).toEqual(['random pick']))

  for (const q of [
    'tell us a random real horror story',
    'what should we talk about? try to be random',
    'thats not random',
    'Darktide, DRG, SF6, RL, or PTCGL? Pick one I will play.',
    'did you get the pirate coin in fortnite yet',
    'what number is kripp on the leaderboard',
    'roll for crit',
    'roll a number 1-100',
  ]) it(`no draw: ${q}`, () => expect(kinds(q)).toEqual([]))
})

describe('drawChance — the draw itself', () => {
  it('number lands in the asked range, both ends reachable', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 2000; i++) seen.add(drawChance('pick a number from 1 to 6', 'a', pools)[0].values[0])
    expect([...seen].sort()).toEqual(['1', '2', '3', '4', '5', '6'])
  })
  it('a reversed range still works', () =>
    expect(drawChance('random number 10-5', 'a', pools, fixed(1))[0]).toMatchObject({ kind: 'number 5-10', values: ['5'] }))
  it('not me leaves the asker out', () => {
    for (let i = 0; i < 200; i++) expect(drawChance('roast a random chatter not me', 'alice', pools)[0].values).not.toContain('alice')
  })
  it('picks distinct chatters', () => {
    const v = drawChance('marry 2 random chatters', 'x', pools, fixed(1, 1))[0].values
    expect(v).toEqual(['luna_bright', 'd0ud'])
  })
  it('no pool, no draw', () =>
    expect(drawChance('random chatter', 'a', { ...pools, chatters: () => [] })).toEqual([]))
  it('8-ball is mostly yes, never checked', () => {
    const d = drawChance('8ball?', 'a', pools, fixed(1))[0]
    expect(d).toMatchObject({ kind: '8-ball', values: ['yes'], checked: false })
  })
  it('the real rng is uniform-ish over a coin', () => {
    let heads = 0
    for (let i = 0; i < 4000; i++) if (drawChance('flip a coin', 'a', pools)[0].values[0] === 'heads') heads++
    expect(heads).toBeGreaterThan(1800)
    expect(heads).toBeLessThan(2200)
  })
})

describe('parseOptions', () => {
  it('reads a list after "between"', () => expect(parseOptions('randomly pick between darktide, drg, or sf6')).toEqual(['darktide', 'drg', 'sf6']))
  it('reads a list after a colon', () => expect(parseOptions('random pick: pizza / tacos / sushi')).toEqual(['pizza', 'tacos', 'sushi']))
  it('rejects one option', () => expect(parseOptions('randomly pick from the shop')).toBeNull())
})

describe('findWrongChance', () => {
  const ctx = (q: string, ...seq: number[]) => `x\n[USER]: q${getChanceLine(q, 'alice', pools, fixed(...seq))}\nmore`

  it('passes without a section', () => expect(findWrongChance('47', 'nothing')).toEqual([]))
  it('section carries the head', () => expect(ctx('flip a coin', 1)).toContain(CHANCE_HEAD))
  it('passes the drawn number, catches another', () => {
    const c = ctx('give me a random number', 62)
    expect(findWrongChance('62. fresh off the rng', c)).toEqual([])
    expect(findWrongChance('47, as always', c)).toEqual(['number 1-100 should be 62'])
  })
  it('number must stand alone, not inside another', () =>
    expect(findWrongChance('162', ctx('give me a random number', 62))).toHaveLength(1))
  it('coin: the last face said must be the drawn one', () => {
    const c = ctx('flip a coin', 2)
    expect(findWrongChance('tails. unlucky', c)).toEqual([])
    expect(findWrongChance('heads or tails? heads', c)).toEqual(['coin landed tails, not heads'])
  })
  it('hero and chatters', () => {
    expect(findWrongChance('stelle. go', ctx('random hero', 6))).toEqual([])
    expect(findWrongChance('karnok, you manifested it', ctx('random hero', 6))).toEqual(['random hero should be Stelle'])
    expect(findWrongChance('@luna_bright and @d0ud, you may kiss', ctx('marry 2 random chatters', 1, 1))).toEqual([])
  })
  it('option pick, with dots in options', () => {
    const c = ctx('random pick: dr. who / star trek', 1)
    expect(findWrongChance('dr. who it is', c)).toEqual([])
    expect(findWrongChance('star trek', c)).toEqual(['random pick should be dr. who'])
  })
  it('8-ball is never held to a word', () => expect(findWrongChance('signs point to nope', ctx('8 ball', 1))).toEqual([]))
})
