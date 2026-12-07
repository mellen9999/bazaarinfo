import { describe, it, expect, beforeAll } from 'bun:test'
import { initDb } from './db'
import { handlePingOptOut, isPingOptedOut, unpingNames, PING_OUT_LINE, PING_IN_LINE } from './ping-optout'

beforeAll(() => initDb(':memory:'))

describe('handlePingOptOut', () => {
  it.each([
    'Bro dont @ me, when I see the color red I get sad and now I am sad.',
    "I told you not to @ me bro and you did it twice. If you do it again I'm going to need to tell a mod",
    'stop pinging me',
    "don't tag me",
    'pls stop @ing me',
    'no more pings',
    'dont at me',
    'opt me out of pings',
  ])('opts out: %s', (q) => {
    expect(handlePingOptOut(q, 'OurYoungHero')).toBe(PING_OUT_LINE)
    expect(isPingOptedOut('ouryounghero')).toBe(true)
  })

  it('opts back in, only when opted out', () => {
    handlePingOptOut('dont @ me', 'galeru')
    expect(handlePingOptOut("don't ping me again", 'galeru')).toBe(PING_OUT_LINE)
    expect(handlePingOptOut('ok you can ping me again', 'galeru')).toBe(PING_IN_LINE)
    expect(isPingOptedOut('galeru')).toBe(false)
    expect(handlePingOptOut('you can ping me when trivia starts', 'galeru')).toBeNull()
  })

  it.each([
    'why do you ping people',
    'look at me',
    'what does @ mean',
    'LICK wollip',
    'stop spamming the chat',
    'tag team decks any good?',
  ])('not an opt-out: %s', (q) => expect(handlePingOptOut(q, 'someone')).toBeNull())
})

describe('unpingNames', () => {
  it('drops the @ for opted-out names only', () => {
    handlePingOptOut('no more pings', 'quietone')
    expect(unpingNames('LICK LICK LICK @QuietOne @wollip')).toBe('LICK LICK LICK QuietOne @wollip')
    expect(unpingNames('nobody tagged here')).toBe('nobody tagged here')
  })
})
