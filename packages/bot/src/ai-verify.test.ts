import { describe, expect, it } from 'bun:test'
import { findUngroundedStats, findHeroItemClaims, correctClockClaim, findWrongClockTimes, extractBoardLine, deniesBoardSight, findLiveTierClaims, isDashClause, monotonyStreak, fixatedPhrases } from './ai-verify'
import { POE2_STAT_WORDS } from './stat-words'

const CARD = 'Game data:\nPumpkin (Vanessa, Medium) — Heal 30/45/60. Cooldown 7 seconds.\n---\n[USER]: what does pumpkin do'

describe('findUngroundedStats — numbers checked against the injected card', () => {
  it('passes numbers that come straight off the card', () => {
    expect(findUngroundedStats('pumpkin heals 60 at diamond on a 7 second cooldown', CARD)).toEqual([])
  })

  it('catches a number invented on top of real data', () => {
    expect(findUngroundedStats('pumpkin heals 85 at diamond', CARD)).toEqual(['85'])
  })

  it('reports every bad number, not just the first', () => {
    const bad = findUngroundedStats('deals 91 damage and 84 burn', CARD).sort()
    expect(bad).toEqual(['84', '91'])
  })

  it('ignores numbers that are not stat claims', () => {
    expect(findUngroundedStats("reacher season 2 is better, and it's $20 on steam", CARD)).toEqual([])
    expect(findUngroundedStats('run 2 of these and you win day 9', CARD)).toEqual([])
  })

  it('does not flag a year sitting next to a stat word', () => {
    expect(findUngroundedStats('the 2025 damage rework changed it', CARD)).toEqual([])
  })

  it('allows arithmetic the model derived from a grounded number', () => {
    expect(findUngroundedStats('about 7.5 damage a second', CARD)).toEqual([])
  })

  it('reads stat-first phrasing too', () => {
    expect(findUngroundedStats('cooldown of 3 seconds', CARD)).toEqual(['3'])
    expect(findUngroundedStats('cooldown of 7 seconds', CARD)).toEqual([])
  })

  it('grounds against the whole context, not only the card block', () => {
    const ctx = `${CARD}\nTrivia standings: bob 42 points`
    expect(findUngroundedStats('bob is on 42 damage worth of points', ctx)).toEqual([])
  })
})

const BOARD = 'Live board (nl_kripp, background — reference ONLY when it genuinely fits): Flame Skirt, Pyro x2, Bar of Gold; skills: Ignition. Card names are real detections; live tiers/enchantments are NOT known — never state or guess them.'

describe('board sight — the bot is a viewer with the overlay, not a blind one', () => {
  it('pulls the board line back out of an assembled context', () => {
    expect(extractBoardLine(`Recent chat:\nbob: hi\n${BOARD}\nStream: nl_kripp is LIVE right now.`)).toBe(BOARD)
    expect(extractBoardLine('no board here')).toBe('')
  })

  it('catches every way the model says it is blind', () => {
    expect(deniesBoardSight('i only see chat, not his board')).toBe(true)
    expect(deniesBoardSight("i can't actually see your board, just chat")).toBe(true)
    expect(deniesBoardSight('no eyes on the board, someone else will have to call it')).toBe(true)
    expect(deniesBoardSight('someone with eyes on the stream will have to make that call')).toBe(true)
    expect(deniesBoardSight('not connected enough to see whatever that overlay is')).toBe(true)
  })

  it('leaves an ordinary board comment alone', () => {
    expect(deniesBoardSight('that skirt is doing a lot of work on the left')).toBe(false)
    expect(deniesBoardSight('i see what he is going for there')).toBe(false)
  })

  it('catches a tier pinned to a card that is only known by name', () => {
    expect(findLiveTierClaims('that gold Flame Skirt is carrying the run', BOARD)).toEqual(['Flame Skirt'])
    expect(findLiveTierClaims('Bar of Gold is probably diamond by now', BOARD)).toEqual(['Bar of Gold'])
  })

  it('does not flag board talk that stays on names', () => {
    expect(findLiveTierClaims('Flame Skirt plus double Pyro is a lot of burn', BOARD)).toEqual([])
    // "Bar of Gold" contains a tier word in its own name — that must not count as a claim
    expect(findLiveTierClaims('Bar of Gold is on the board', BOARD)).toEqual([])
  })

  it('does nothing without a board in context', () => {
    expect(findLiveTierClaims('that gold Flame Skirt is carrying', '')).toEqual([])
  })
})

describe('monotonyStreak — the metronome is the tell, not the em-dash', () => {
  const dash = (s: string) => `${s} is doing real work here — that is the whole build in one card`
  const plain = 'stack shield and let the fountain math grind them out'

  it('recognises the shape', () => {
    expect(isDashClause(dash('flame skirt'))).toBe(true)
    expect(isDashClause(plain)).toBe(false)
    // a dash with nothing substantial on one side is a different sentence, not the pattern
    expect(isDashClause('nope — no')).toBe(false)
  })

  // shipped replies carry " - " since the glyph went keyboard-plain (plainDashes); the
  // streak is the same shape and must still be counted, while a hyphenated word is not
  it('recognises the shape with a plain hyphen too', () => {
    expect(isDashClause('flame skirt is doing real work here - that is the whole build in one card')).toBe(true)
    expect(isDashClause('the re-roll button is the whole build in one card, use it')).toBe(false)
    expect(monotonyStreak([dash('a'), 'stack shield and let it grind - that is the run in one line'])).toBe(2)
  })

  it('counts only the unbroken run at the newest end', () => {
    expect(monotonyStreak([])).toBe(0)
    expect(monotonyStreak([plain, dash('a'), dash('b')])).toBe(2)
    expect(monotonyStreak([dash('a'), dash('b'), plain])).toBe(0)
    expect(monotonyStreak([dash('a'), dash('b'), dash('c')])).toBe(3)
  })
})

describe('correctClockClaim — a weekday claim is always checkable', () => {
  const ctx = 'Right now: wednesday 12 aug 2026, 17:42 UTC.'

  it('repairs the wrong day', () => {
    expect(correctClockClaim('today is monday', ctx)!.text).toBe('today is wednesday')
    expect(correctClockClaim("today's tuesday, chat", ctx)!.text).toBe("today's wednesday, chat")
  })

  it('only rewrites the day inside the claim, never another one in the sentence', () => {
    const r = correctClockClaim("next stream is thursday, and today's monday", ctx)!
    expect(r.text).toBe("next stream is thursday, and today's wednesday")
    expect(r.day).toBe('wednesday')
  })

  it('passes the right day', () => {
    expect(correctClockClaim("today's wednesday", ctx)).toBeNull()
    expect(correctClockClaim('it is Wednesday', ctx)).toBeNull()
  })

  it('leaves any weekday that is not a claim about today alone', () => {
    expect(correctClockClaim('next stream is thursday', ctx)).toBeNull()
    expect(correctClockClaim('he streamed monday and friday last week', ctx)).toBeNull()
  })

  it('does nothing without a clock line', () => {
    expect(correctClockClaim('today is monday', 'no clock here')).toBeNull()
  })
})

describe('findHeroItemClaims — item ownership against the dump', () => {
  const CARDS: Record<string, string[]> = {
    proboscis: ['Common'],
    toolbox: ['Stelle'],
    'pasta maker': ['Jules'],
    'cooling fan': ['Dooley'],
    pumpkin: ['Vanessa'],
  }
  const HEROES: Record<string, string> = { vanessa: 'Vanessa', dooley: 'Dooley', mak: 'Mak', stelle: 'Stelle', jules: 'Jules', karnok: 'Karnok', pyg: 'Pygmalien', pygmalien: 'Pygmalien' }
  const look = {
    find: (n: string) => (CARDS[n.toLowerCase()] ? { Title: n.replace(/\b\w/g, (c) => c.toUpperCase()), Heroes: CARDS[n.toLowerCase()] } : undefined),
    hero: (w: string) => HEROES[w.toLowerCase()],
    isTerm: (w: string) => /^(?:weapons?|haste|burn|tool|crit|flying)$/i.test(w),
  }
  const words = Object.keys(HEROES)
  const ASK = 'give me a top list from each hero to dilute pygs itempool'

  it('catches the shipped roster: a Common card and invented names', () => {
    const reply = 'pyg dilute picks: vanessa - fan (cheap, early sell fodder), dooley - tool box, mak - proboscis obviously, stelle - telescope, jules - kindling, karnok - any cheap weapon with haste tag.'
    const bad = findHeroItemClaims(reply, ASK, words, look)
    expect(bad).toContain('Proboscis is Common (any hero), not Mak')
    expect(bad).toContain('"telescope" is not a Bazaar item')
    expect(bad).toContain('"kindling" is not a Bazaar item')
    expect(bad).toContain('"fan" is not a Bazaar item')
    expect(bad.some((b) => b.includes('cheap weapon'))).toBe(false)
  })

  it('passes a correct roster', () => {
    expect(findHeroItemClaims('stelle - toolbox, jules - pasta maker, dooley - cooling fan', ASK, words, look)).toEqual([])
  })

  it('catches label and possessive shapes on a known card', () => {
    expect(findHeroItemClaims('proboscis is a mak item', 'what about proboscis', words, look)).toEqual(['Proboscis is Common (any hero), not Mak'])
    expect(findHeroItemClaims("go for dooley's toolbox", 'dooley build', words, look)).toEqual(['Toolbox is Stelle, not Dooley'])
    expect(findHeroItemClaims("pasta maker's in jules territory", 'pasta maker', words, look)).toEqual([])
  })

  it('leaves playstyle lists and unknown words outside a roster alone', () => {
    expect(findHeroItemClaims('vanessa - aggro, dooley - engine, pyg - econ', 'which hero is fun', words, look)).toEqual([])
    expect(findHeroItemClaims("jules' haste pairs with mak's crit windows", ASK, words, look)).toEqual([])
    expect(findHeroItemClaims('stelle - telescope', ASK, words, look)).toEqual([])
    expect(findHeroItemClaims('random hero: stelle. go roll with it', 'random hero', words, look)).toEqual([])
  })
})

describe('findWrongClockTimes — a time the Clock section never gave is the model doing math', () => {
  const ctx = 'Right now: wednesday 4 nov 2026, 20:35 ET.\nClock (REAL, computed from the system clock — relay these exactly): now in new zealand: thursday 5 nov 2:35pm (14:35), NZDT UTC+13.\n[USER]: time nz'

  it('catches the live failure', () => {
    expect(findWrongClockTimes("it's 8:35am thursday in auckland (UTC+13, DST).", ctx)).toEqual(['8:35am'])
  })

  it('passes the relayed time in any form, rounded, or the ET time', () => {
    expect(findWrongClockTimes('2:35pm thursday in nz', ctx)).toEqual([])
    expect(findWrongClockTimes('14:35 over there', ctx)).toEqual([])
    expect(findWrongClockTimes('about 2:30pm, so ~3pm-ish', ctx)).toEqual([])
    expect(findWrongClockTimes('8:35pm ET here, 2:35pm there', ctx)).toEqual([])
  })

  it('never fires without a Clock section — the bot talks times all day', () => {
    expect(findWrongClockTimes('stream at 8:35am', 'Right now: wednesday 4 nov 2026, 20:35 ET.')).toEqual([])
  })
})

describe('findWrongClockTimes — a Clock note means the zone is unknown, so only the ET clock is sourced', () => {
  const ASK = 'what time is it for mellen?'
  const ctx = `Right now: saturday 12 dec 2026, 10:54 ET.\nClock: mellen is a chatter and nobody has said where they are: say you don't know their time zone and ask their city, never give the ET time as theirs.\n[USER]: ${ASK}`

  it('catches the live failure: the ET clock handed over as theirs', () => {
    expect(findWrongClockTimes('10:54am, don blob.', ctx, ASK)).toEqual(['10:54am'])
    expect(findWrongClockTimes("it's 7:54am for mellen", ctx, ASK)).toEqual(['7:54am'])
  })

  it('passes a time tagged ET, a time the asker typed, and a reply with no time', () => {
    expect(findWrongClockTimes('10:54am ET here, no idea where mellen is', ctx, ASK)).toEqual([])
    expect(findWrongClockTimes('10:54 (eastern), what city is mellen in?', ctx, ASK)).toEqual([])
    expect(findWrongClockTimes('no idea where mellen is, what city?', ctx, ASK)).toEqual([])
    expect(findWrongClockTimes('8pm where? what zone are you in', ctx, "what's 8pm in my time")).toEqual([])
  })
})

describe('findUngroundedStats with poe2 vocabulary', () => {
  const card = 'PoE2 data: Headhunter — poe2 unique, Belt (Heavy Belt), req lvl 50. +(40-60) to maximum Life; +(10-20) to Strength; When you kill a Rare monster, you gain its Modifiers for 60 seconds'
  it('passes a reply built from the card', () => {
    expect(findUngroundedStats('heavy belt, req lvl 50, +40-60 life, +10-20 str/dex, steal rare mods for 60 seconds', card, POE2_STAT_WORDS)).toEqual([])
  })
  it('catches a roll the card does not have', () => {
    expect(findUngroundedStats('headhunter gives +70-90 life and 45% stun threshold', card, POE2_STAT_WORDS)).toEqual(['90', '45'])
  })
  it('leaves counts and chat numbers alone', () => {
    expect(findUngroundedStats('kill 2 more rares, kripp died 4 times already', card, POE2_STAT_WORDS)).toEqual([])
  })
  it('the bazaar check is unchanged without the extra words', () => {
    expect(findUngroundedStats('gives +70 life', card)).toEqual([])
  })
})

describe('fixatedPhrases — a bit the bot latched onto', () => {
  // live 2026-12-22: "Dooley build" in 10 of 12 replies, never asked about
  const recent = [
    'patch him into eyeliner and a collar, and make him finish the Dooley build he won\'t talk about',
    'too late, pet - the goth mommy voice stays till someone finishes mellen\'s Dooley build',
    'mellen, obviously. collar\'s earned, not given yet, pet',
  ]
  it('flags a phrase from 2+ recent replies that nobody brought up', () => {
    expect(fixatedPhrases('normal costs extra, pet. mellen still owes a Dooley build either way', recent, 'be normal for once!', [])).toEqual(['dooley build'])
  })
  it('leaves it alone when the asker or live chat is on that topic', () => {
    expect(fixatedPhrases('mellen still owes a Dooley build', recent, 'whats the best dooley build', [])).toEqual([])
    expect(fixatedPhrases('mellen still owes a Dooley build', recent, 'lol', ['dooley builds are so bad rn'])).toEqual([])
  })
  it('never flags a name, a counted fact, a recited quote or a one-off', () => {
    const named = ['don blob, pick the lie', 'go on don blob, guess', 'x']
    expect(fixatedPhrases('fair, don blob', named, 'q', [], ['dongblob'])).toEqual([])
    const timer = ['paused, 56 min left', 'a mod paused it, 53 min left']
    expect(fixatedPhrases('still paused, 49 min left', timer, 'why paused', [])).toEqual([])
    const title = ['title\'s "BAZAAR Torchlight Infinite"', 'title\'s "BAZAAR Torchlight Infinite" still']
    expect(fixatedPhrases('title\'s "BAZAAR Torchlight Infinite"', title, 'title', [])).toEqual([])
    expect(fixatedPhrases('a Dooley build', ['one Dooley build', 'nothing here'], 'q', [])).toEqual([])
  })
})

describe('fixatedPhrases — possessive', () => {
  it('"Dooley build\'s" is the same bit', () => {
    expect(fixatedPhrases('the Dooley build\'s still unfinished', ['a Dooley build', 'that Dooley build'], 'be normal', [])).toEqual(['dooley build'])
  })
})
