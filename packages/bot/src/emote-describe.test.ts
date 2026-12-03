import { describe, it, expect, beforeEach, afterAll } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import {
  __setCachePathForTest, loadDescriptionCache, getDescriptions, lookupEmote, emoteGloss,
  emoteUsage, parseDescriptions, describeContent, describeSystem,
} from './emote-describe'

const dir = mkdtempSync(join(tmpdir(), 'emote-desc-'))
const file = join(dir, 'emote-descriptions.json')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

beforeEach(() => {
  rmSync(file, { force: true })
  __setCachePathForTest(file)
})

describe('emoteUsage', () => {
  const lines = [
    'krippPain he sold it',
    'krippPain',
    'krippPain',
    '@wollip krippPain why',
    'krippArm_TK hmm',
    'chud chud chud',
    'nothing here',
  ]

  it('counts each line once per emote, modifier variants toward the base', () => {
    const u = emoteUsage(lines, ['krippPain', 'krippArm', 'chud', 'oh'])
    expect(u.get('krippPain')?.count).toBe(4)
    expect(u.get('krippArm')?.count).toBe(1)
    expect(u.get('chud')?.count).toBe(1)
    expect(u.has('oh')).toBe(false)
  })

  it('samples prefer lines with words around the emote and hide who was @named', () => {
    const s = emoteUsage(lines, ['krippPain']).get('krippPain')!.samples
    expect(s[0]).toBe('krippPain he sold it')
    expect(s).toContain('@someone krippPain why')
    expect(s.join(' ')).not.toContain('wollip')
    // the bare repeat is deduped
    expect(s.filter((l) => l === 'krippPain').length).toBe(1)
  })

  it('spreads samples across the window and clips long lines', () => {
    const many = Array.from({ length: 40 }, (_, i) => `line ${i} LICK ${'x'.repeat(i === 39 ? 200 : 0)}`)
    const s = emoteUsage(many, ['LICK']).get('LICK')!.samples
    expect(s.length).toBe(4)
    expect(s[0].startsWith('line 0 ')).toBe(true)
    expect(s.some((l) => l.startsWith('line 30 '))).toBe(true)
    expect(s.every((l) => l.length <= 120)).toBe(true)
  })
})

describe('parseDescriptions', () => {
  it('reads a fenced reply, keeps only asked names, normalizes fields', () => {
    const text = 'here:\n```json\n[{"name":"krippPain","desc":"Kripp grimacing emote","use":"used for misplays","mood":"pain","word":false},'
      + '{"name":"stranger","desc":"x","mood":"funny"},'
      + '{"name":"oh","desc":"hamster staring","use":"mild surprise","mood":"shock","word":true},'
      + '{"name":"EZ","desc":"smug","avoid":"not genuine praise","mood":"sarcasm"}]\n```'
    const got = parseDescriptions(text, ['krippPain', 'oh', 'EZ'])
    expect([...got.keys()]).toEqual(['krippPain', 'oh', 'EZ'])
    expect(got.get('krippPain')).toEqual({ desc: 'Kripp grimacing', use: 'misplays', mood: 'neutral' })
    expect(got.get('oh')?.word).toBe(true)
    expect(got.get('EZ')?.avoid).toBe('genuine praise')
  })

  it('keeps a plain-word name inside its own description, strips an emote-shaped one', () => {
    const got = parseDescriptions('[{"name":"Cat","desc":"orange cat loafing","mood":"cute"},{"name":"KEKW","desc":"KEKW laughing man","mood":"funny"}]', ['Cat', 'KEKW'])
    expect(got.get('Cat')?.desc).toBe('orange cat loafing')
    expect(got.get('KEKW')?.desc).toBe('laughing man')
  })

  it('clips overlong fields at a word boundary', () => {
    const long = 'word '.repeat(40).trim()
    const d = parseDescriptions(JSON.stringify([{ name: 'x1', desc: long, use: long, mood: 'funny' }]), ['x1']).get('x1')!
    expect(d.desc.length).toBeLessThanOrEqual(90)
    expect(d.use!.length).toBeLessThanOrEqual(80)
    expect(d.desc.endsWith('word')).toBe(true)
  })

  it('returns nothing for junk', () => {
    expect(parseDescriptions('sorry, cannot help', ['a']).size).toBe(0)
    expect(parseDescriptions('[{"name": broken', ['a']).size).toBe(0)
  })
})

describe('describe request', () => {
  it('labels every image with its name, source and chat evidence', () => {
    const img = { base64: 'AAAA', mediaType: 'image/png', frames: 4 }
    const content = describeContent([
      { item: { name: 'krippPain', src: 'twitch', url: '', animated: true, overlay: false, usage: { count: 2, samples: ['krippPain he sold it'] } }, img },
      { item: { name: 'wavE', src: '7tv', url: '', animated: false, overlay: true }, img: { ...img, frames: 1 } },
    ]) as { type: string; text?: string }[]
    expect(content.map((c) => c.type)).toEqual(['text', 'image', 'text', 'image', 'text'])
    expect(content[0].text).toContain('1. krippPain (twitch, animated, 4 frames)')
    expect(content[0].text).toContain('2 lines in 30 days')
    expect(content[0].text).toContain('"krippPain he sold it"')
    expect(content[2].text).toContain('2. wavE (7tv, overlay)')
    expect(content[2].text).toContain('did not use it')
    expect(describeSystem('nl_kripp')).toContain('#nl_kripp')
  })
})

describe('glossary file', () => {
  it('an unreadable file is never overwritten', async () => {
    writeFileSync(file, '{ not json')
    await loadDescriptionCache()
    expect(readFileSync(file, 'utf8')).toBe('{ not json')
  })
})

describe('lookupEmote', () => {
  it('matches exact case and resolves twitch modifier variants', async () => {
    await loadDescriptionCache()
    getDescriptions().krippArm = { desc: 'Kripp flexing', mood: 'chad', use: 'flexing', src: 'twitch' }
    expect(lookupEmote('krippArm_TK')?.name).toBe('krippArm')
    expect(lookupEmote('krippArm')?.name).toBe('krippArm')
    expect(lookupEmote('kripparm')).toBeNull()
    expect(emoteGloss(lookupEmote('EZ')!.d)).toBe('smug face, too easy; mock ease after a win; not genuine praise')
  })
})
