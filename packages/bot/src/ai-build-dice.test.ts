// a roll ask reaches the model with a real roll, and nothing else does
import { describe, it, expect, beforeAll } from 'bun:test'
import { initDb } from './db'
import { buildUserMessage } from './ai-build'
import { loadStore } from './store'
import { findWrongRolls } from './dice'

beforeAll(async () => { initDb(':memory:'); await loadStore() })

const CH = '#dice-test'

describe('dice section in the built message', () => {
  it('"roll for crit" carries a real d20 the reply is held to', () => {
    const r = buildUserMessage('I cast glomp on mellen, roll for crit', { user: 'alice', channel: CH } as any)
    expect(r.contextSections.map((s) => s.name)).toContain('dice')
    const n = Number(/d20 → (\d+)\./.exec(r.text)?.[1])
    expect(n).toBeGreaterThanOrEqual(1)
    expect(n).toBeLessThanOrEqual(20)
    expect(findWrongRolls(`rolls a ${n}`, r.text)).toEqual([])
    expect(findWrongRolls(`rolls a ${n === 20 ? 19 : n + 1}`, r.text)).toHaveLength(1)
  })

  it('a shop reroll question gets no dice', () => {
    const r = buildUserMessage('should i reroll the shop for a weapon', { user: 'alice', channel: CH } as any)
    expect(r.contextSections.map((s) => s.name)).not.toContain('dice')
  })
})
