import { describe, expect, it } from 'bun:test'
import { groundMemo, isGrounded, isJunkNote, memoClauses } from './people-notes'

describe('a note needs a line behind it', () => {
  it('keeps what they said, drops what the bot made up', () => {
    expect(isGrounded('mains vanessa', 'i main vanessa btw')).toBe(true)
    expect(isGrounded('has a cat named mochi', 'my cat mochi is asleep')).toBe(true)
    expect(isGrounded('preferred nickname: don pond', 'who has the best build')).toBe(false)
    expect(isGrounded('goes by al', 'call me al')).toBe(true)
    expect(isGrounded('goes by al', 'who is that')).toBe(false)
    expect(isGrounded('preferred nickname is "don pond"', 'call me don pond one more time')).toBe(false)
    expect(isGrounded('keeps asking "whos there"', 'whos there?')).toBe(false)
    expect(isGrounded('complains every day', 'i complain like everyday')).toBe(true)
  })
  it("knows the note writer's own chatter", () => {
    for (const n of ['The conversation only contains:', 'User said:', 'no output', "I've analyzed the exchange", 'A bot response that references']) expect(isJunkNote(n)).toBe(true)
    for (const n of ['mains vanessa', 'from ohio', 'has a cat named mochi', 'thinks burn is op', 'works at a bot company']) expect(isJunkNote(n)).toBe(false)
  })
  it('a memo loses the clauses nothing backs, and the ones they denied', () => {
    const lines = ['how do rat mechanics work', 'my throat is sore']
    expect(groundMemo('asks about rat mechanics, always says "flamingos", sore throat', lines)).toBe('asks about rat mechanics, sore throat')
    expect(groundMemo('asks about rat mechanics, sore throat', lines, ['sore throat catchphrase'])).toBe('asks about rat mechanics')
    expect(memoClauses('likes "cats, dogs" (a lot, really), rats')).toEqual(['likes "cats, dogs" (a lot, really)', 'rats'])
  })
})
