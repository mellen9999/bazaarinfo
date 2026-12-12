// the Clock section reaches the model on a time-somewhere ask, and only then
import { describe, it, expect, beforeAll, beforeEach } from 'bun:test'
import { initDb } from './db'
import { buildUserMessage } from './ai-build'
import { loadStore } from './store'
import * as chatbuf from './chatbuf'
import { cacheExchange } from './ai-cache'

beforeAll(async () => { initDb(':memory:'); await loadStore() })

const CH = '#clock-test'

describe('clock section in the built message', () => {
  beforeEach(() => chatbuf.cleanupChannel(CH))

  it('"time nz" carries the computed NZ time and counts as grounding', () => {
    const r = buildUserMessage('time nz', { user: 'alice', channel: CH } as any)
    expect(r.text).toContain('Clock (REAL')
    expect(r.text).toMatch(/now in new zealand: \w+day \d+ \w+ \d{1,2}(:\d\d)?[ap]m/)
    expect(r.contextSections.map((s) => s.name)).toContain('clock')
  })

  it('"what\'s that in cet" converts the bot\'s own last ET time', () => {
    chatbuf.record(CH, 'alice', 'next stream?')
    chatbuf.record(CH, 'bazaarinfo', 'next likely thursday ~18:30 ET (±1h)')
    const r = buildUserMessage("what's that in cet", { user: 'alice', channel: CH } as any)
    // the exact gap moves with DST (5h or 6h), so the shape is checked here and the math in clock.test.ts
    expect(r.text).toMatch(/6:30pm ET \(from your last reply\) = \d{1,2}:30[ap]m \(\d\d:30\) CES?T in central europe, the next day/)
  })

  // live 2026-12-12: "what time is it for mellen?" → "10:54am", then "im san francisco" →
  // "10:54am then, same as toronto". neither message got a usable Clock line.
  it('a time asked for a chatter gets a zone-unknown note, never a lookup of the handle', () => {
    const r = buildUserMessage('what time is it for mellen?', { user: 'mellen', channel: CH } as any)
    expect(r.text).toContain('\nClock: mellen is a chatter and nobody has said where they are')
    expect(r.text).not.toContain('Clock (REAL')
  })

  it('a place said right after a clock ask gets that place\'s time', () => {
    chatbuf.record(CH, 'dongblob', '!b what time is it for mellen?')
    chatbuf.record(CH, 'bazaarinfo', '10:54am, don blob.')
    chatbuf.record(CH, 'mellen', '!b im pst')
    const r = buildUserMessage('im pst', { user: 'mellen', channel: CH } as any)
    expect(r.text).toMatch(/Clock \(REAL[^\n]*now in PT: \w+day \d+ \w+ \d{1,2}(:\d\d)?[ap]m \(\d\d:\d\d\), P[SD]T UTC-[78]/)
    expect(r.text).toContain("[USER] just said that's where they are")
  })

  it('once they said it, a later ask for them gets their time', () => {
    chatbuf.record(CH, 'mellen', '!b im pst')
    const r = buildUserMessage('what time is it for @mellen', { user: 'dongblob', channel: CH } as any)
    expect(r.text).toMatch(/Clock \(REAL[^\n]*now in PT: /)
    expect(r.text).toContain("mellen said in chat that's where they are")
  })

  it('a time in the bot\'s own recent replies keeps the clock on topic after the ask scrolled away', () => {
    const LATE = '#clock-test-late'
    cacheExchange('dongblob', 'what time is it for mellen?', '10:54am, don blob.', LATE)
    chatbuf.record(LATE, 'mellen', '!b im pst')
    expect(buildUserMessage('im pst', { user: 'mellen', channel: LATE } as any).text).toMatch(/Clock \(REAL[^\n]*now in PT: /)
  })

  it('the same words with no clock ask nearby carry no Clock section', () => {
    chatbuf.record(CH, 'mellen', '!b im pst')
    expect(buildUserMessage('im pst', { user: 'mellen', channel: CH } as any).text).not.toContain('Clock')
  })

  it('a non-clock ask carries no Clock section', () => {
    const r = buildUserMessage('first time in chat, is boomerang good', { user: 'alice', channel: CH } as any)
    expect(r.text).not.toContain('Clock')
  })
})
