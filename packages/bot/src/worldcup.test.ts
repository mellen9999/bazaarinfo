import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test'
import { __resetWorldCupForTest, __setWorldCupCacheForTest, cupYear, fetchWorldCup, getWorldCupLine, isWorldCupQuery, nextCupLine, parseScoreboard, refreshWorldCupIfNeeded } from './worldcup'
import type { WcData } from './worldcup'

// fixture trimmed from a real ESPN fifa.world scoreboard payload (2026-07-03):
// one FT, one pens shootout, one live, one scheduled
const FIXTURE = {
  events: [
    {
      date: '2026-07-03T18:00Z',
      competitions: [{
        status: { type: { state: 'post', shortDetail: 'FT-Pens' } },
        competitors: [
          { homeAway: 'home', team: { displayName: 'Australia' }, score: '1', shootoutScore: 2 },
          { homeAway: 'away', team: { displayName: 'Egypt' }, score: '1', shootoutScore: 4, winner: true },
        ],
      }],
    },
    {
      date: '2026-07-04T01:30Z',
      competitions: [{
        status: { type: { state: 'in', shortDetail: "90'+7'" } },
        competitors: [
          { homeAway: 'home', team: { displayName: 'Colombia' }, score: '1' },
          { homeAway: 'away', team: { displayName: 'Ghana' }, score: '0' },
        ],
      }],
    },
    {
      date: '2026-07-02T23:00Z',
      competitions: [{
        status: { type: { state: 'post', shortDetail: 'FT' } },
        competitors: [
          { homeAway: 'home', team: { displayName: 'Portugal' }, score: '2', winner: true },
          { homeAway: 'away', team: { displayName: 'Croatia' }, score: '1' },
        ],
      }],
    },
    {
      date: '2026-07-04T17:00Z',
      competitions: [{
        status: { type: { state: 'pre', shortDetail: 'Scheduled' } },
        competitors: [
          { homeAway: 'away', team: { displayName: 'Morocco' }, score: '0' },
          { homeAway: 'home', team: { displayName: 'United States', shortDisplayName: 'USA' }, score: '0' },
        ],
      }],
    },
  ],
}

function freshCache(ageMs = 30_000): WcData {
  const data = parseScoreboard(FIXTURE)!
  return { ...data, fetchedAt: new Date(Date.now() - ageMs).toISOString() }
}

afterEach(() => __setWorldCupCacheForTest(null))

describe('parseScoreboard', () => {
  it('extracts all four match states with scores and shootouts', () => {
    const data = parseScoreboard(FIXTURE)!
    expect(data.matches.length).toBe(4)
    const pens = data.matches[0]
    expect(pens.state).toBe('post')
    expect(pens.teams[0].shootout).toBe(2)
    expect(pens.teams[1].shootout).toBe(4)
    expect(pens.teams[1].winner).toBe(true)
    expect(data.matches[1].state).toBe('in')
  })

  it('orders home team first regardless of payload order, keeps short names', () => {
    const pre = parseScoreboard(FIXTURE)!.matches[3]
    expect(pre.teams[0].name).toBe('United States')
    expect(pre.teams[0].short).toBe('USA')
    expect(pre.teams[1].name).toBe('Morocco')
  })

  it('returns null on malformed payloads, empty data on an off day', () => {
    expect(parseScoreboard(null)).toBeNull()
    expect(parseScoreboard({ leagues: [] })).toBeNull()
    expect(parseScoreboard('garbage')).toBeNull()
    expect(parseScoreboard({ events: [] })!.matches).toEqual([])
  })

  it('skips events with missing teams or unparseable scores, keeps the rest', () => {
    const dirty = {
      events: [
        { date: '2026-07-03T18:00Z', competitions: [{ status: { type: { state: 'post' } }, competitors: [{ team: { displayName: 'Solo' }, score: '1' }] }] },
        { date: '2026-07-03T18:00Z', competitions: [{ status: { type: { state: 'post' } }, competitors: [{ team: { displayName: 'A' }, score: 'NaN' }, { team: { displayName: 'B' }, score: '1' }] }] },
        ...FIXTURE.events.slice(2, 3),
      ],
    }
    expect(parseScoreboard(dirty)!.matches.length).toBe(1)
  })
})

describe('isWorldCupQuery', () => {
  it('fires on explicit world cup / soccer phrasings without any cache', () => {
    __setWorldCupCacheForTest(null)
    expect(isWorldCupQuery('who won the world cup game')).toBe(true)
    expect(isWorldCupQuery('any soccer today')).toBe(true)
    expect(isWorldCupQuery('fifa scores?')).toBe(true)
  })

  it('fires on sporty phrases naming a team on the slate', () => {
    __setWorldCupCacheForTest(freshCache())
    expect(isWorldCupQuery('Colombia Vs Ghana Score ?')).toBe(true)
    expect(isWorldCupQuery('did portugal win')).toBe(true)
    expect(isWorldCupQuery('when does usa play')).toBe(true)
    expect(isWorldCupQuery('united states game today?')).toBe(true)
  })

  it('never fires on bazaar-shaped queries — trivia score, game items, heroes', () => {
    __setWorldCupCacheForTest(freshCache())
    expect(isWorldCupQuery("what's my trivia score")).toBe(false)
    expect(isWorldCupQuery('vanessa best build')).toBe(false)
    expect(isWorldCupQuery('gold dooley vs pyg who wins')).toBe(false)
    expect(isWorldCupQuery('fiery boomerang enchant')).toBe(false)
  })
})

describe('getWorldCupLine', () => {
  it('formats live, FT, pens, and scheduled lines with the grounding instruction', () => {
    __setWorldCupCacheForTest(freshCache())
    const line = getWorldCupLine('colombia vs ghana score?')
    expect(line).toContain('NEVER invent scores')
    expect(line).toContain('Colombia 1-0 Ghana')
    expect(line).toContain("LIVE 90'+7'")
    expect(line).toContain('Egypt wins 4-2 on pens')
    expect(line).toContain('Portugal 2-1 Croatia (FT, Portugal won)')
    expect(line).toContain('United States vs Morocco — kicks off')
    expect(line).toContain('PT')
  })

  it('returns nothing for off-topic queries, empty cache, or hard-stale cache', () => {
    __setWorldCupCacheForTest(freshCache())
    expect(getWorldCupLine('vanessa best build')).toBe('')
    __setWorldCupCacheForTest({ fetchedAt: new Date().toISOString(), matches: [] })
    expect(getWorldCupLine('world cup score')).toBe('')
    __setWorldCupCacheForTest(freshCache(49 * 60 * 60 * 1000))
    expect(getWorldCupLine('world cup score')).toBe('')
  })

  it('flags a live score as moved when the cache is older than the trust window', () => {
    __setWorldCupCacheForTest(freshCache(6 * 60_000))
    const line = getWorldCupLine('colombia score')
    expect(line).toContain('score has likely moved')
    // final results stay unflagged — they cannot go stale
    expect(line).toContain('Portugal 2-1 Croatia (FT, Portugal won)')
  })

  it('stays well under budget — terse enough to never crowd the context', () => {
    __setWorldCupCacheForTest(freshCache())
    expect(getWorldCupLine('world cup scores').length).toBeLessThan(700)
  })
})

// ESPN as it answers since late 2026: a day, or a whole year, and 400 for a range
describe('reading ESPN', () => {
  const realFetch = globalThis.fetch
  const match = (date: string, slug: string, state: string, a: [string, number], b: [string, number], scorer?: string) => ({
    date, season: { slug },
    competitions: [{
      status: { type: { state, shortDetail: state === 'post' ? 'FT' : state === 'in' ? "61'" : 'Scheduled' } },
      competitors: [a, b].map(([name, score], i) => ({ homeAway: i ? 'away' : 'home', team: { id: String(i), displayName: name, shortDisplayName: name === 'United States' ? 'USA' : name }, score: String(score), winner: state === 'post' && score === Math.max(a[1], b[1]) })),
      details: scorer ? [{ scoringPlay: true, clock: { displayValue: "106'" }, team: { id: '0' }, athletesInvolved: [{ displayName: scorer }] }] : [],
    }],
  })
  const CUP = [
    match('2026-06-13T01:00Z', 'group-stage', 'post', ['United States', 4], ['Paraguay', 1]),
    match('2026-07-15T01:00Z', 'semifinals', 'post', ['France', 0], ['Spain', 2]),
    match('2026-07-15T19:00Z', 'semifinals', 'in', ['England', 1], ['Argentina', 0]),
    match('2026-07-18T21:00Z', '3rd-place-match', 'pre', ['France', 0], ['England', 0]),
  ]
  const DONE = [...CUP.slice(0, 2), match('2026-07-15T19:00Z', 'semifinals', 'post', ['England', 1], ['Argentina', 2]), match('2026-07-18T21:00Z', '3rd-place-match', 'post', ['France', 4], ['England', 6]), match('2026-07-19T19:00Z', 'final', 'post', ['Spain', 1], ['Argentina', 0], 'Ferran Torres')]
  let asked: string[] = []
  const espn = (cup: any[], down = '') => {
    globalThis.fetch = (async (url: string) => {
      const d = new URL(String(url)).searchParams.get('dates')!
      asked.push(d)
      if (d.includes('-') || (down && d === down)) return new Response('{"code":400}', { status: 400 })
      const events = d.length === 4 ? (d === '2026' ? cup : []) : cup.filter((m) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(Date.parse(m.date)).replace(/-/g, '') === d)
      return new Response(JSON.stringify({ events }))
    }) as unknown as typeof fetch
  }
  beforeEach(() => { __resetWorldCupForTest(); asked = [] })
  afterEach(() => { globalThis.fetch = realFetch; setSystemTime(); __resetWorldCupForTest() })

  it('asks for single days, and only a day in play is asked again', async () => {
    setSystemTime(new Date('2026-07-15T20:00:00Z'))
    espn(CUP)
    expect((await fetchWorldCup())!.matches.map((m) => m.teams[0].name)).toEqual(['France', 'England'])
    expect(asked).toEqual(['20260714', '20260715', '20260716', '20260717'])
    asked = []
    await fetchWorldCup()
    expect(asked).toEqual(['20260715'])
    expect(getWorldCupLine('any soccer today')).toContain('England 1-0 Argentina (LIVE 61\'')
  })
  it('a day that failed is no answer, not an empty one', async () => {
    setSystemTime(new Date('2026-07-15T20:00:00Z'))
    espn(CUP, '20260716')
    expect(await fetchWorldCup()).toBeNull()
  })
  it('after it ends the tournament still answers: winner, scorer, one team, a team that was not in it', async () => {
    setSystemTime(new Date('2026-12-24T20:00:00Z'))
    espn(DONE)
    const ask = async (q: string) => { await refreshWorldCupIfNeeded(q); return getWorldCupLine(q) }
    expect(await ask('who won the world cup')).toMatch(/over: Spain are the champions(?!.*Ferran Torres)/s) // scorers only when asked
    expect(await ask('who scored in the world cup final')).toContain("final, Jul 19: Spain 1-0 Argentina (FT, Spain won; goals: Ferran Torres 1 for Spain (106'))")
    const usa = await ask('how did the usa do in the world cup')
    expect(usa).toContain('group stage, Jun 12: United States 4-1 Paraguay')
    expect(usa).not.toContain('France 4-6')
    expect(await ask('how did france do in the world cup')).toContain('France: played 2, won 0, drew 0, lost 2, last match in the third place match')
    expect(await ask('how did italy do in the world cup')).toContain('Teams that played in it: USA, Paraguay, France, Spain, England, Argentina.')
    expect(asked.filter((d) => d === '2026')).toHaveLength(1) // read once, kept
  })
  it('what this board cannot answer gets no section, so it is searched', async () => {
    setSystemTime(new Date('2026-12-24T20:00:00Z'))
    espn(DONE)
    for (const q of ['when is the next world cup', 'who won the womens world cup', 'who won the cricket world cup', 'how many world cups has brazil won', 'who won the 2023 world cup', 'who won the 2022 world cup', 'fifa 26 price', 'any soccer today', 'did france win']) {
      await refreshWorldCupIfNeeded(q)
      expect([q, getWorldCupLine(q)]).toEqual([q, ''])
    }
  })
  it('the next one is named by year, so a search does not find the last one', () => {
    expect(nextCupLine('when is the next world cup', Date.parse('2026-12-24'))).toContain('The next one is in 2030')
    expect(nextCupLine('when is the next world cup', Date.parse('2026-03-01'))).toBe('')
    expect(nextCupLine('when is the next world cup game', Date.parse('2026-12-24'))).toBe('')
  })
  it('shootout kicks are not goals', () => {
    const m = match('2026-07-19T19:00Z', 'final', 'post', ['Spain', 1], ['Argentina', 1], 'Ferran Torres') as any
    m.competitions[0].details.push({ ...m.competitions[0].details[0], shootout: true })
    expect(parseScoreboard({ events: [m] })!.matches[0].goals).toHaveLength(1)
  })
  it('picks the tournament', () => {
    const now = Date.parse('2027-03-01T00:00:00Z')
    expect(['who won the world cup', 'who won the 2022 world cup', 'who won the 2023 world cup', 'who won the 2030 world cup'].map((q) => cupYear(q, now))).toEqual([2026, 2022, null, null])
  })
})
