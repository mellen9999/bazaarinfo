import { describe, expect, it } from 'bun:test'
import { parseChatSpan, parseRollingSpan, stamp } from './chat-span'

const NOW = Date.parse('2026-12-27T20:00:00Z') // sunday 15:00 et
const iso = (s: { from: number; to: number } | null) => s && [new Date(s.from).toISOString().slice(0, 16), new Date(s.to).toISOString().slice(0, 16)]

describe('the time an ask is about', () => {
  it('yesterday is yesterday, not since yesterday', () => {
    expect(iso(parseChatSpan('what did bob say yesterday', NOW))).toEqual(['2026-12-26T05:00', '2026-12-27T04:59'])
    expect(parseChatSpan('yesterday', NOW)!.label).toBe('yesterday, 2026-12-26')
  })
  it('last night, 2 days ago, the day before yesterday', () => {
    expect(iso(parseChatSpan('what happened last night', NOW))).toEqual(['2026-12-26T23:00', '2026-12-27T11:00'])
    expect(iso(parseChatSpan('2 days ago', NOW))).toEqual(['2026-12-25T05:00', '2026-12-26T04:59'])
    expect(iso(parseChatSpan('day before yesterday', NOW))).toEqual(['2026-12-25T05:00', '2026-12-26T04:59'])
  })
  it('a weekday is the last one, and only in the past tense', () => {
    expect(parseChatSpan('what did chat say on friday', NOW)!.label).toBe('friday, 2026-12-25')
    expect(parseChatSpan('is there a stream on friday', NOW)).toBeNull()
  })
  it('a day with a clock change in it keeps its edges', () => {
    expect(iso(parseChatSpan('yesterday', Date.parse('2026-11-02T18:00:00Z')))).toEqual(['2026-11-01T04:00', '2026-11-02T04:59'])
  })
  it('running windows end now', () => {
    expect(iso(parseRollingSpan('today', NOW))).toEqual(['2026-12-27T05:00', '2026-12-27T20:00'])
    expect(iso(parseRollingSpan('last 3 days', NOW))![0]).toBe('2026-12-24T20:00')
    expect(parseRollingSpan('in chat', NOW)).toBeNull()
  })
  it('every line says when', () => {
    expect(stamp('2026-12-27 19:02:00', NOW)).toBe('58m ago, 14:02 ET')
    expect(stamp('2026-12-06 19:02:00', NOW)).toBe('21d ago, 2026-12-06')
  })
})
