import { describe, expect, it, beforeAll } from 'bun:test'
import {
  isPoe2Query, isPoe2Category, isPoe2Intent, findPoe2Cards, poe2ExactCard, poe2Context, describePoe2Card,
  stripPoe2Name, poe2KeywordCard, poe2Cards, poe2Available, __setPoe2Cards, type Poe2Card,
} from './poe2'
import { __setPoe2Prices, type Poe2Prices } from './poe2-prices'
import { __setPoe2Patch } from './poe2-patch'

const CARDS: Poe2Card[] = [
  { n: 'Headhunter', k: 'unique', b: 'Belt (Heavy Belt)', r: '50', x: 'implicit Has (1-2) Charm Slots | +(40-60) to maximum Life', l: 'The head is where the Man is.' },
  { n: 'Spark', k: 'gem', b: 'intelligence', t: 'Spell, Projectile, Lightning', x: 'Launch a spray of sparking Projectiles.' },
  { n: 'Rage', k: 'gem', x: 'a rage gem' },
  { n: 'Grace', k: 'gem', x: 'an aura' },
  { n: 'Mark for Death II', k: 'support', t: 'Support, Mark', x: 'Supports Mark Skills.' },
  { n: 'Stormweaver', k: 'ascendancy', b: 'Sorceress', x: 'notables: Constant Gale, Force of Will' },
  { n: 'Sorceress', k: 'class', x: 'ascendancies: Stormweaver, Chronomancer, Disciple of Varashta' },
  { n: 'Witch', k: 'class', x: 'ascendancies: Infernalist, Lich, Blood Mage' },
  { n: 'Ancestral Bond', k: 'keystone', x: 'Your Totem Limit is doubled' },
  { n: 'Divine Orb', k: 'currency', x: 'Randomises the numeric values of modifiers on an item' },
  { n: "Atziri's Assets", k: 'keystone', x: 'extra reward' },
]

beforeAll(() => {
  __setPoe2Cards(CARDS, '1.0.0')
  __setPoe2Patch([{
    id: 683, v: '1.0.0', d: '2026-12-08', title: '1.0.0 Patch Notes',
    lines: [
      { h: 'Skill Changes > Elemental Skill Changes', t: 'Spark: Projectiles fired at the same time can Hit the same target no more than once every 1 second (previously 0.66 seconds).' },
      { h: 'Ascendancy Changes > Stormweaver', t: 'The Elemental Storm skill now deals 20% more damage.' },
    ],
  }])
})

describe('isPoe2Query / isPoe2Category', () => {
  it.each(['what does headhunter do in poe2', 'poe 2 spark', 'path of exile 2 league start', 'is stormweaver good', 'huntress or ranger', 'Path of Exile II build'])('poe2-shaped: %s', (q) => {
    expect(isPoe2Query(q)).toBe(true)
  })
  it.each(['what does burn do', 'best poe build', 'headhunter in diablo', 'is the invoker good in dota', 'my amazon in d2', 'path of exile builds', 'this lich is op', 'the titan fight'])('not poe2-shaped: %s', (q) => {
    expect(isPoe2Query(q)).toBe(false)
  })
  it('the live category is poe2 only for "Path of Exile 2", never plain PoE1', () => {
    expect(isPoe2Category('Path of Exile 2')).toBe(true)
    expect(isPoe2Category('Path of Exile II')).toBe(true)
    expect(isPoe2Category('Path of Exile')).toBe(false)
    expect(isPoe2Category('The Bazaar')).toBe(false)
    expect(isPoe2Category(undefined)).toBe(false)
    expect(isPoe2Category(null)).toBe(false)
  })
})

describe('findPoe2Cards', () => {
  const names = (q: string, intent = isPoe2Intent(q)) => findPoe2Cards(q, intent).map((c) => c.n)

  it('finds a unique, a gem, an ascendancy, a class, a keystone by name', () => {
    expect(names('what does headhunter do')).toEqual(['Headhunter'])
    expect(names('poe2 spark gem')).toEqual(['Spark'])
    expect(names('is stormweaver good')).toEqual(['Stormweaver'])
    expect(names('what ascendancies does the witch have')).toEqual(['Witch'])
    expect(names('what does ancestral bond do')).toEqual(['Ancestral Bond'])
  })

  it('apostrophes and spacing do not matter', () => {
    expect(names("what does atziris assets do")).toEqual(["Atziri's Assets"])
    expect(names("what does atziri's assets do")).toEqual(["Atziri's Assets"])
    expect(names('what does ancestralbond do')).toEqual(['Ancestral Bond'])
  })

  it('a support gem answers to its name without the I/II/III tier', () => {
    expect(names('what does mark for death do')).toEqual(['Mark for Death II'])
  })

  it('english-word names ("rage", "grace", "spark") never fire on bare mention', () => {
    expect(names('poe2 rage quit lol', false)).toEqual([])
    expect(names('poe2 have some grace', false)).toEqual([])
    expect(names('poe2 spark of joy', false)).toEqual([])
    expect(names('thank you for the spark', false)).toEqual([])
  })

  it('…but count the moment the ask is real', () => {
    expect(names('what does rage do in poe2', true)).toEqual(['Rage'])
  })

  it('a bare-mention gate is the caller-visible intent: chatter with no question stays unmatched', () => {
    expect(isPoe2Intent('poe2 hype')).toBe(false)
    expect(isPoe2Intent('whats poe2 hype')).toBe(true)
  })

  it('the longest name wins when one is wholly inside another', () => {
    __setPoe2Cards([...CARDS, { n: 'Spark of Nova', k: 'unique', x: 'x' }])
    expect(names('what does spark of nova do')).toEqual(['Spark of Nova'])
    __setPoe2Cards(CARDS)
  })

  it('no data loaded → no cards, no throw', () => {
    __setPoe2Cards([])
    expect(findPoe2Cards('what does headhunter do', true)).toEqual([])
    __setPoe2Cards(CARDS)
  })
})

describe('poe2ExactCard / stripPoe2Name', () => {
  it('whole-query names answer; sentences do not', () => {
    expect(poe2ExactCard('headhunter')?.n).toBe('Headhunter')
    expect(poe2ExactCard('Head Hunter')?.n).toBe('Headhunter')
    expect(poe2ExactCard('is headhunter good')).toBeUndefined()
  })
  it('strips the game name from a lookup', () => {
    expect(stripPoe2Name('headhunter poe2')).toBe('headhunter')
    expect(stripPoe2Name('headhunter in poe 2?')).toBe('headhunter')
    expect(stripPoe2Name('stormweaver in path of exile 2')).toBe('stormweaver')
  })
})

describe('describePoe2Card', () => {
  it('a unique reads with base, level, mods and lore', () => {
    const d = describePoe2Card(CARDS[0])
    expect(d).toContain('Headhunter — poe2 unique, Belt (Heavy Belt), req lvl 50')
    expect(d).toContain('+(40-60) to maximum Life')
    expect(d).toContain('Lore: "The head is where the Man is."')
  })
  it('a gem reads with attribute and tags', () => {
    expect(describePoe2Card(CARDS[1])).toBe('Spark — poe2 skill gem, intelligence, Spell, Projectile, Lightning: Launch a spray of sparking Projectiles.')
  })
})

describe('poe2Context', () => {
  const PRICES: Poe2Prices = {
    fetchedAt: Date.now(), league: 'Conquerors of Wraeclast', primary: 'divine', rates: { exalted: 1056, chaos: 35.44 },
    items: [{ id: 'divine', n: 'Divine Orb', v: 1 }, { id: 'exalted', n: 'Exalted Orb', v: 1 / 1056 }],
  }

  it('a matched card makes a data section naming the patch and the wiki', () => {
    __setPoe2Prices(null)
    const c = poe2Context('what does headhunter do in poe2')
    expect(c.grounded).toBe(true)
    expect(c.text).toContain('PoE2 data (poe2wiki, patch 1.0.0')
    expect(c.text).toContain('Headhunter — poe2 unique')
    expect(c.prices).toBe('')
  })

  it('an econ ask adds the prices line (league + rates) beside the cards', () => {
    __setPoe2Prices(PRICES)
    const c = poe2Context('how much is a divine poe2')
    expect(c.prices).toContain('Conquerors of Wraeclast softcore')
    expect(c.prices).toContain('1 divine = 35.4 chaos = 1056 exalted')
    expect(c.grounded).toBe(true)
    __setPoe2Prices(null)
  })

  it('a non-econ ask never gets the prices line even when the market is loaded', () => {
    __setPoe2Prices(PRICES)
    expect(poe2Context('what does headhunter do in poe2').prices).toBe('')
    __setPoe2Prices(null)
  })

  it('empty league → no prices section at all', () => {
    __setPoe2Prices(null)
    const c = poe2Context('how much is a divine poe2')
    expect(c.prices).toBe('')
    expect(c.grounded).toBe(false)
  })

  it('a miss is totally empty — no "nothing matched" line, so the search gate keeps the ask', () => {
    expect(poe2Context('what is the airspeed of a swallow poe2')).toEqual({ text: '', prices: '', patch: '', grounded: false })
  })

  it('a change ask adds the patch-note lines beside (and independent of) the card', () => {
    const c = poe2Context('was spark nerfed in 1.0')
    expect(c.patch).toContain('PoE2 patch notes (GGG; 1.0.0 posted 2026-12-08)')
    expect(c.patch).toContain('Spark: Projectiles fired at the same time')
    expect(c.text).toContain('Spark — poe2 skill gem') // the ambient name counts: a change ask is an ask
    expect(c.grounded).toBe(true)
  })

  it('a patch line alone grounds, even where no card matched (the lich ascendancy has a heading, not a card)', () => {
    const c = poe2Context('what changed for stormweaver in poe2')
    expect(c.patch).toContain('The Elemental Storm skill now deals 20% more damage')
  })

  it('no change intent → no patch section: a plain lookup never drags the notes in', () => {
    expect(poe2Context('what does spark do in poe2').patch).toBe('')
  })

  it('a change ask that matches no line gets no patch section (and is not grounded by it)', () => {
    const c = poe2Context('was the zebra boss nerfed in poe2 1.0')
    expect(c.patch).toBe('')
    expect(c.grounded).toBe(false)
  })

  it('stays within the section cap however long the cards are', () => {
    const long = { n: 'Longwinded', k: 'unique' as const, x: 'word '.repeat(2000) }
    __setPoe2Cards([...CARDS, long, { ...long, n: 'Longwinded Two' }, { ...long, n: 'Longwinded Three' }])
    expect(poe2Context('what do longwinded and longwinded two and longwinded three do').text.length).toBeLessThanOrEqual(1500)
    __setPoe2Cards(CARDS)
  })
})

// the game's keyword glossary (RePoE): plain-english names, so they only claim an ask that
// poe2 already owns AND that asks something — and the exact term beats a substring.
describe('keyword cards', () => {
  const KW: Poe2Card[] = [
    { n: 'Ignite', k: 'keyword', x: 'Ignite is an Ailment that deals Fire damage over time, and lasts for 4 seconds by default.' },
    { n: 'Freeze', k: 'keyword', x: 'Freeze is an Ailment that causes targets to be unable to move or act.' },
    { n: 'Freeze', k: 'support', t: 'Support, Cold', x: 'Supports Cold skills, adding freeze buildup.' },
    { n: 'Spirit', k: 'keyword', x: 'Spirit is a reserve of power used to maintain skills with permanent effects.' },
    { n: 'Attacks', k: 'keyword', x: 'Attacks are skills that use your weapon.' },
    { n: 'Armour Break', k: 'keyword', x: 'Armour Break removes Armour from the target.' },
  ]
  beforeAll(() => __setPoe2Cards([...CARDS, ...KW], '1.0.0', '0.5.5.10'))

  it('describes as "Term (poe2): definition", tight', () => {
    expect(describePoe2Card(KW[0])).toBe('Ignite (poe2): Ignite is an Ailment that deals Fire damage over time, and lasts for 4 seconds by default.')
  })

  it('a bare term, with or without the game named, is the keyword — and beats the same-named support gem', () => {
    expect(poe2ExactCard('freeze')?.k).toBe('keyword')
    expect(poe2ExactCard(stripPoe2Name('ignite poe2'))?.n).toBe('Ignite')
    expect(poe2KeywordCard('freeze')?.k).toBe('keyword')
    expect(poe2KeywordCard('ignite poe2')?.n).toBe('Ignite')
  })

  it('definitional wrappers still land on the exact term', () => {
    for (const q of ['what is ignite', "what's ignite?", 'what does ignite do', 'how does freeze work', 'explain spirit', 'what is armour break', 'what are attacks']) {
      expect(poe2KeywordCard(q), q).toBeDefined()
    }
    expect(poe2KeywordCard('what is ignite')?.n).toBe('Ignite')
  })

  it('an opinion or build question is not a bare term — the AI gets it, grounded', () => {
    expect(poe2KeywordCard('is ignite good')).toBeUndefined()
    expect(poe2KeywordCard('best ignite build')).toBeUndefined()
    expect(poe2KeywordCard('how does ignite scale with spell damage')).toBeUndefined()
  })

  it('findPoe2Cards: exact term answers with intent; no intent → no keyword at all', () => {
    expect(findPoe2Cards('what is ignite', true).map((c) => c.n)).toEqual(['Ignite'])
    expect(findPoe2Cards('ignite', false)).toEqual([])
    expect(findPoe2Cards('freeze', false).filter((c) => c.k === 'keyword')).toEqual([]) // the support gem of that name may still match
  })

  it('a keyword inside a longer question grounds it — but ordinary-english terms never do', () => {
    expect(findPoe2Cards('how does ignite scale with spell damage', true).map((c) => c.n)).toEqual(['Ignite'])
    expect(findPoe2Cards('what attacks hit the hardest', true)).toEqual([]) // "attacks" is an entry, but not a term to ground on
    expect(findPoe2Cards('how much spirit do i need', true).map((c) => c.n)).toEqual(['Spirit'])
    expect(findPoe2Cards('what does armour break do to bosses', true).map((c) => c.n)).toEqual(['Armour Break'])
  })

  it('an entity ask is never crowded out by a keyword riding behind it', () => {
    const names = findPoe2Cards('what does headhunter do about ignite', true).map((c) => c.n)
    expect(names[0]).toBe('Headhunter')
    expect(names).toContain('Ignite')
  })

  it('the context labels the glossary source and its version', () => {
    const c = poe2Context('what is ignite poe2')
    expect(c.grounded).toBe(true)
    expect(c.text).toContain('Ignite (poe2): Ignite is an Ailment')
    expect(c.text).toContain('glossary (RePoE 0.5.5.10')
  })

  it('exposes the cards for the trivia generators', () => {
    expect(poe2Cards('keyword')).toHaveLength(KW.filter((c) => c.k === 'keyword').length)
    expect(poe2Cards().length).toBe(CARDS.length + KW.length)
    expect(poe2Available()).toBe(false) // a handful of cards is not a quiz pool
  })
})
