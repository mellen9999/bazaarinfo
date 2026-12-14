import { describe, expect, it } from 'bun:test'
import { DICE_HEAD, findWrongRolls, getDiceLine, isRollAsk, parseDice, rollDice } from './dice'

const fixed = (...seq: number[]) => {
  let i = 0
  return () => seq[i++ % seq.length]
}

describe('isRollAsk', () => {
  // real asks from nl_kripp chat, 2026-11-29 → 12-14
  for (const q of [
    'I cast glomp on mellen, roll for crit',
    'I cast Bedge on SleepyShaman___ Roll them bones and put him to sleep!',
    'roll a d20',
    'Roll my saving throw, you can\'t just call it without my saving throw! Madge',
    'i cast pepperoni on SleepyShaman roll',
    'Give dongblob real rolls. Don\'t be biased. Madge',
    'Roll a d20 and attack tsukinami_ with 3 d6\'s. Fireball!',
    'make a saving throw',
    'd20',
    '2d6?',
  ]) it(`rolls: ${q}`, () => expect(isRollAsk(q)).toBe(true))

  for (const q of [
    'what did the turbo button on controllers do?',
    'kripp is on a roll tonight',
    'rock and roll is dead',
    'egg roll or spring roll',
    'roll call, who is here',
    'he got rick rolled lol',
    '*eyeroll*',
    'the d2 meta is wild',
    'patrolling the lounge',
    'should i reroll here',
    'should he roll the shop for a weapon',
    'how much does a reroll cost',
    'free rolls are huge on vanessa',
    'kripp roll again',
  ]) it(`no roll: ${q}`, () => expect(isRollAsk(q)).toBe(false))
})

describe('parseDice', () => {
  it('defaults to a d20', () => expect(parseDice('roll for crit')).toEqual([{ count: 1, sides: 20 }]))
  it('reads counts and spaced counts', () =>
    expect(parseDice('Roll a d20 and attack with 3 d6\'s')).toEqual([{ count: 1, sides: 20 }, { count: 3, sides: 6 }]))
  it('reads a 1-N range as a die', () => expect(parseDice('roll 1-100')).toEqual([{ count: 1, sides: 100 }]))
  it('reads 2d8', () => expect(parseDice('roll 2d8 dmg')).toEqual([{ count: 2, sides: 8 }]))
  it('ignores non-standard dice and silly counts', () =>
    expect(parseDice('roll 99d6 and a d7')).toEqual([{ count: 1, sides: 20 }]))
})

describe('rollDice', () => {
  it('stays in range and is not stuck on the extremes', () => {
    const seen = new Set<number>()
    for (let i = 0; i < 4000; i++) {
      const [r] = rollDice([{ count: 1, sides: 20 }])
      expect(r.total).toBeGreaterThanOrEqual(1)
      expect(r.total).toBeLessThanOrEqual(20)
      seen.add(r.total)
    }
    expect(seen.size).toBe(20)
  })
  it('sums multiple dice', () => {
    expect(rollDice([{ count: 3, sides: 6 }], fixed(2, 5, 4))[0]).toEqual({ count: 3, sides: 6, rolls: [2, 5, 4], total: 11 })
  })
})

describe('getDiceLine', () => {
  it('is empty for a non-roll ask', () => expect(getDiceLine('whats the best mak build')).toBe(''))
  it('states the roll and that a mid roll is no crit', () => {
    const line = getDiceLine('roll for crit', fixed(14))
    expect(line).toContain(DICE_HEAD)
    expect(line).toContain('d20 → 14.')
    expect(line).toContain('a 14 is neither')
  })
  it('names a real nat 20', () => expect(getDiceLine('roll', fixed(20))).toContain('this one IS a nat 20'))
  it('lists every die', () =>
    expect(getDiceLine('roll a d20 and 3 d6', fixed(7, 2, 5, 4))).toContain('d20 → 7. 3d6 → 2+5+4 = 11.'))
})

describe('findWrongRolls', () => {
  const ctx = (q: string, ...seq: number[]) => `stuff\n---\n[USER]: x${getDiceLine(q, fixed(...seq))}\nmore`

  it('passes without a Dice section', () => expect(findWrongRolls('rolls a nat 20', 'no dice here')).toEqual([]))
  it('passes the real roll', () => {
    expect(findWrongRolls('rolls a 14. glomp lands but no crit', ctx('roll for crit', 14))).toEqual([])
    expect(findWrongRolls('rolling d20... nat 20, crit confirmed', ctx('roll', 20))).toEqual([])
    expect(findWrongRolls('nat 1, sleepyshaman stays awake', ctx('roll', 1))).toEqual([])
  })
  it('catches an invented number', () =>
    expect(findWrongRolls('rolls a 17, clean hit', ctx('roll', 14))).toEqual(['rolls a 17']))
  it('catches an invented nat', () =>
    expect(findWrongRolls('rolling d20 for glomp resistance... nat 1. fully glomped', ctx('roll', 9))).toEqual(['nat 1']))
  it('catches a crit the d20 didnt land', () => {
    expect(findWrongRolls('rolls... critical success, devoneir gets hugged', ctx('roll', 12))).toEqual(['critical success'])
    expect(findWrongRolls('crit fail on the pants', ctx('roll', 12))).toEqual(['crit fail'])
  })
  it('passes totals and faces of multi-dice', () =>
    expect(findWrongRolls('d20 rolled 7, the d6s rolled 11 total', ctx('roll a d20 and 3 d6', 7, 2, 5, 4))).toEqual([]))
})
