// a meaning made up for something chat said: what the ask points at, and when it must be looked up
import { describe, expect, it } from 'bun:test'
import { referentLines } from './ai-referent'
import { forcedOffer, isMeaningAsk } from './ai-search-gate'
import { isPriceAsk } from './mtg-ask'

const at = Date.now()
const line = (user: string, text: string) => ({ user, text, ts: at }) as any
const opts = { botName: 'bazaarinfo', now: at }

describe('a word from chat', () => {
  it('asked for its lore or meaning is looked up', () => {
    for (const q of ['what was the lore of that heron gang i mentioned?', 'what does skibidi mean', "what's the meaning of gyatt", 'what does poe stand for']) expect(forcedOffer(q)).toBe(true)
  })
  it('the bot, its people and a bare pointer are not', () => {
    for (const q of ['what does that mean', 'what do you mean by that', 'whats the meaning of your name', 'what did chat mean by that']) expect(isMeaningAsk(q)).toBe(false)
  })
})

describe('"fact check"', () => {
  const ring = [line('mossy_oak', 'monkeys typing forever will write a play'), line('pondkeeper', '!b what about the library of babel'), line('bazaarinfo', 'babel contains every possible book'), line('mossy_oak', '!b \u{E0000}'), line('mossy_oak', 'its a thing'), line('mossy_oak', '!b fact check')]
  it("points at the newest claims, the bot's own included, and never at an empty line", () => {
    expect(referentLines('fact check', ring, opts)).toEqual(['what about the library of babel', 'babel contains every possible book', 'its a thing'])
  })
  it('invisible characters are not a claim', () => {
    expect(referentLines('fact check', [line('a', '\u{E0105}\u{E01A5} \u{E0000}')], opts)).toEqual([])
  })
})

describe('how much', () => {
  it('of something is an amount, not a card price', () => {
    for (const q of ['how much sleep is very good?', 'how much water should i drink', 'how much protein do i need']) expect(isPriceAsk(q)).toBe(false)
    for (const q of ['how much is black lotus', 'how much is sleep worth', 'how much does sol ring cost', 'how much gold is a divine worth', 'price of sleep']) expect(isPriceAsk(q)).toBe(true)
  })
})
