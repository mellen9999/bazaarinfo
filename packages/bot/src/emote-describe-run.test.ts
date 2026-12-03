// describeEmotes end to end, with the image fetch and the API call stubbed: batching, the
// one-at-a-time retry, failure reporting, and the merge-save that keeps another writer's work.
import { describe, it, expect, mock, beforeEach, afterAll } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

process.env.ANTHROPIC_API_KEY = 'test'
let calls: string[][] = []
let reply: (names: string[]) => string | null = () => null

mock.module('./emote-image', () => ({
  loadEmoteImage: async (url: string) => (url === 'dead' ? null : { base64: 'AAAA', mediaType: 'image/png', frames: 1 }),
}))
mock.module('./ai-http', () => ({
  anthropicCall: async (o: { content: { type: string; text?: string }[] }) => {
    const names = o.content.filter((c) => c.type === 'text' && /^\d+\. /.test(c.text ?? '')).map((c) => c.text!.split(' ')[1])
    calls.push(names)
    return reply(names)
  },
}))

const { __setCachePathForTest, loadDescriptionCache, describeEmotes, getDescriptions } = await import('./emote-describe')

const dir = mkdtempSync(join(tmpdir(), 'emote-run-'))
const file = join(dir, 'emote-descriptions.json')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const item = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, src: '7tv' as const, url: name, animated: false, overlay: false, ...extra })
const json = (names: string[]) => JSON.stringify(names.map((name) => ({ name, desc: `${name} look`, use: `${name} use`, mood: 'funny' })))

beforeEach(async () => {
  calls = []
  writeFileSync(file, JSON.stringify({ have: { desc: 'already here', mood: 'happy' } }))
  __setCachePathForTest(file)
  await loadDescriptionCache()
})

describe('describeEmotes', () => {
  it('describes only what is missing, most-used first, and records source + overlay', async () => {
    reply = json
    const r = await describeEmotes([
      item('quiet'),
      item('have'),
      item('Kappa'), // hand-curated, never re-described
      item('loud', { usage: { count: 9, samples: [] }, src: 'twitch' }),
      item('hat', { overlay: true, usage: { count: 2, samples: [] } }),
    ], { channel: 'nl_kripp', delayMs: 0 })
    expect(calls).toEqual([['loud', 'hat', 'quiet']])
    expect(r.described).toEqual(['loud', 'hat', 'quiet'])
    expect(getDescriptions().loud.src).toBe('twitch')
    expect(getDescriptions().hat.overlay).toBe(true)
    expect(getDescriptions().quiet.src).toBeUndefined()
    expect(getDescriptions().have.desc).toBe('already here')
  })

  it('retries a fumbled batch one emote at a time and reports what still failed', async () => {
    // the batch reply drops b; alone, b is described; c never is; d has no image
    reply = (names) => (names.length > 1 ? json(names.filter((n) => n !== 'b' && n !== 'c')) : names[0] === 'b' ? json(names) : 'sorry')
    const r = await describeEmotes([item('a'), item('b'), item('c'), item('d', { url: 'dead' })], { channel: 'x', delayMs: 0 })
    expect(calls).toEqual([['a', 'b', 'c'], ['b'], ['c']])
    expect(r.described.sort()).toEqual(['a', 'b'])
    expect(r.failed.sort()).toEqual(['c', 'd'])
  })

  it('force redoes existing entries; a save keeps what another writer added meanwhile', async () => {
    reply = (names) => {
      // the describe script lands an entry on disk while this run is mid-flight
      const disk = JSON.parse(readFileSync(file, 'utf8'))
      disk.fromScript = { desc: 'new thing', mood: 'hype' }
      writeFileSync(file, JSON.stringify(disk))
      return json(names)
    }
    await describeEmotes([item('have')], { channel: 'x', force: true, delayMs: 0 })
    const disk = JSON.parse(readFileSync(file, 'utf8'))
    expect(disk.have.desc).toBe('have look')
    expect(disk.fromScript).toEqual({ desc: 'new thing', mood: 'hype' })
    expect(disk.Kappa).toBeDefined()
    expect(getDescriptions().fromScript?.desc).toBe('new thing')
  })

  it('stops after three dead batches instead of burning through the queue', async () => {
    reply = () => null
    const items = Array.from({ length: 40 }, (_, i) => item(`e${i}`))
    const r = await describeEmotes(items, { channel: 'x', delayMs: 0 })
    expect(r.described.length).toBe(0)
    expect(r.failed.length).toBe(40)
    // 3 batches of 8, each retried one by one, then it gives up
    expect(calls.length).toBe(3 * (1 + 8))
  })
})
