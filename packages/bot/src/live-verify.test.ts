import { describe, expect, it } from 'bun:test'
import { findLooseNumbers } from './live-verify'

const SRC = 'On Steam: free. One-time purchase "Upgrade": $29.99. 3,141 people are playing it right now. Oct 15'
describe('findLooseNumbers', () => {
  it('takes the source\'s numbers, said the way people say them', () => {
    for (const r of ['$29.99 once', 'about $30', '3,141 on right now', '3141 people', 'roughly 3.1k playing', 'since oct 15', 'one of 3 reasons', `still true in ${new Date().getFullYear()}`]) expect([r, findLooseNumbers(r, SRC, '')]).toEqual([r, []])
  })
  it('names the ones nobody gave it', () => {
    expect(findLooseNumbers('it is $20', SRC, '')).toContain('20')
    expect(findLooseNumbers('it is $5', SRC, '')).toEqual(['$5'])
    expect(findLooseNumbers('12,000 people play it', SRC, '')).toEqual(['12,000'])
    expect(findLooseNumbers('is it worth 45', SRC, 'worth 45 bucks?')).toEqual([])
  })
  it('a score has to be the score', () => {
    const board = 'Hawks 129-102 Pistons: final'
    expect(findLooseNumbers('hawks won 129-102', board, '')).toEqual([])
    expect(findLooseNumbers('pistons lost 102-129', board, '')).toEqual([])
    expect(findLooseNumbers('arsenal won 2-1', 'Arsenal 3-1 Leeds: final', '')).toEqual(['2-1'])
  })
})
