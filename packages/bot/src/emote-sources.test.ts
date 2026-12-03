import { describe, it, expect } from 'bun:test'
import { from7tv, mergeSources, type EmoteSource } from './emote-sources'

describe('from7tv', () => {
  it('points animated emotes at the gif, stills at webp', () => {
    expect(from7tv({ name: 'a', id: 'X1', overlay: false, animated: true }).url).toBe('https://cdn.7tv.app/emote/X1/4x.gif')
    expect(from7tv({ name: 'b', id: 'X2', overlay: true, animated: false })).toEqual({
      name: 'b', src: '7tv', url: 'https://cdn.7tv.app/emote/X2/4x.webp', animated: false, overlay: true,
    })
  })
})

describe('mergeSources', () => {
  it('keeps one entry per name, the earliest list winning', () => {
    const e = (name: string, src: EmoteSource['src']): EmoteSource => ({ name, src, url: '', animated: false, overlay: false })
    const merged = mergeSources([e('krippPog', '7tv')], [e('krippPog', 'twitch'), e('krippRage', 'twitch')], [e('CokeTime', 'bttv')])
    expect(merged.map((m) => `${m.name}:${m.src}`)).toEqual(['krippPog:7tv', 'krippRage:twitch', 'CokeTime:bttv'])
  })
})
