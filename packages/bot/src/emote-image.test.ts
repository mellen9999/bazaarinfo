import { describe, it, expect } from 'bun:test'
import { sniffType, pickFrames, frameStrip } from './emote-image'

describe('sniffType', () => {
  it('reads the magic bytes', () => {
    const pad = (b: number[]) => new Uint8Array([...b, ...Array(12).fill(0)])
    expect(sniffType(pad([0x89, 0x50, 0x4e, 0x47]))).toBe('image/png')
    expect(sniffType(pad([0x47, 0x49, 0x46, 0x38]))).toBe('image/gif')
    expect(sniffType(pad([0xff, 0xd8, 0xff]))).toBe('image/jpeg')
    expect(sniffType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('image/webp')
    expect(sniffType(new TextEncoder().encode('<html>not found</html>'))).toBeNull()
  })
})

describe('pickFrames', () => {
  it('spreads k picks across the animation, starting at the first frame', () => {
    expect(pickFrames(11)).toEqual([0, 2, 5, 8])
    expect(pickFrames(4)).toEqual([0, 1, 2, 3])
    expect(pickFrames(2)).toEqual([0, 1])
  })
})

const hasMagick = Bun.which('magick') !== null

describe.if(hasMagick)('frameStrip', () => {
  it('turns an animation into one strip of frames side by side', async () => {
    const gen = Bun.spawnSync(['magick', '-size', '8x8', 'xc:red', 'xc:blue', 'xc:lime', 'xc:yellow', 'xc:white', 'xc:black', 'gif:-'])
    const strip = await frameStrip(new Uint8Array(gen.stdout))
    expect(strip?.frames).toBe(4)
    expect(sniffType(strip!.png)).toBe('image/png')
    const size = Bun.spawnSync(['magick', 'identify', '-format', '%w %h', '-'], { stdin: strip!.png })
    // four 8px frames, each with a 2px border all round
    expect(size.stdout.toString()).toBe('48 12')
  })

  it('a still is not a strip', async () => {
    const gen = Bun.spawnSync(['magick', '-size', '8x8', 'xc:red', 'png:-'])
    expect(await frameStrip(new Uint8Array(gen.stdout))).toBeNull()
  })
})
