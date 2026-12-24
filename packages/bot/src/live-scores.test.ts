import { beforeEach, describe, expect, it } from 'bun:test'
import { resetScores, scoreAsk, scoresLive } from './live-scores'

const team = (name: string, short: string, score: number, home: boolean) => ({ homeAway: home ? 'home' : 'away', score: String(score), team: { displayName: name, shortDisplayName: short } })
const game = (state: string, shortDetail: string, daysAhead: number, a: any, b: any) => ({ date: new Date(Date.now() + daysAhead * 86_400_000).toISOString(), competitions: [{ status: { type: { state, shortDetail } }, competitors: [a, b] }] })
const NBA = [
  game('post', 'Final', -1, team('Atlanta Hawks', 'Hawks', 129, true), team('Detroit Pistons', 'Pistons', 102, false)),
  game('in', '4:12 - 3rd', 0, team('New York Knicks', 'Knicks', 71, true), team('Miami Heat', 'Heat', 68, false)),
  game('pre', 'Scheduled', 1, team('Los Angeles Lakers', 'Lakers', 0, true), team('Philadelphia 76ers', '76ers', 0, false)),
]
let urls: string[] = []
const world = (events: any[] | null) => (async (u: string) => { urls.push(u); return events ? new Response(JSON.stringify({ events })) : new Response('', { status: 403 }) }) as unknown as typeof fetch
beforeEach(() => { resetScores(); urls = [] })

describe('scoresLive', () => {
  it('last result, live score and next game come off the board', async () => {
    expect((await scoresLive('who won the pistons game', world(NBA)))?.text).toContain('Atlanta Hawks 129-102 Detroit Pistons: final')
    expect((await scoresLive('whats the score of the knicks game', world(NBA)))?.text).toContain('New York Knicks 71-68 Miami Heat: being played right now (4:12 - 3rd)')
    expect((await scoresLive('when do the lakers play next', world(NBA)))?.text).toContain('Los Angeles Lakers vs Philadelphia 76ers: not played yet')
    expect(urls).toHaveLength(3) // one league, read once
  })
  it('a board without the asked thing is no answer, so the ask goes to web search', async () => {
    expect(await scoresLive('did the lakers win', world(NBA))).toBeNull()
    expect(await scoresLive('when do the pistons play next', world(NBA))).toBeNull()
    resetScores()
    expect(await scoresLive('nba scores', world(null))).toBeNull()
  })
  it('team names that are plain words, and history, stay out', () => {
    for (const q of ['how much is a magic booster', 'is the heat nerfed', 'did wild win the pick', 'who won the super bowl', 'who won the 2016 nba finals', 'does chelsea like kripp']) {
      if (q === 'does chelsea like kripp') { expect(scoreAsk(q)).toEqual([]); continue }
      expect([q, scoreAsk(q)]).toEqual([q, []])
    }
    expect(scoreAsk('did the heat win')[0].teams).toEqual(['Heat'])
  })
})
