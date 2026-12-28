import { describe, expect, it } from 'bun:test'
import { emoteAsWord, groundMemo, isGameMove, isGrounded, isJunkNote, isPassing, memoClauses, withoutEmotes } from './people-notes'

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
    const recent = ['how do rat mechanics work', 'which swamp frog is best']
    expect(groundMemo('asks about rat mechanics, always says "flamingos", swamp frogs', { recent, all: [] })).toBe('asks about rat mechanics, swamp frogs')
    expect(groundMemo('asks about rat mechanics, swamp frogs', { recent, all: [], denied: ['swamp frog catchphrase'] })).toBe('asks about rat mechanics')
    expect(memoClauses('likes "cats, dogs" (a lot, really), rats')).toEqual(['likes "cats, dogs" (a lot, really)', 'rats'])
  })
  it('one line is not a habit, two are', () => {
    const all = ['bro the pond is cold', '!b deep fishing', 'just deep fishing again', 'deep fishing all night']
    const memo = 'asks about lures, repeats "deep fishing" and says "bro the pond is cold."'
    expect(groundMemo(memo, { recent: ['which lures for trout'], all })).toBe('asks about lures, repeats "deep fishing"')
    // the same line typed with and without the command is still one line
    expect(groundMemo('says "pond is cold"', { recent: [], all: ['pond is cold', '!b pond is cold'] })).toBe('')
    // an old one-off topic goes, a recent one stays
    expect(groundMemo('asks about harps, asks about lures', { recent: ['which lures for trout'], all: ['are harps loud'] })).toBe('asks about lures')
  })
  it('moods and health never make it into a memo', () => {
    const all = ['sage tea for a sore throat', 'sore throat again, sage tea']
    expect(groundMemo('sage tea for sore throats, asks about lures', { recent: ['lures'], all })).toBe('asks about lures')
    expect(isPassing('mains vanessa')).toBe(false)
  })
  it('an emote is never a title', () => {
    const isEmote = (w: string) => ['SmadgeL', 'KEKW', 'Bazaar'].includes(w)
    expect(withoutEmotes("i'm mad at the movie SmadgeL because KEKW Bazaar", isEmote)).toBe("i'm mad at the movie because Bazaar")
    expect(emoteAsWord('says movies like SmadgeL are bad', isEmote)).toBe(true)
    expect(emoteAsWord('spams KEKW', isEmote)).toBe(false)
    expect(emoteAsWord('plays the Bazaar', isEmote)).toBe(false)
  })
  it('a dice move is a bit, not a fact', () => {
    expect(isGameMove('i chug a tall beer and burp at the dragon. roll')).toBe(true)
    expect(isGameMove('i love spring rolls')).toBe(false)
  })
})
