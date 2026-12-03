// one emote image, ready for the vision model. an animated emote's meaning is usually its
// motion, which one frame loses — so an animation becomes a strip of up to FRAMES frames, left
// to right, cut with imagemagick. transparency is flattened onto mid grey so dark outlines and
// light shapes both stay visible. no magick (or it chokes) → the raw file: the API reads a
// gif's first frame on its own.
import { log } from './log'

const FRAMES = 4
// big animations (1-4MB gifs) loaded 8 at a time need room — the 1st rescan lost 29 to tight limits
const FETCH_TIMEOUT = 20_000
const MAGICK_TIMEOUT = 30_000
// the API takes 5MB per image — the cap on what's SENT. a long animation's gif can be 13MB on
// the cdn and still cut down to a small strip, so downloads get their own, looser cap.
const MAX_BYTES = 4 * 1024 * 1024
const MAX_DOWNLOAD = 24 * 1024 * 1024
const BG = '#808080'

export interface EmoteImage {
  base64: string
  mediaType: string
  /** frames in the strip; 1 = a still */
  frames: number
}

export function sniffType(b: Uint8Array): string | null {
  if (b.length < 12) return null
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  return null
}

/** k frame indices spread evenly across n, always starting at frame 0 */
export function pickFrames(n: number, k = FRAMES): number[] {
  if (n <= k) return Array.from({ length: n }, (_, i) => i)
  return Array.from({ length: k }, (_, i) => Math.floor((i * n) / k))
}

let magickMissing = false

async function magick(args: string[], input: Uint8Array): Promise<Uint8Array | null> {
  if (magickMissing) return null
  try {
    const p = Bun.spawn(['magick', ...args], { stdin: input, stdout: 'pipe', stderr: 'ignore' })
    const timer = setTimeout(() => p.kill(), MAGICK_TIMEOUT)
    const out = new Uint8Array(await new Response(p.stdout).arrayBuffer())
    const code = await p.exited
    clearTimeout(timer)
    return code === 0 && out.length > 0 ? out : null
  } catch (e) {
    // spawn throws when the binary isn't installed — say so once, then stop trying
    magickMissing = true
    log(`emote-image: imagemagick unavailable, sending raw images (${e instanceof Error ? e.message : e})`)
    return null
  }
}

export async function frameStrip(raw: Uint8Array): Promise<{ png: Uint8Array; frames: number } | null> {
  const ident = await magick(['identify', '-format', '%n\n', '-'], raw)
  const n = ident ? parseInt(new TextDecoder().decode(ident).split('\n')[0], 10) : NaN
  if (!Number.isFinite(n) || n < 2) return null
  const keep = new Set(pickFrames(n))
  const drop = Array.from({ length: n }, (_, i) => i).filter((i) => !keep.has(i))
  const png = await magick([
    '-', '-coalesce',
    ...(drop.length ? ['-delete', drop.join(',')] : []),
    '-background', BG, '-alpha', 'remove', '-alpha', 'off',
    '-bordercolor', '#ffffff', '-border', '2', '+append', '+repage', 'png:-',
  ], raw)
  return png ? { png, frames: keep.size } : null
}

async function still(raw: Uint8Array): Promise<Uint8Array | null> {
  return magick(['-[0]', '-background', BG, '-alpha', 'remove', '-alpha', 'off', '+repage', 'png:-'], raw)
}

export async function loadEmoteImage(url: string, animated: boolean): Promise<EmoteImage | null> {
  let raw: Uint8Array
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT) })
    if (!res.ok) return null
    raw = new Uint8Array(await res.arrayBuffer())
  } catch {
    return null
  }
  const rawType = sniffType(raw)
  if (!rawType || raw.length > MAX_DOWNLOAD) return null

  if (animated) {
    const strip = await frameStrip(raw)
    if (strip && strip.png.length <= MAX_BYTES) {
      return { base64: Buffer.from(strip.png).toString('base64'), mediaType: 'image/png', frames: strip.frames }
    }
  }
  const flat = await still(raw)
  if (flat && flat.length <= MAX_BYTES) return { base64: Buffer.from(flat).toString('base64'), mediaType: 'image/png', frames: 1 }
  return raw.length <= MAX_BYTES ? { base64: Buffer.from(raw).toString('base64'), mediaType: rawType, frames: 1 } : null
}
