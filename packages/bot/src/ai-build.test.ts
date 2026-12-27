import { describe, it, expect } from 'bun:test'
import { nowLine, streamLine, shapeLine, TRIVIA_REF_RE, STANDINGS_RE, COMPARISON_RE, statsTarget, PUSHBACK_RE, PUSHBACK_SOFT_RE } from './ai-build'
import { fitToBudget, buildChatStr, buildChattersContext } from './ai-build-chat'
import { buildUserContext } from './ai-build-user'
import { markLiveStateKnown, setChannelLive, setChannelOffline, setStreamInfo, cacheExchange, resetLiveStateForTests } from './ai-cache'
import { META_QUERY_RE } from './intents'
import type { ChatEntry } from './chatbuf'
import * as db from './db'

// facts/dedupe tests below hit a real (in-memory) db, same pattern as ai-user-budget.test.ts
db.initDb(':memory:')

describe('nowLine — the bot can state the weekday instead of deriving it', () => {
  it('names the weekday, date and ET time', () => {
    const l = nowLine(new Date(Date.UTC(2026, 7, 12, 17, 42)))
    expect(l).toContain('wednesday 12 aug 2026')
    expect(l).toContain('13:42 ET')
  })

  it('zero-pads and rolls the weekday correctly', () => {
    expect(nowLine(new Date(Date.UTC(2026, 0, 4, 9, 5)))).toContain('sunday 4 jan 2026, 04:05 ET')
    expect(nowLine(new Date(Date.UTC(2026, 11, 31, 0, 0)))).toContain('wednesday 30 dec 2026, 19:00 ET')
  })

  it('says the clock is ET and nobody\'s local time', () => {
    expect(nowLine()).toContain('say "ET", never UTC, never as a chatter\'s own local time')
  })

  it('stays small enough to never lose its slot in the context budget', () => {
    expect(nowLine().length).toBeLessThan(260)
  })
})

describe('streamLine — the bot knows whether the stream is live, like everyone else in chat', () => {
  it('says nothing until the first Helix poll lands', () => {
    // a fresh process has an empty live set; that is "not asked yet", not "offline".
    // other test files in the same process may already have marked it known — reset.
    resetLiveStateForTests()
    expect(streamLine('nl_kripp')).toBe('')
  })

  it('reports live with the game, and offline plainly, once state is known', () => {
    markLiveStateKnown()
    expect(streamLine('nl_kripp')).toContain('offline')
    setChannelLive('nl_kripp', 'The Bazaar')
    expect(streamLine('nl_kripp')).toContain('LIVE')
    expect(streamLine('nl_kripp')).toContain('The Bazaar')
    setChannelOffline('nl_kripp')
  })

  it('carries what the channel page shows — minus the title, which has its own gate', () => {
    markLiveStateKnown()
    setChannelLive('nl_kripp', 'The Bazaar')
    const start = Date.UTC(2026, 7, 12, 14, 0)
    setStreamInfo('nl_kripp', { title: 'dragons or bust', viewers: 8234, startedAt: start })
    const l = streamLine('nl_kripp', start + (3 * 60 + 12) * 60_000)
    // an always-present title is a standing invitation to quote it at an unrelated ask
    // (live 2026-09-19/20) — it reaches the model only through the sections gated on a
    // title ask or a schedule ask
    expect(l).not.toContain('dragons or bust')
    expect(l).toContain('live for 3h12m')
    expect(l).toContain('8.2k watching')
    // the count is public, but moving it into a jab is not
    expect(l).toContain('Never editorialise the viewer count')
    setChannelOffline('nl_kripp')
  })

  it('rounds viewers and uptime the way a viewer reads them', () => {
    markLiveStateKnown()
    setChannelLive('nl_kripp')
    const t = Date.UTC(2026, 7, 12, 14, 0)
    setStreamInfo('nl_kripp', { viewers: 47, startedAt: t })
    expect(streamLine('nl_kripp', t + 25 * 60_000)).toContain('live for 25m, 47 watching')
    setStreamInfo('nl_kripp', { viewers: 124_000, startedAt: t })
    expect(streamLine('nl_kripp', t)).toContain('124k watching')
    setChannelOffline('nl_kripp')
  })

  it('never invents a clock: no started_at means no uptime claim', () => {
    markLiveStateKnown()
    setChannelLive('nl_kripp')
    setStreamInfo('nl_kripp', { title: 'no timestamp here' })
    expect(streamLine('nl_kripp')).not.toContain('live for')
    setChannelOffline('nl_kripp')
  })

  it('says nothing about the title while offline either', () => {
    markLiveStateKnown()
    setChannelOffline('nl_kripp')
    expect(streamLine('nl_kripp')).toBe('\nStream: nl_kripp is offline right now.\n')
  })
})

describe('shapeLine — the streak breaker costs a context line, not a second call', () => {
  const dash = (s) => `${s} carries the run — that is the whole build in one card`

  it('stays quiet until the pattern is actually a pattern', () => {
    expect(shapeLine([])).toBe('')
    expect(shapeLine(['plain sentence with no dash at all in it'])).toBe('')
    expect(shapeLine([dash('a')])).toBe('')
  })

  it('names the streak so the instruction is actionable', () => {
    expect(shapeLine([dash('a'), dash('b')])).toContain('last 2 replies')
    expect(shapeLine([dash('a'), dash('b'), dash('c')])).toContain('last 3 replies')
    expect(shapeLine([dash('a'), dash('b')])).toContain('No em-dash')
  })
})

describe('fitToBudget — graceful section truncation', () => {
  it('returns text unchanged when it fits', () => {
    expect(fitToBudget('abc', 10)).toBe('abc')
    expect(fitToBudget('abc', 3)).toBe('abc')
  })

  it('truncates at the last newline within budget', () => {
    const t = 'line1\nline2\nline3' // \n at idx 5 and 11
    // budget 10 lands mid "line2" -> cut back to the \n at idx 5
    expect(fitToBudget(t, 10)).toBe('line1')
    // budget 14 lands mid "line3" -> cut back to the \n at idx 11
    expect(fitToBudget(t, 14)).toBe('line1\nline2')
  })

  it('drops single-line sections that overflow (no newline to cut at)', () => {
    expect(fitToBudget('one long single line', 5)).toBeNull()
  })

  it('drops leading-newline sections too small for even their first line', () => {
    // many sections start with "\n"; budget too small to reach the second newline
    expect(fitToBudget('\nActivity: something long here', 5)).toBeNull()
  })

  it('keeps the head of a leading-newline list when budget allows', () => {
    const t = '\nemotes: a b c\nmore: d e f'
    expect(fitToBudget(t, 20)).toBe('\nemotes: a b c')
  })
})

describe('TRIVIA_REF_RE — references to the just-played round inject the real Q+A', () => {
  // every match requires an explicit trivia/round anchor so generic doubt phrases
  // ("is that real", "that question about builds") don't inject stale context.
  it('fires on explicit trivia/round-anchored references', () => {
    for (const q of [
      'fact check that trivia answer',
      'fact-check the answer',        // "answer" alone counts as anchor in fact-check path
      'fact check the question',
      'fact check that round',
      'that trivia answer is cap',
      'the trivia question',
      'what was the last trivia question',
      'the answer was wrong',         // "answer was wrong" — trivia-answer result phrasing
      'the answer is correct',
      'wait was the previous round legit',
      'previous trivia round',
      'trivia answer was right',
    ]) expect(TRIVIA_REF_RE.test(q)).toBe(true)
  })

  it('does not fire on generic doubt/reaction phrases without a trivia/round anchor', () => {
    for (const q of [
      // previously false-positives that injected stale trivia context:
      'is that real',
      'that question about builds',
      'was that right',               // no trivia anchor
      'is that even correct',         // no trivia anchor
      'was that answer wrong',        // "that answer wrong" — word order doesn't match "answer was wrong"
      'factcheck that',               // no answer/question/round specified
      'the answer is bs',             // "bs" not in legit/right/wrong list
      // unrelated chatter:
      "what's kripp's best item",
      'tell me a joke about hamstornado',
      'who is the strongest hero',
      'how many queries do you serve',
      'spam Pog 5 times',
      'is dooley good right now',
    ]) expect(TRIVIA_REF_RE.test(q)).toBe(false)
  })
})

describe('STANDINGS_RE — new intent phrasings ground AI with real leaderboard data', () => {
  it('matches new phrasings that previously deflected or fabricated', () => {
    for (const q of [
      // defect 1 — "who has the most" family
      'who has the most wins',
      'who has the most points',
      "who's got the highest score",
      'who got the top wins',
      // defect 2 — leader/leading phrasing
      'points leader',
      'score leader',
      'wins leader',
      'leading in points',
      'leader in wins',
      // defect 4 — first-person count
      'how many trivia wins do i have',
      'how many points do i have',
      'how many wins have i got',
      // defect 5 — @-mention comparison
      'do i have more wins than @bob',
      'more points than @alice',
      'fewer wins than @charlie',
    ]) expect(STANDINGS_RE.test(q)).toBe(true)
  })

  it('does not hijack "trivia about winning" (topic round request)', () => {
    // "trivia about X" routes to custom round generation — must NOT be grounded as standings
    expect(STANDINGS_RE.test('trivia about winning')).toBe(false)
  })

  it('preserves existing phrasings', () => {
    for (const q of [
      'leaderboard',
      'standings',
      'scoreboard',
      "who's winning",
      'who is leading',
      'my trivia stats',
      'where do i rank',
      'am i winning',
      'top players',
    ]) expect(STANDINGS_RE.test(q)).toBe(true)
  })
})

describe('statsTarget — asks about another chatter ground on that chatter, not a deflection', () => {
  it('extracts the named chatter', () => {
    expect(statsTarget('how many points does SourLemonz82 have?')).toBe('sourlemonz82')
    expect(statsTarget('how many trivia wins does @bob have')).toBe('bob')
    expect(statsTarget('does bob have any points')).toBe('bob')
    expect(statsTarget("@bob's trivia points")).toBe('bob')
    expect(statsTarget('sourlemonz82\u2019s wins')).toBe('sourlemonz82')
  })

  it('never treats a pronoun or determiner as a chatter', () => {
    for (const q of [
      'how many points does it have',
      'how many points does the toaster have',
      'does anyone have points',
      'how many points do i have',
    ]) expect(statsTarget(q)).toBe('')
  })

  it('leaves in-game rating wording to the hearthstone path', () => {
    expect(statsTarget("kripp's stats")).toBe('')
    expect(statsTarget('where does kripp rank')).toBe('')
  })
})

describe('COMPARISON_RE — detects @-mention win/point comparison for dual-user injection', () => {
  it('fires on comparison phrasings', () => {
    for (const q of [
      'do i have more wins than @bob',
      'more points than @alice',
      'fewer wins than @charlie',
      'higher score than @dave',
      'better points than @eve',
    ]) expect(COMPARISON_RE.test(q)).toBe(true)
  })

  it('does not fire on non-comparison standings questions', () => {
    expect(COMPARISON_RE.test('who has the most wins')).toBe(false)
    expect(COMPARISON_RE.test('leaderboard')).toBe(false)
    expect(COMPARISON_RE.test('how many wins do i have')).toBe(false)
  })
})

describe('META_QUERY_RE — live patch/event questions route to the bazaardb patch line', () => {
  it('fires on what-is-new / event / patch phrasings', () => {
    for (const q of [
      'whats new', "what's new in the game", 'is there a new event', 'any events right now',
      'tell me about this new event', 'current patch', 'latest patch notes', 'any updates',
      'whats happening', 'is there an event', 'new season',
    ]) expect(META_QUERY_RE.test(q)).toBe(true)
  })

  // live 2026-09-29: "next hero" missed the patch line and the bot said 17.0 from memory (live: 18.3)
  it('fires on next/new/upcoming hero and patch asks', () => {
    for (const q of [
      'when is the next hero coming to bazaar? and who or with which mechanics you think?',
      'any new heroes soon', 'whens the next patch', 'upcoming content?', 'when does the next update drop',
    ]) expect(META_QUERY_RE.test(q)).toBe(true)
  })

  // real miss: no qualifier (current/latest/new/this) before "patch" and not "patch notes"
  // either — a release-timing ask, which getPatchInfo() actually has an answer for
  it('fires on release-timing patch phrasings with no qualifier', () => {
    for (const q of [
      'do u know when the patch drops for bazaar?',
      "when's the patch dropping",
      'when does the next patch release',
      'when is the patch coming out',
      'when does the patch land',
    ]) expect(META_QUERY_RE.test(q)).toBe(true)
  })

  it('does not fire on ordinary item/card queries', () => {
    for (const q of [
      'eyepatch', 'patchwork', 'vanessa', 'fiery boomerang', 'diamond heart', 'whats subscraper',
    ]) expect(META_QUERY_RE.test(q)).toBe(false)
  })
})

describe('buildChatStr — a spammed paste reads as one line, not N chatters', () => {
  const mk = (user: string, text: string, ts: number): ChatEntry => ({ user, text, ts })

  it('collapses a repeated message into one line at the first occurrence, with a ×N suffix', () => {
    const out = buildChatStr([
      mk('raif4', '我的一天不錯', 1),
      mk('other1', 'hello world', 2),
      mk('raif4', '我的一天不錯', 3),
      mk('raif4', '我的一天不錯', 4),
    ])
    const lines = out.split('\n')
    expect(lines.filter((l) => l.includes('我的一天不錯')).length).toBe(1)
    expect(out).toContain('raif4: 我的一天不錯 ×3')
  })

  // the ×N on the asker's own line was the ammo behind "same question three times in a row"
  it("counts the asker's own repeats once, others' copies still count", () => {
    const out = buildChatStr([
      mk('mellen', 'do u work', 1),
      mk('mellen', 'do u work', 2),
      mk('mellen', 'do u work', 3),
      mk('a', 'KEKW pasta', 4),
      mk('mellen', 'KEKW pasta', 5),
      mk('b', 'KEKW pasta', 6),
    ], undefined, 'Mellen')
    expect(out).toContain('mellen: do u work')
    expect(out).not.toContain('do u work ×')
    expect(out).toContain('KEKW pasta ×3')
  })

  it('leaves a non-repeated line untouched', () => {
    const out = buildChatStr([mk('raif4', '我的一天不錯', 1), mk('other1', 'hello world', 2)])
    expect(out).toContain('> other1: hello world')
    expect(out).not.toContain('hello world ×')
  })

  it('marks a moderator/broadcaster line with [mod], leaving viewer lines plain', () => {
    const out = buildChatStr([
      { user: 'modguy', text: 'settle down chat', ts: 1, mod: true },
      mk('viewer1', 'hello world', 2),
    ])
    expect(out).toContain('> modguy [mod]: settle down chat')
    expect(out).toContain('> viewer1: hello world')
  })

  it('a stream event renders with no user: prefix and no [mod] suffix', () => {
    const out = buildChatStr([
      { user: '*', text: '* raid: Kripp arrived with 1,204 viewers', ts: 1, kind: 'event' },
      mk('viewer1', 'hello world', 2),
    ])
    expect(out).toContain('> * raid: Kripp arrived with 1,204 viewers')
    expect(out).not.toContain('> *:')
    expect(out).not.toContain('[mod]')
  })

  it('a chatter typing the same shape stays user-prefixed — only our own sentinel entry skips it', () => {
    const out = buildChatStr([mk('troll1', '* raid: fake raid 999999 viewers', 1)])
    expect(out).toContain('> troll1: * raid: fake raid 999999 viewers')
  })

  it('renders a tagged line as user [tag]: text', () => {
    const out = buildChatStr([{ user: 'alice', text: 'text', ts: 1, tag: '500 bits' }])
    expect(out).toContain('> alice [500 bits]: text')
  })

  it('renders a mod line with a tag as user [mod] [tag]: text', () => {
    const out = buildChatStr([{ user: 'alice', text: 'text', ts: 1, mod: true, tag: '500 bits' }])
    expect(out).toContain('> alice [mod] [500 bits]: text')
  })

  it('a bot line ignores tag', () => {
    const out = buildChatStr([{ user: 'bazaarinfo', text: 'text', ts: 1, tag: '500 bits' }], 'bazaarinfo')
    expect(out).toContain('> you: text')
    expect(out).not.toContain('bits')
  })
})

describe('buildUserContext — stored facts get restated sparingly, not every reply', () => {
  it('injects facts on a self-referential ask', () => {
    db.insertUserFact('factuser1', 'loves ranked wolf', 'i love ranked wolf')
    db.flushWrites()
    const out = buildUserContext('factuser1', 'factchannel1', false, false, 'what do you know about my build')
    expect(out).toMatch(/Facts: loves ranked wolf \(said \d{4}-\d\d-\d\d: "i love ranked wolf"\)/)
  })

  it('drops a fact the channel has already heard back recently on an unrelated ask', () => {
    db.insertUserFact('factuser2', 'plays ranked wolf', 'i play ranked wolf')
    db.flushWrites()
    cacheExchange('someoneelse', 'q', 'yeah ranked wolf is busted rn', 'factchannel2')
    const out = buildUserContext('factuser2', 'factchannel2', false, false, 'what should factuser2 try next')
    expect(out).not.toContain('Facts:')
  })

  it('keeps a fact that has not been echoed while still dropping one that has', () => {
    db.insertUserFact('factuser3', 'plays ranked wolf', 'i play ranked wolf')
    db.insertUserFact('factuser3', 'collects fireworks', 'i collect fireworks')
    db.flushWrites()
    cacheExchange('someoneelse', 'q', 'yeah ranked wolf is busted rn', 'factchannel3')
    const out = buildUserContext('factuser3', 'factchannel3', false, false, 'what should factuser3 try next')
    expect(out).toContain('collects fireworks')
    expect(out).not.toContain('ranked wolf')
  })

  it('a memo clause the channel just heard back sits out; the rest stays', () => {
    db.upsertUserMemo('memouser1', 'asks about rat mechanics; mentions a sore throat; repeats "whos stupid?"', 5)
    db.flushWrites()
    cacheExchange('someoneelse', 'q', 'sore throat again? drink some tea', 'memochannel1')
    cacheExchange('someoneelse', 'q2', 'whos stupid? not you today', 'memochannel1')
    const out = buildUserContext('memouser1', 'memochannel1', false, false, 'what should memouser1 build next')
    expect(out).toContain('Memory: asks about rat mechanics')
    expect(out).not.toContain('sore throat')
    expect(out).not.toContain('whos stupid')
    // asking about themselves gets the whole memo back
    expect(buildUserContext('memouser1', 'memochannel1', false, false, 'what do you know about me')).toContain('sore throat')
  })

  it('first-msg flag leads the section and returns even with nothing else to say', () => {
    const out = buildUserContext('brandnewuser', 'flagchannel1', false, false, '', { firstMsg: true })
    expect(out).toBe('[brandnewuser] first message ever in this chat')
  })

  it('returning-chatter flag leads the section and returns even with nothing else to say', () => {
    const out = buildUserContext('oldface', 'flagchannel2', false, false, '', { returningChatter: true })
    expect(out).toBe('[oldface] returning chatter')
  })

  it('no flags and nothing else to say returns empty — never a bare greeting', () => {
    const out = buildUserContext('nobodyuser', 'flagchannel3', false, false, '')
    expect(out).toBe('')
  })

  it('first-msg flag leads ahead of an existing fact section', () => {
    db.insertUserFact('firstmsguser', 'mains vanessa', 'i main vanessa')
    db.flushWrites()
    const out = buildUserContext('firstmsguser', 'flagchannel4', false, false, 'what do i main', { firstMsg: true })
    expect(out?.indexOf('first message ever')).toBeLessThan(out.indexOf('Facts:'))
  })
})

describe('buildChattersContext — skips stream-event sentinel entries', () => {
  const mk = (user: string, text: string, ts: number): ChatEntry => ({ user, text, ts })

  it('never treats the "*" event sentinel as a chatter', () => {
    const out = buildChattersContext(
      [{ user: '*', text: '* raid: someone arrived with 5 viewers', ts: 1, kind: 'event' }],
      'asker', 'chatterschannel1',
    )
    expect(out).toBe('')
  })

  it('still profiles a real chatter alongside a skipped event entry', () => {
    db.insertUserFact('chatterprofileuser', 'plays ranked wolf', 'i play ranked wolf')
    db.flushWrites()
    const out = buildChattersContext(
      [
        { user: '*', text: '* raid: someone arrived with 5 viewers', ts: 1, kind: 'event' },
        mk('chatterprofileuser', 'hi', 2),
      ],
      'asker', 'chatterschannel2',
    )
    expect(out).not.toContain('*(')
    expect(out).toContain('chatterprofileuser')
  })
})

describe('PUSHBACK_RE — a chatter disputing the bot\'s own line', () => {
  it('catches the strong shapes on their own', () => {
    for (const q of [
      "you're wrong", 'ur wrong lol', 'thats not right', "that's not a thing", 'this is incorrect',
      'nobody mentioned overwatch till now', 'no one said that', 'stop making mistakes',
      'stop making stuff up', 'you made that up', 'you dont make sense. try again', 'that makes no sense',
      'wrong game bud',
    ]) expect(PUSHBACK_RE.test(q)).toBe(true)
  })

  it('leaves ordinary chat alone', () => {
    for (const q of [
      'is boomerang good', 'what did i miss', 'whats wrong with this build', 'im wrong about a lot of things',
      'sense of humor check', 'the game is bs sometimes', 'who is the strongest hero',
    ]) expect(PUSHBACK_RE.test(q)).toBe(false)
  })

  it('soft shapes are only a dispute in a thread with the bot', () => {
    for (const q of [
      'it doesnt have stun, but maybe it should', "i dont think theres a familiar hero like mcginnis in overwatch",
      'are you sure', 'u sure?', 'source?', 'she doesnt exist',
    ]) {
      expect(PUSHBACK_SOFT_RE.test(q)).toBe(true)
      expect(PUSHBACK_RE.test(q)).toBe(false)
    }
    expect(PUSHBACK_SOFT_RE.test('what shirt is he wearing')).toBe(false)
  })
})
