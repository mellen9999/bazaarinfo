import { describe, expect, it, beforeEach } from 'bun:test'
import { __setPoe2Cards, type Poe2Card } from './poe2'
import { POE2_GENERATORS, poe2TriviaReady } from './poe2-trivia'

// the guarded generators are what trivia.ts registers — test those, not the raw exports
const g = (name: string) => POE2_GENERATORS.find((x) => x.name === name)!
const genPoe2BaseQuestion = g('genPoe2BaseQuestion')
const genPoe2FlavourQuestion = g('genPoe2FlavourQuestion')
const genPoe2AscendancyQuestion = g('genPoe2AscendancyQuestion')
const genPoe2GemQuestion = g('genPoe2GemQuestion')
const genPoe2KeystoneQuestion = g('genPoe2KeystoneQuestion')
const genPoe2CurrencyQuestion = g('genPoe2CurrencyQuestion')

// Deterministic PoE2 rounds hold the same bar as the other game families: one crisp answer,
// never visible in its own question, and a candidate with two right answers is dropped.

const CARDS: Poe2Card[] = [
  { n: 'Headhunter', k: 'unique', b: 'Belt (Heavy Belt)', l: 'The head is where the Man is, and the Man is a long way down.' },
  { n: 'Skysliver', k: 'unique', b: 'Boots (Lattice Sandals)', l: 'Mourn the sky that once was yours, and forget the earth.' },
  // a base type shared by many uniques is fine as the ANSWER
  { n: 'Coiled Hoop', k: 'unique', b: 'Ring (Gold Ring)', l: 'A circle has no end, and neither does the greed that wears it.' },
  { n: 'Sunblast', k: 'unique', b: 'Ring (Gold Ring)', l: 'A circle has no end, and neither does the greed that wears it.' }, // same lore as Coiled Hoop
  { n: 'Gold Digger', k: 'unique', b: 'Ring (Gold Ring)', l: 'Quiet hands dig deep.' }, // name + base share a word; lore too short
  { n: 'Cut Off', k: 'unique', b: 'Gloves (Iron Gauntlets)', l: 'Cut short and trailing off into…' }, // truncated flavour is half a clue
  { n: 'Nameless Hat', k: 'unique', b: 'Helmet (Hat)', l: 'The Nameless Hat knows nothing of its own name, and wears it badly.' }, // lore names the answer
  { n: 'Twin', k: 'unique', b: 'Belt (Rope Belt)', l: 'One of two stories told on a rainy night in the harbour.' },
  { n: 'Twin', k: 'unique', b: 'Belt (Chain Belt)', l: 'The other of two stories told on a rainy night at the harbour.' }, // same NAME, two bases
  { n: 'Spark', k: 'gem', x: 'Launch a spray of crackling Projectiles that ricochet off walls.' },
  { n: 'Ember Fusillade', k: 'gem', x: 'Fire a volley of Fusillade bolts at the nearest enemies.' }, // blurb names the gem
  { n: 'Frost Wall', k: 'gem', x: 'Conjure a wall of ice that blocks enemies and shatters on impact.' },
  { n: 'Twin Frost', k: 'gem', x: 'Conjure a wall of ice that blocks enemies and shatters on impact.' }, // same blurb as Frost Wall
  { n: 'Ice Nova', k: 'gem', x: 'Release a nova of ice in every direction around you.' },
  { n: 'Blasphemy', k: 'meta', x: 'Turn socketed Curse skills into vile Auras, applying their effects to nearby enemies.' },
  { n: 'Mark for Death II', k: 'support', x: 'Supports Mark Skills, letting them kill the marked enemy sooner.' },
  { n: 'Avatar of Fire', k: 'keystone', x: '75% of Damage Converted to Fire Damage; Deal no Non-Fire Damage' }, // names itself
  { n: 'Resolute Technique', k: 'keystone', x: 'Your hits can not be Evaded; Never deal Critical Hits to anything' },
  { n: 'Chaos Inoculation', k: 'keystone', x: 'Maximum Life becomes 1; Immune to Chaos Damage and bleeding' },
  { n: 'Eldritch Battery', k: 'keystone', x: 'Spend Energy Shield before Mana for Skill costs; double the Energy Shield' },
  { n: 'Orb of Alchemy', k: 'currency', x: 'Upgrades a Normal or Magic item to a Rare item with 4 random modifiers' },
  { n: 'Orb of Fusing', k: 'currency', x: 'Upgrades a Normal or Magic item to a Rare item with 4 random modifiers' }, // same text
  { n: 'Regal Orb', k: 'currency', x: 'Upgrades a Magic item to a Rare item, adding 1 modifier' },
  { n: 'Chance Orb', k: 'currency', x: 'Unpredictably either upgrades a Normal item or destroys it; Right click: stitched' },
  { n: 'Gold', k: 'currency', x: 'Can be spent at Vendors, always and forever.' },
  { n: 'Stormweaver', k: 'ascendancy', b: 'Sorceress' },
  { n: 'Witchhunter', k: 'ascendancy', b: 'Mercenary' }, // "witch" in the name, not in the answer
  { n: 'Lich', k: 'ascendancy', b: 'Witch' },
  { n: 'Shared Path', k: 'ascendancy', b: 'Ranger' },
  { n: 'Shared Path', k: 'ascendancy', b: 'Monk' }, // listed under two classes
  { n: 'Sorceress', k: 'class', x: 'ascendancies: Stormweaver' },
]

const draw = <T>(gen: () => T | null, n = 200): T[] => {
  const out: T[] = []
  for (let i = 0; i < n; i++) {
    const q = gen()
    if (q) out.push(q)
  }
  return out
}

beforeEach(() => __setPoe2Cards(CARDS))

describe('poe2 trivia generators', () => {
  it('base question: unique → its base type, never a shared-name unique or a self-naming base', () => {
    const qs = draw(genPoe2BaseQuestion)
    expect(qs.length).toBeGreaterThan(0)
    const answers = new Set(qs.map((q) => q.answer))
    expect(answers.has('Heavy Belt')).toBe(true)
    expect(answers.has('Gold Ring')).toBe(true) // shared base as the ANSWER is fine
    for (const q of qs) {
      expect(q.question).not.toContain('Twin') // two bases for one name
      expect(q.question).not.toContain('Gold Digger') // "gold" is in the answer
      expect(q.question).not.toContain('Nameless Hat') // name is the base
    }
  })

  it('flavour question: needs a whole, unique line that does not name its unique', () => {
    const qs = draw(genPoe2FlavourQuestion)
    expect(qs.length).toBeGreaterThan(0)
    for (const q of qs) {
      expect(['Headhunter', 'Skysliver']).toContain(q.answer) // lore shared / short / truncated / self-naming all dropped
      expect(q.question).not.toContain('…')
    }
  })

  it('ascendancy question: answers the class, drops an ascendancy listed under two', () => {
    const qs = draw(genPoe2AscendancyQuestion)
    expect(qs.length).toBeGreaterThan(0)
    for (const q of qs) {
      expect(q.question).not.toContain('Shared Path')
      expect(['Sorceress', 'Mercenary', 'Witch']).toContain(q.answer)
    }
    expect(qs.find((q) => q.question.includes('Stormweaver'))?.answer).toBe('Sorceress')
    expect(qs.find((q) => q.question.includes('Witchhunter'))?.answer).toBe('Mercenary')
  })

  it('gem question: skill + meta gems only, identical blurbs dropped, no name in the blurb', () => {
    const qs = draw(genPoe2GemQuestion)
    expect(qs.length).toBeGreaterThan(0)
    for (const q of qs) {
      expect(['Spark', 'Ice Nova', 'Blasphemy']).toContain(q.answer) // Ember Fusillade names itself; Frost Wall/Twin Frost share a blurb; support excluded
    }
    expect(qs.some((q) => q.answer === 'Spark')).toBe(true)
  })

  it('keystone question: a text that names its keystone is never asked', () => {
    const qs = draw(genPoe2KeystoneQuestion)
    expect(qs.length).toBeGreaterThan(0)
    for (const q of qs) {
      expect(q.answer).not.toBe('Avatar of Fire')
      expect(['Resolute Technique', 'Chaos Inoculation', 'Eldritch Battery']).toContain(q.answer)
    }
  })

  it('currency question: duplicate / boilerplate / stitched descriptions are dropped', () => {
    const qs = draw(genPoe2CurrencyQuestion)
    expect(qs.length).toBeGreaterThan(0)
    for (const q of qs) {
      expect(q.answer).toBe('Regal Orb') // Alchemy+Fusing share text, Chance is stitched, Gold is vendor boilerplate
    }
  })

  it('answers accept the apostrophe-less spelling', () => {
    __setPoe2Cards([
      ...CARDS,
      { n: "Atziri's Assets", k: 'keystone', x: 'Spend a vast fortune to find a reward at the end of the vault run' },
    ])
    const q = draw(genPoe2KeystoneQuestion, 300).find((x) => x.answer === "Atziri's Assets")
    expect(q?.accepted).toEqual(["Atziri's Assets", 'Atziris Assets'])
  })

  it('every generator obeys the universal free-win guard', () => {
    for (const gen of POE2_GENERATORS) {
      for (const q of draw(gen, 120)) {
        const hay = q.question.toLowerCase()
        expect(hay.includes(q.answer.toLowerCase()), `${gen.name} leaked its answer`).toBe(false)
        for (const a of q.accepted) if (a.length > 3) expect(hay.includes(a.toLowerCase()), `${gen.name} leaked ${a}`).toBe(false)
      }
    }
  })

  it('catches a stem of the answer ("Burning" in the clue for a gem named Burn)', () => {
    __setPoe2Cards([{ n: 'Burn Baby', k: 'gem', x: 'Sets everything in front of you burning with a vengeance.' }])
    expect(draw(genPoe2GemQuestion)).toEqual([])
  })

  it('a wiki line-wrap "; " mid-sentence is read as one sentence', () => {
    __setPoe2Cards([{ n: 'Steady Oath', k: 'keystone', x: '25% more Skill Speed while you stand still and you have; a Martial Weapon equipped' }])
    const q = genPoe2KeystoneQuestion()
    expect(q?.question).toContain('and you have a Martial Weapon')
  })

  it('every question is one line of plain text a chatter can read', () => {
    for (const gen of POE2_GENERATORS) {
      for (const q of draw(gen, 60)) expect(q.question).not.toMatch(/[\n\r<>]/)
    }
  })

  it('with no cards every generator returns null, never throws', () => {
    __setPoe2Cards([])
    for (const gen of POE2_GENERATORS) expect(gen()).toBeNull()
  })

  it('readiness needs a real pool of cards, not a handful', () => {
    expect(poe2TriviaReady()).toBe(false) // 9 uniques + 5 gems
    __setPoe2Cards(Array.from({ length: 30 }, (_, i) => ({ n: `Unique ${i}`, k: 'unique' as const, b: 'Belt (Heavy Belt)' })))
    expect(poe2TriviaReady()).toBe(true)
    __setPoe2Cards([])
    expect(poe2TriviaReady()).toBe(false)
  })
})
