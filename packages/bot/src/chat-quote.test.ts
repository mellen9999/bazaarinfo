import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import { unlinkSync } from 'fs'
import { resolve } from 'path'
import { tmpdir } from 'os'

const db = await import('./db')
const hs = await import('./hslogs')
const q = await import('./chat-quote')
const { record } = await import('./chatbuf')

const realFetch = globalThis.fetch
let calls: string[] = []
let impl: (url: string) => Promise<Response>
let dbPath: string

const cov = { tier: 'cold', from: 'a', to: 'b', rolled_through: null, days_scanned: 1, days_skipped: 0, partial: false, exhausted: true }
const row = (u: string, m: string, ts: string) => ({ username: u, display_name: u, message: m, message_id: m, timestamp: ts, reply_to_id: null })
const ok = (data: unknown) => new Response(JSON.stringify({ data, coverage: cov }), { status: 200 })
const first: q.Rng = () => 0

beforeEach(() => {
  delete process.env.HEATSYNC_LOGS_KEY
  process.env.HEATSYNC_LOGS_URL = 'http://hs.test/api/v1/logs'
  hs.resetHslogs(); hs.setForgottenCheck(() => false)
  q.resetQuoteGames()
  calls = []
  impl = async () => ok([])
  globalThis.fetch = ((url: string) => { calls.push(String(url)); return impl(String(url)) }) as unknown as typeof fetch
  dbPath = resolve(tmpdir(), `.bazaarinfo-quote-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
  db.initDb(dbPath)
})
afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.HEATSYNC_LOGS_KEY
  try { db.closeDb() } catch {}
  for (const s of ['', '-wal', '-shm']) { try { unlinkSync(dbPath + s) } catch {} }
})

describe('isQuoteAsk', () => {
  // verbatim from the live log, 2026-12-22
  it.each([
    'lets play a game. pick a quote of a random offline chatter and we have to guess who said it',
    'give me a random log line from chat',
    'random quote from dongblob',
    'quote a random chatter',
    'pull a random message from someone',
    'quote something mellen said',
    'lets play guess that quote',
    'start the quote game',
    'can we play who said it',
    'guess the chat quote time',
    'whats a random quote from me from 6 months ago',
    'random quote from 2 years ago',
    'an old message of mine',
  ])('fires: %s', (a) => expect(q.isQuoteAsk(a, 'c')).toBe(true))

  it.each([
    'give me a motivational quote',
    'pick a random chatter',
    'what did mellen say earlier',
    'random hero',
    "i can't guess that quote, too hard",
    'guess who said it first lol',
    'what did chat say 6 months ago',
  ])('stays quiet: %s', (a) => expect(q.isQuoteAsk(a, 'c')).toBe(false))

  it('a bare "another one" only counts mid-game', async () => {
    db.logChat('c', 'bob', 'the lightning squares one shot you every time')
    db.flushWrites()
    await q.drawQuote('c', 'random quote from chat', { rng: first })
    expect(q.isQuoteAsk('another quote', 'c')).toBe(true)
    expect(q.isQuoteAsk('another one', 'c')).toBe(true)
    expect(q.isQuoteAsk('another one', 'c', Date.now() + 16 * 60_000)).toBe(false)
  })
})

describe('quoteTarget', () => {
  it('names the chatter, never a scope word', () => {
    expect(q.quoteTarget('random quote from dongblob')).toBe('dongblob')
    expect(q.quoteTarget('random quote from @Mellen')).toBe('mellen')
    expect(q.quoteTarget('random quote from chat')).toBe(null)
    expect(q.quoteTarget('pick a quote of a random offline chatter')).toBe(null)
  })
  it('"from me" is the asker', () => {
    expect(q.quoteTarget('whats a random quote from me from 6 months ago', 'Mellen')).toBe('mellen')
    expect(q.quoteTarget('random quote from me')).toBe(null)
  })
})

describe('quoteSpan', () => {
  const now = Date.parse('2026-12-22T19:43:00Z')
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  it.each([
    ['random quote from me from 6 months ago', '2026-06-10', '2026-07-10', '6 months ago'],
    ['random quote from a year ago', '2025-10-23', '2026-02-20', '1 year ago'],
    ['random quote from last year', '2025-01-01', '2025-12-31', '2025'],
    ['random quote from back in june', '2026-06-01', '2026-06-30', 'jun 2026'],
    ['random quote from december', '2025-12-01', '2025-12-31', 'dec 2025'],
    ['random quote from 2025', '2025-01-01', '2025-12-31', '2025'],
  ])('%s', (ask, from, to, label) => {
    const s = q.quoteSpan(ask, now)!
    expect([day(s.from), day(s.to), s.label]).toEqual([from, to, label])
  })
  it('no window, no span', () => {
    expect(q.quoteSpan('random quote from chat', now)).toBe(null)
    expect(q.quoteSpan('random quote from 2030', now)).toBe(null)
  })
})

describe('quotable', () => {
  it('keeps real sentences', () => expect(q.quotable('old Kripp would have farmed a +6 ammy Sadge', 'topkawaii')).toBe(true))
  it.each([
    ['!dearreynad', 'd0ud'],
    ['check this https://youtu.be/xyz out now pls', 'bob'],
    ['some streamlabs ad text that is long enough', 'streamlabs'],
    ['lol', 'bob'],
  ])('drops %s', (m, u) => expect(q.quotable(m, u)).toBe(false))
})

describe('drawQuote', () => {
  it('no key: draws from the local window', async () => {
    db.logChat('c', 'bob', 'the lightning squares one shot you every time')
    db.flushWrites()
    const d = await q.drawQuote('c', 'random quote from chat', { rng: first })
    expect(d.quote?.user).toBe('bob')
    expect(calls).toHaveLength(0)
  })

  it('goes to a random archived day, never the last two', async () => {
    process.env.HEATSYNC_LOGS_KEY = 'k'
    const today = new Date().toISOString().slice(0, 10)
    impl = async (url) => {
      if (url.includes('/days')) return ok([{ day: today, messages: 900, tier: 'hot' }, { day: '2026-05-10', messages: 400, tier: 'cold' }])
      if (url.includes('/messages')) return ok(url.includes('2026-05-10') ? [row('gleb178', 'Do those lightning squares one shot you?', '2026-05-10T20:58:33.000Z')] : [])
      return ok([])
    }
    const d = await q.drawQuote('c', 'give me a random log line from chat', { rng: first })
    expect(d.quote).toEqual({ user: 'gleb178', message: 'Do those lightning squares one shot you?', at: '2026-05-10 20:58:33' })
    expect(calls.some((u) => u.includes(today) && u.includes('/messages'))).toBe(false)
  })

  it('a guess-who game quotes someone in the room, from deep in their history', async () => {
    process.env.HEATSYNC_LOGS_KEY = 'k'
    record('c', 'dongblob', 'hi chat')
    impl = async (url) => {
      if (url.includes('/users/dongblob/profile')) return ok({ exists: true, username: 'dongblob', first_seen: '2026-05-01', last_seen: '2026-12-22', messages: 900, active_days: 80 })
      if (url.includes('/users/dongblob/messages')) return ok([row('dongblob', 'easy there tiger, small portions at a time', '2026-05-13T00:17:03.000Z')])
      return ok([])
    }
    const d = await q.drawQuote('c', 'pick a quote of a random offline chatter and we have to guess who said it', { rng: first })
    expect(d.quote?.user).toBe('dongblob')
    expect(d.quote?.at.slice(0, 10)).toBe('2026-05-13')
    // the game remembers it: a guess is judged against the real author
    expect(q.quoteGameLine('c', 'was it mellen?')).toContain('said by dongblob on 2026-05-13')
    expect(q.quoteGameLine('c', 'what is repentance')).toBe('')
  })

  it('never repeats a line within one game', async () => {
    db.logChat('c', 'bob', 'the lightning squares one shot you every time')
    db.logChat('c', 'amy', 'pyg boards are just so slow this patch')
    db.flushWrites()
    const a = await q.drawQuote('c', 'random quote from chat', { rng: first })
    const b = await q.drawQuote('c', 'another quote', { rng: first })
    expect(a.quote?.message).not.toBe(b.quote?.message)
  })

  it('"from me from 6 months ago" reads the asker inside that window only', async () => {
    process.env.HEATSYNC_LOGS_KEY = 'k'
    const now = Date.parse('2026-12-22T19:43:00Z')
    impl = async (url) => {
      if (url.includes('/users/mellen/profile')) return ok({ exists: true, username: 'mellen', first_seen: '2025-02-01', last_seen: '2026-12-22', messages: 9000, active_days: 300 })
      if (url.includes('/users/mellen/messages')) return ok([
        row('mellen', 'mr kitty os is the only distro that matters', '2026-12-01T10:00:00.000Z'),
        row('mellen', 'the lightning squares one shot you every time', '2026-06-20T10:00:00.000Z'),
      ])
      return ok([])
    }
    const d = await q.drawQuote('c', 'whats a random quote from me from 6 months ago', { asker: 'mellen', rng: first, now })
    expect(d.wanted).toBe('mellen')
    expect(d.quote?.at.slice(0, 10)).toBe('2026-06-20')
    const msgs = calls.filter((u) => u.includes('/users/mellen/messages'))
    expect(msgs.every((u) => decodeURIComponent(u).includes('2026-06') || decodeURIComponent(u).includes('2026-07'))).toBe(true)
  })

  it('nothing in the window: none, and the line says not to offer another time', async () => {
    process.env.HEATSYNC_LOGS_KEY = 'k'
    const now = Date.parse('2026-12-22T19:43:00Z')
    impl = async (url) => url.includes('/profile')
      ? ok({ exists: true, username: 'mellen', first_seen: '2026-11-01', last_seen: '2026-12-22', messages: 90, active_days: 20 })
      : ok([])
    const d = await q.drawQuote('c', 'random quote from me from 6 months ago', { asker: 'mellen', rng: first, now })
    expect(d.quote).toBe(null)
    expect(calls.some((u) => u.includes('/users/mellen/messages'))).toBe(false)
    expect(q.quoteLine(d.quote, d.wanted, d.span)).toContain('never offer a line from another time')
  })

  it('a name that is not a chatter is just a random draw', async () => {
    db.logChat('c', 'bob', 'the lightning squares one shot you every time')
    db.flushWrites()
    const d = await q.drawQuote('c', 'random quote from stream', { rng: first })
    expect(d.wanted).toBe(null)
    expect(d.quote?.user).toBe('bob')
  })
})

describe('quoteMissing', () => {
  const ctx = q.quoteLine({ user: 'mellen', message: 'holy moley its crazy out here', at: '2026-07-30 13:02:30' }, null)
  it('passes a verbatim recital', () => expect(q.quoteMissing('quote: "holy moley its crazy out here" (2026-07-30) — who said it?', ctx)).toBe(null))
  it('catches an invented line', () => expect(q.quoteMissing('quote: "whos stupid?" go on, guess', ctx)).toBe('holy moley its crazy out here'))
  it('nothing drawn, nothing checked', () => expect(q.quoteMissing('anything', 'no quote here')).toBe(null))
  it('a named ask says whose it is, no guessing', () => {
    expect(q.quoteLine({ user: 'bob', message: 'x y z w', at: '2026-07-30 13:02:30' }, 'bob')).toContain("say it's bob's — they named who")
    expect(ctx).toContain('keep the author secret')
  })
  it('none found says so plainly', () => expect(q.quoteLine(null, 'bob')).toContain("never make one up"))
})

describe('"another quote" with no live game', () => {
  it('is still a quote ask when it names a quote; a bare "another one" is not', () => {
    expect(q.isQuoteAsk('another quote', 'nogame')).toBe(true)
    expect(q.isQuoteAsk('next quote pls', 'nogame')).toBe(true)
    expect(q.isQuoteAsk('another quote from the movie', 'nogame')).toBe(false)
    expect(q.isQuoteAsk('another one', 'nogame')).toBe(false)
  })
})
