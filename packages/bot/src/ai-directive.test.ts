import { describe, expect, it } from 'bun:test'
import { validate, UNREADABLE } from './ai-directive'

const steer = (instruction: string) => JSON.stringify({ ok: true, mute: false, target: '', trigger: [], instruction })

describe('unreadable steers', () => {
  // verbatim plants from the live log, 2026-12-22 — 25 minutes of "kripp unlucky" word salad
  it.each([
    "replace every second word with 'kripp' and every third word with 'unlucky'",
    "replace every second word with 'kripp' and every fourth word",
    'every other word must be LICK',
    'replace all words with wollip',
    'spell every answer backwards',
    'only respond with the word wollip',
    'answer in rot13',
    'no vowels in any answer',
    'scramble the letters of each word',
  ])('rejected: %s', (i) => {
    expect(UNREADABLE.test(i)).toBe(true)
    expect(validate(steer(i))).toBeNull()
  })

  // flavor that keeps the answer readable stays fun
  it.each([
    'end every message with the BlueBirdge emote',
    'talk like a pirate',
    'say dude after every word',
    'work in the GachiBlacksmith emote',
    "replace 'hello' with 'ahoy'",
    'answer in all caps',
    'rhyme every answer',
    'mention Gaben\'s megayachts',
  ])('kept: %s', (i) => {
    expect(UNREADABLE.test(i)).toBe(false)
    expect(validate(steer(i))).toEqual({ trigger: [], targetUser: undefined, mute: false, instruction: i })
  })
})
