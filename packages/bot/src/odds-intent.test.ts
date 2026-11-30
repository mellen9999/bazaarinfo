// plain-english odds asks find the item inside the sentence; everything else stays untouched.
import { describe, it, expect, beforeAll } from 'bun:test'
import type { BazaarCard, CardCache } from '@bazaarinfo/shared'
import { initDb } from './db'
import { loadCache } from './store'
import { itemInSentence, naturalOddsReply } from './commands-lookup'

const card = (title: string): BazaarCard => ({
  Type: 'Item', Title: title, Size: 'Medium', BaseTier: 'Bronze', Tiers: ['Bronze'], Heroes: ['Vanessa'],
  Tags: [], HiddenTags: [], DisplayTags: [], Tooltips: [{ text: 'Deal 5 damage', type: 'Active' }],
  TooltipReplacements: {}, Enchantments: {}, Shortlink: '',
})

beforeAll(() => {
  initDb(':memory:')
  loadCache({ items: [card('Airplane Glue'), card('Glue'), card('Cutlass'), card('Quill and Ink'), card('Rolling Pin'), card('Ice Pick')], skills: [], events: [], monsters: [], fetchedAt: '' } as CardCache)
})

describe('itemInSentence', () => {
  it('finds the longest exact title inside a sentence', () => {
    expect(itemInSentence('whats the chance i see airplane glue in a shop')?.Title).toBe('Airplane Glue')
    expect(itemInSentence('how likely is cutlass to show up?')?.Title).toBe('Cutlass')
  })
  it('rescues a typo, but not filler or a stray word', () => {
    expect(itemInSentence('whats the odds of airplan glue')?.Title).toBe('Airplane Glue')
    expect(itemInSentence('chance to see cutlas in shop')?.Title).toBe('Cutlass')
    expect(itemInSentence('what are the odds of winning the lottery')).toBeUndefined()
  })
  it('a piece of a title is not a typo of it', () => {
    expect(itemInSentence('roll a d20 die and I cast LICK on wollip. Rolling for CRIT')).toBeUndefined()
    expect(itemInSentence('whats the chance of quil and ink')?.Title).toBe('Quill and Ink')
  })
  it('a typo guess needs a plain odds word, not chat filler like roll', () => {
    expect(itemInSentence('i cast ice LICK on wollip, roll those bones!')).toBeUndefined()
    expect(itemInSentence('whats the chance of ice pik')?.Title).toBe('Ice Pick')
    expect(itemInSentence('does the shop roll ice pik')?.Title).toBe('Ice Pick')
    expect(itemInSentence('can i roll ice pick')?.Title).toBe('Ice Pick')
  })
  it('no item, no match', () => {
    expect(itemInSentence('what tier are shops on day 5')).toBeUndefined()
    expect(itemInSentence('is it a good day')).toBeUndefined()
  })
})

describe('naturalOddsReply', () => {
  it('stays out of the way without the key or an odds word', async () => {
    delete process.env.BAZAARDB_KEY
    expect(await naturalOddsReply('whats the chance i see airplane glue in a shop', '')).toBeNull()
    expect(await naturalOddsReply('airplane glue is great', '')).toBeNull()
  })
})
