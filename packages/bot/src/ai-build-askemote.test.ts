// an emote name in the ask (heatsync inventory, 7tv) must reach the model as an emote, never
// left for it to guess a source ("it's a BTTV emote") or hunt for in the game data.
import { describe, it, expect, beforeAll } from 'bun:test'
import { initDb } from './db'
import { loadStore } from './store'
import { buildUserMessage } from './ai-build'
import { addHeatsyncEmotes, noteBotHsEmote, addChannelEmote } from './emotes'
import { getDescriptions } from './emote-describe'

beforeAll(async () => {
  initDb(':memory:')
  await loadStore()
  addHeatsyncEmotes(['ass11'])
  const d = getDescriptions()
  d.krippPain = { desc: 'Kripp grimacing', mood: 'sad', use: 'reacting to a painful misplay', src: 'twitch' }
  d.chud = { desc: 'pot-bellied terrier', mood: 'funny', use: 'mocking a slob', avoid: 'a compliment' }
  d.oh = { desc: 'staring hamster', mood: 'shock', use: 'mild surprise', word: true }
  addChannelEmote('#askemote', 'chud')
})

describe('emote names in the ask', () => {
  it('flags a known emote that has no description', () => {
    const r = buildUserMessage('thoughts on ass11 ?', { user: 'mellen', channel: '#askemote' } as any)
    expect(r.text).toContain('Emote names in the ask: ass11')
  })

  it('tells the model it may post back an emote the bot owns', () => {
    noteBotHsEmote('ass11')
    const r = buildUserMessage('thoughts on ass11 ?', { user: 'mellen', channel: '#askemote' } as any)
    expect(r.text).toContain('you own ass11 too')
  })

  it('stays quiet when no token is an emote', () => {
    const r = buildUserMessage('thoughts on the weather ?', { user: 'mellen', channel: '#askemote' } as any)
    expect(r.text).not.toContain('Emote names in the ask')
  })
})

describe('described emotes in the ask', () => {
  it('a normal ask carries what each emote means to chat', () => {
    const r = buildUserMessage('what does chud mean?', { user: 'mellen', channel: '#askemote' } as any)
    expect(r.text).toContain('Emotes in the ask (what chat means by each): chud = pot-bellied terrier; mocking a slob; not a compliment')
  })

  it('marks emotes the bot cannot post, and resolves twitch modifier variants', () => {
    const r = buildUserMessage('is pyg good krippPain_SG', { user: 'mellen', channel: '#askemote' } as any)
    expect(r.text).toContain("krippPain = Kripp grimacing; reacting to a painful misplay (can't post)")
  })

  it('skips names that double as plain words', () => {
    const r = buildUserMessage('oh is pyg good', { user: 'mellen', channel: '#askemote' } as any)
    expect(r.text).not.toContain('Emotes in the ask (what chat')
  })
})

describe('creative asks', () => {
  it('feature the emote even with punctuation stuck to it', () => {
    const r = buildUserMessage('spam chud?', { user: 'mellen', channel: '#askemote' } as any)
    expect(r.text).toContain('Emotes in request — FEATURE these prominently: chud: pot-bellied terrier')
  })
})
