import { describe, expect, it } from 'bun:test'
import { modelName, noThinking } from './models'

describe('noThinking', () => {
  it('sonnet 5.5 rejects disabled, gets between_tools', () => {
    expect(noThinking('claude-sonnet-5-5')).toEqual({ thinking: { type: 'between_tools' } })
  })
  it('models that cannot turn thinking off get the lowest effort, no thinking field', () => {
    for (const m of ['claude-opus-5-5', 'claude-fable-5-2', 'claude-mythos-5-2']) {
      expect(noThinking(m)).toEqual({ output_config: { effort: 'low' } })
    }
  })
  it('everything else turns thinking off outright', () => {
    for (const m of ['claude-sonnet-5', 'claude-opus-5', 'claude-haiku-5-5', 'claude-haiku-4-5-20251001']) {
      expect(noThinking(m)).toEqual({ thinking: { type: 'disabled' } })
    }
  })
})

describe('modelName', () => {
  it('reads like a name, version dotted, date dropped', () => {
    expect(modelName('claude-sonnet-5')).toBe('claude sonnet 5')
    expect(modelName('claude-sonnet-5-5')).toBe('claude sonnet 5.5')
    expect(modelName('claude-haiku-4-5-20251001')).toBe('claude haiku 4.5')
  })
})
