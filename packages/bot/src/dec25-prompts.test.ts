// asks from chat that got a wrong or broken answer, 2026-12-22 to 12-25
import { describe, expect, it } from 'bun:test'
import { healPunctuation, sanitize } from './ai-sanitize'
import { cutDraftPrelude, cutPageChrome } from './ai-truncate'
import { isCoinAsk } from './chance'
import { referentLines } from './ai-referent'
import { isScheduleQuery } from './schedule'
import { isRngAsk, selfContext } from './self'
import { forcedOffer, searchTools } from './ai-search-gate'
import { getWeatherLine, isWeatherQuery } from './weather'

describe('weather in a game is not a forecast', () => {
  it.each(['does pokemon crystal has weather effects by default?', 'does minecraft have weather', 'what are the weather effects'])('%s', (q) => {
    expect(isWeatherQuery(q)).toBe(false)
    expect(getWeatherLine(q)).toBe('')
  })
  it('a real place still is', () => { expect(isWeatherQuery('weather in kyoto')).toBe(true); expect(isWeatherQuery('weather winnipeg')).toBe(true) })
})

describe('the bot\'s own dice', () => {
  it.each(['do you have an RNG generator', 'are your coin flips rigged', 'is your rng real', 'how do you do rng'])('%s', (q) => {
    expect(isRngAsk(q)).toBe(true)
    expect(selfContext(q)).toContain('real rng')
  })
  it('"do you?" right after chat asked it', () => {
    expect(isRngAsk('do you?', ['not biast at all HEH', 'does he even has a RNG generator?', '!b coin flip head dongblob stays', 'heads. dongblob stays'])).toBe(true)
    expect(isRngAsk('do you?', ['i like soup'])).toBe(false)
  })
  it('a roll, a coin or a shop reroll is not one', () => {
    for (const q of ['roll a d20', 'coin flip', 'do you think he should reroll', 'is it random which hero i get']) expect(isRngAsk(q)).toBe(false)
    expect(isCoinAsk('coin flip heads= this coin flip is rigged')).toBe(true)
  })
  it('"whats new in yourself" is about the bot', () => { expect(selfContext('whats new in yourself?')).toContain('About yourself') })
})

it('"strim" is a stream', () => {
  for (const q of ['strim prediction', 'when will kripp strim again']) expect(isScheduleQuery(q)).toBe(true)
})

it('"fact check" points at the last thing said', () => {
  const now = Date.now()
  expect(referentLines('fact check', [{ user: 'mellen', text: 'api is more expensive than sub', ts: now }], { botName: 'bazaarinfo', now })).toEqual(['api is more expensive than sub'])
})

describe('notes to itself and page text stay out', () => {
  it.each([
    ['Got what I need from the first search. preconstructed decks exist in the store', 'preconstructed decks exist in the store'],
    ['Got what I need - some active codes exist right now', 'some active codes exist right now'],
    ['This is a real death - treat it straight, no punchline about it. clint eastwood died tuesday at 96', 'clint eastwood died tuesday at 96'],
    ["I know this one cold without needing to verify further - it's a well-known dev story, not a Bazaar fact. creepers exist because of a pig model", 'creepers exist because of a pig model'],
    ["Based on what I've got: oldboy's sitting at 8.3 on imdb", "oldboy's sitting at 8.3 on imdb"],
    ['just a vibe check. light nudge toward actual content: alright, dungeons 2 got a patch', 'alright, dungeons 2 got a patch'],
  ])('%s', (said, kept) => { expect(cutDraftPrelude(said)).toBe(kept) })
  it('an answer that only sounds like one is kept', () => {
    for (const r of ['got what i need from that vendor and left', 'this is a joke deck and it wins', 'i know this song, its gimme shelter']) expect(cutDraftPrelude(r)).toBeNull()
  })
  it('page chrome', () => {
    expect(cutPageChrome('matthew mcconaughey wins Loading comments...')).toBe('matthew mcconaughey wins')
    expect(cutPageChrome('LICK festival is on Expand (less)')).toBe('LICK festival is on')
  })
  it('the ask is not read back', () => {
    expect(sanitize("Gaea's Cradle, Urza's Saga printing - you asked how much it's worth: $1696.21.").text).toBe("Gaea's Cradle, Urza's Saga printing: $1696.21.")
  })
  it('punctuation left by a removed name', () => {
    expect(healPunctuation("rng's unbiased, - just two separate flips")).toBe("rng's unbiased - just two separate flips")
    expect(healPunctuation('useful enough for you,?')).toBe('useful enough for you?')
    expect(healPunctuation('hold on... what')).toBe('hold on... what')
  })
})

describe('an offered search it may not skip', () => {
  it.each(['what is skydive', 'whats opencode?', 'what is wyse vt420', 'does pokemon crystal has weather effects by default?', 'what is the land called in poe2 ?', 'do you know any kinda famous pokemon crystal mods ?'])('%s', (q) => { expect(forcedOffer(q)).toBe(true) })
  it('talk about us stays talk', () => {
    for (const q of ['whos a good boy?', 'whats my name', 'whats up', 'who are they', 'minecraft or deadlock?', 'time for some minecraft?', 'what would you play in poe2']) expect(forcedOffer(q)).toBe(false)
  })
})

it('a search blocks known bad sites, or keeps to a game\'s own, never both', () => {
  expect(searchTools(null)[0]).toHaveProperty('blocked_domains')
  expect(searchTools('poe2')[0]).toHaveProperty('allowed_domains')
  expect(searchTools('poe2')[0]).not.toHaveProperty('blocked_domains')
})
