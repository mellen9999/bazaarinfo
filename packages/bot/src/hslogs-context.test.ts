import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import { unlinkSync } from 'fs'
import { resolve } from 'path'
import { tmpdir } from 'os'

const db = await import('./db')
const hs = await import('./hslogs')
const ctx = await import('./hslogs-context')
const { buildChatRecall, planRecallPrefetch } = await import('./ai-build-recall')
const { findReferencedUser } = await import('./ai-query')
const { isKnownChatter, planLorePrefetch, buildLoreDossier } = await import('./lore')
const { personNeed, buildPersonDossier } = await import('./person-dossier')

const realFetch = globalThis.fetch
let calls: string[] = []
let impl: (url: string, init?: RequestInit) => Promise<Response>
let dbPath: string

const cov = { tier: 'hot', from: 'a', to: 'b', rolled_through: null, days_scanned: 1, days_skipped: 0, partial: false, exhausted: true }
const row = (u: string, m: string, ts: string) => ({ username: u, display_name: u, message: m, message_id: m, timestamp: ts, reply_to_id: null })
const ok = (data: unknown) => new Response(JSON.stringify({ data, coverage: cov }), { status: 200 })
const profile = (messages: number, first = '2026-04-24T00:00:00.000Z') => ok({ exists: true, username: 'x', first_seen: first, last_seen: '2026-10-01T00:00:00.000Z', messages, active_days: 9 })
// a fetch that only ends when its signal aborts, like the real one
const hang = (_u: string, init?: RequestInit) => new Promise<Response>((_, rej) => init?.signal?.addEventListener('abort', () => rej(new DOMException('a', 'AbortError'))))

function cleanPath(p: string) {
  for (const s of ['', '-wal', '-shm']) { try { unlinkSync(p + s) } catch {} }
}

beforeEach(() => {
  delete process.env.HEATSYNC_LOGS_KEY // a developer's .env must never leak in
  process.env.HEATSYNC_LOGS_URL = 'http://hs.test/api/v1/logs'
  hs.resetHslogs(); hs.setForgottenCheck(() => false)
  calls = []
  impl = async () => ok([])
  globalThis.fetch = ((url: string, init?: RequestInit) => { calls.push(String(url)); return impl(String(url), init) }) as unknown as typeof fetch
  dbPath = resolve(tmpdir(), `.bazaarinfo-hsctx-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
  db.initDb(dbPath)
})
afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.HEATSYNC_LOGS_KEY
  try { db.closeDb() } catch {}
  cleanPath(dbPath)
})

const withKey = () => { process.env.HEATSYNC_LOGS_KEY = 'k' }

describe('prefetchHistory', () => {
  it('no key → null, nothing fetched', async () => {
    expect(await ctx.prefetchHistory('c', { content: 'boomerang' })).toBeNull()
    expect(calls.length).toBe(0)
  })

  it('nothing needed → null, nothing fetched', async () => {
    withKey()
    expect(await ctx.prefetchHistory('c', {})).toBeNull()
    expect(await ctx.prefetchHistory('c', { userSearch: 'x' })).toBeNull() // no user to search for
    expect(calls.length).toBe(0)
  })

  it('runs only the needed calls, all in parallel', async () => {
    withKey()
    impl = (url) => (url.includes('/profile') ? Promise.resolve(profile(5)) : new Promise(() => {}))
    const p = ctx.prefetchHistory('c', { user: 'Bob', userSearch: 'boomerang', userOldest: true, profiles: ['bob'] }, 60)
    await Bun.sleep(10)
    expect(calls.length).toBe(3) // q-filtered messages, oldest messages, profile — all in flight before any resolved
    expect(calls.some((u) => u.includes('/users/bob/messages') && u.includes('q=boomerang'))).toBe(true)
    expect(calls.some((u) => u.includes('order=old'))).toBe(true)
    const r = await p
    expect(r?.profiles?.get('bob')?.messages).toBe(5)
    expect(r?.userSearch).toBeUndefined()
  })

  it('one total budget: slow calls are aborted, the wait is bounded', async () => {
    withKey()
    impl = hang
    const t = performance.now()
    const r = await ctx.prefetchHistory('c', { content: 'a', user: 'bob', userOldest: true, profiles: ['bob'] }, 80)
    expect(r).toBeNull()
    expect(performance.now() - t).toBeLessThan(400)
  })

  it('bounded even when fetch ignores the abort signal', async () => {
    withKey()
    impl = () => new Promise(() => {})
    const t = performance.now()
    expect(await ctx.prefetchHistory('c', { content: 'a' }, 60)).toBeNull()
    expect(performance.now() - t).toBeLessThan(400)
  })

  it('partial: fast answers are kept, the slow one is dropped', async () => {
    withKey()
    impl = (url, init) => (url.includes('/search') ? Promise.resolve(ok([row('a', 'hi', '2026-05-01T00:00:00.000Z')])) : hang(url, init))
    const r = await ctx.prefetchHistory('c', { content: 'hi', user: 'bob', userOldest: true }, 80)
    expect(r?.content?.length).toBe(1)
    expect(r?.userOldest).toBeUndefined()
  })

  it('a failing call (5xx) leaves the others intact; all failing → null', async () => {
    withKey()
    impl = async (url) => (url.includes('/profile') ? new Response('', { status: 500 }) : ok([row('a', 'hi', '2026-05-01T00:00:00.000Z')]))
    const r = await ctx.prefetchHistory('c', { content: 'hi', profiles: ['bob'] })
    expect(r?.content?.length).toBe(1)
    expect(r?.profiles).toBeUndefined()
    hs.resetHslogs()
    impl = async () => new Response('', { status: 500 })
    expect(await ctx.prefetchHistory('c', { content: 'hi', profiles: ['bob'] })).toBeNull()
  })

  it('never throws on garbage or a throwing fetch', async () => {
    withKey()
    impl = async () => new Response('{nope', { status: 200 })
    expect(await ctx.prefetchHistory('c', { content: 'x', profiles: ['u'], footprint: 't' })).toBeNull()
    globalThis.fetch = (() => { throw new Error('boom') }) as unknown as typeof fetch
    hs.resetHslogs()
    expect(await ctx.prefetchHistory('c', { content: 'x' })).toBeNull()
  })

  it('202 (computing) is not an answer', async () => {
    withKey()
    impl = async () => new Response('{"status":"computing"}', { status: 202 })
    expect(await ctx.prefetchHistory('c', { footprint: 'tidolar' })).toBeNull()
  })

  it('forgotten users never reach the wire', async () => {
    withKey()
    hs.setForgottenCheck((u) => u === 'gone')
    expect(await ctx.prefetchHistory('c', { user: 'gone', userOldest: true, profiles: ['gone'] })).toBeNull()
    expect(calls.length).toBe(0)
  })
})

describe('api quirks', () => {
  it('content search is windowed to the local horizon, asks for 50, ranks by term overlap', async () => {
    withKey()
    impl = async () => ok([row('a', 'just boomerang', '2026-03-03T00:00:00.000Z'), row('b', 'boomerang and shield together', '2026-03-02T00:00:00.000Z')])
    const r = await ctx.prefetchHistory('c', { content: 'boomerang shield', before: '2026-09-01T00:00:00.000Z' })
    expect(calls[0]).toContain('limit=50')
    expect(calls[0]).toContain('to=2026-09-01T00%3A00%3A00.000Z')
    expect(r?.content?.map((x) => x.message)).toEqual(['boomerang and shield together', 'just boomerang'])
  })

  it('hands the server a walk budget that ends before our own deadline', async () => {
    withKey()
    await ctx.prefetchHistory('c', { content: 'boomerang', before: '2026-09-01T00:00:00.000Z' })
    const b = Number(new URL(calls[0]).searchParams.get('budget_ms'))
    expect(b).toBeGreaterThanOrEqual(300)
    expect(b).toBeLessThanOrEqual(ctx.BUDGET_MS - 300)
  })

  it('follows next_cursor while rows are short', async () => {
    withKey()
    impl = async (url) => {
      const second = url.includes('cursor=c1')
      return new Response(JSON.stringify({ data: [row('bob', second ? 'two' : 'one', '2026-03-01T00:00:00.000Z')], coverage: cov, next_cursor: second ? undefined : 'c1' }), { status: 200 })
    }
    const r = await ctx.prefetchHistory('c', { user: 'bob', userOldest: true })
    expect(r?.userOldest?.map((x) => x.message)).toEqual(['one', 'two'])
    expect(calls.length).toBe(2)
  })

  it('empty + partial is unknown, not none', async () => {
    withKey()
    impl = async () => new Response(JSON.stringify({ data: [], coverage: { ...cov, partial: true }, next_cursor: undefined }), { status: 200 })
    expect(await ctx.prefetchHistory('c', { user: 'bob', userOldest: true, content: 'zzz yyy' })).toBeNull()
    hs.resetHslogs()
    impl = async () => ok([])
    expect((await ctx.prefetchHistory('c', { user: 'bob', userOldest: true }))?.userOldest).toEqual([])
  })

  it('202s inside the budget are retried until the job is ready', async () => {
    withKey()
    let n = 0
    impl = async (url) => {
      if (url.includes('/days')) return ok([{ day: '2026-04-24', messages: 9, tier: 'cold' }])
      return n++ < 2
        ? new Response('{"status":"computing"}', { status: 202, headers: { 'retry-after': '0.05' } })
        : new Response(JSON.stringify({ status: 'ready', computed_at: 'x', data: { term: 't', count: 3, distinct_users: 1, first_seen: null }, coverage: cov }), { status: 200 })
    }
    const r = await ctx.prefetchHistory('c', { footprint: 't' }, 3000)
    expect(r?.footprint?.count).toBe(3)
    expect(r?.firstDay).toBe('2026-04-24')
    expect(calls.filter((u) => u.includes('term-footprint')).length).toBe(3)
  })

  it('top-chatters drops the bot itself and known bots', async () => {
    withKey()
    impl = async () => ok([{ username: 'bazaarinfo', messages: 9, active_days: 1 }, { username: 'Nightbot', messages: 8, active_days: 1 }, { username: 'amy', messages: 7, active_days: 1 }])
    expect((await hs.getTopChatters('c', 7))?.data.map((c) => c.username)).toEqual(['amy'])
  })
})

describe('mergeHistory', () => {
  const local = [
    { username: 'bob', message: 'local newest', created_at: '2026-10-10 10:00:00' },
    { username: 'bob', message: 'local oldest', created_at: '2026-09-20 10:00:00' },
  ]

  it('adds only remote rows older than the oldest local row', () => {
    const remote = [
      row('bob', 'older than horizon', '2026-08-01T00:00:00.000Z'),
      row('bob', 'newer than horizon', '2026-10-01T00:00:00.000Z'),
      row('bob', 'exactly horizon', '2026-09-20T10:00:00.000Z'),
    ]
    const out = ctx.mergeHistory(local, remote)
    expect(out.map((r) => r.message)).toEqual(['local newest', 'local oldest', 'older than horizon'])
    expect(out[2].created_at).toBe('2026-08-01 00:00:00')
  })

  it('dedupes by lowercase user + normalized text, also within remote', () => {
    const remote = [
      row('BOB', '  Local   OLDEST ', '2026-01-01T00:00:00.000Z'),
      row('amy', 'dup', '2026-02-01T00:00:00.000Z'),
      row('AMY', 'DUP', '2026-02-02T00:00:00.000Z'),
    ]
    expect(ctx.mergeHistory(local, remote).map((r) => r.message)).toEqual(['local newest', 'local oldest', 'dup'])
  })

  it('empty local has no horizon: everything remote counts', () => {
    const out = ctx.mergeHistory([], [row('a', 'x', '2026-10-11T00:00:00.000Z'), row('b', 'y', '2026-01-01T00:00:00.000Z')])
    expect(out.length).toBe(2)
  })

  it('oldestFirst puts the older remote rows ahead of local', () => {
    const out = ctx.mergeHistory(local, [row('bob', 'ancient', '2026-03-01T00:00:00.000Z'), row('bob', 'old', '2026-04-01T00:00:00.000Z')], { oldestFirst: true })
    expect(out.map((r) => r.message)).toEqual(['ancient', 'old', 'local newest', 'local oldest'])
  })

  it('null / empty / malformed remote returns local untouched', () => {
    expect(ctx.mergeHistory(local, null)).toBe(local)
    expect(ctx.mergeHistory(local, undefined)).toBe(local)
    expect(ctx.mergeHistory(local, [])).toBe(local)
    expect(ctx.mergeHistory(local, [{ nope: 1 } as never, null as never])).toBe(local)
  })
})

describe('remote pasta', () => {
  const rows = [
    { text: 'whammy cane lion day 1,847 of asking', repeats: 316, users: 40, days: 12, first_at: 'x', last_at: 'y' },
    { text: 'unrelated spam wall', repeats: 900, users: 3, days: 2, first_at: 'x', last_at: 'y' },
  ]
  it('picks the keyword match, not the loudest row', () => {
    const hit = ctx.pickRemotePasta('remind me of the whammy cane copypasta', rows)
    expect(hit?.message).toContain('whammy')
    expect(hit?.reps).toBe(316)
    expect(hit?.coverage).toBeGreaterThanOrEqual(2)
  })
  it('no keyword overlap or no keywords → null', () => {
    expect(ctx.pickRemotePasta('remind me of the zzzqqq copypasta', rows)).toBeNull()
    expect(ctx.pickRemotePasta('remind me of the pasta', rows)).toBeNull()
    expect(ctx.pickRemotePasta('whammy', null)).toBeNull()
  })
  it('remotePasta: no key → null without fetch; key → hit', async () => {
    expect(await ctx.remotePasta('c', 'the whammy cane copypasta')).toBeNull()
    expect(calls.length).toBe(0)
    withKey()
    impl = async () => ok(rows)
    expect((await ctx.remotePasta('c', 'the whammy cane copypasta'))?.reps).toBe(316)
  })
})

describe('old-window pastas come from heatsync', () => {
  const pasta = 'Dearest Reynad, it has come to my attention that my opponent has obtained items that have allowed him to defeat me'
  it('a keywordless ask past the local window asks heatsync for that window', () => {
    withKey()
    db.logChat('c', 'someone', 'hello there friend'); db.flushWrites()
    db.getDb().run(`UPDATE chat_messages SET created_at = datetime('now', '-10 days')`)
    const need = planRecallPrefetch('what was that copypasta from last month', 'c', 'asker')
    expect(need?.windowPastas?.to).toBeDefined()
    expect(need?.windowPastas?.from! < need?.windowPastas?.to!).toBe(true)
  })
  it('a window local already covers costs nothing', () => {
    withKey()
    db.logChat('c', 'someone', 'hello there friend'); db.flushWrites()
    db.getDb().run(`UPDATE chat_messages SET created_at = datetime('now', '-40 days')`)
    expect(planRecallPrefetch('what was that copypasta from last week', 'c', 'asker')).toBeNull()
  })
  it('the remote top pasta is the answer when local has no match', () => {
    const out = buildChatRecall('what was that copypasta from last month', 'c', 'asker', { windowPastas: [{ text: pasta, repeats: 40, users: 12, days: 3, first_at: '2026-11-01T00:00:00.000Z', last_at: '2026-11-03T00:00:00.000Z' }] })
    expect(out).toContain('VERBATIM')
    expect(out).toContain('Dearest Reynad')
  })
})

describe('planRecallPrefetch — only when recall will run', () => {
  it('no key → null', () => {
    expect(planRecallPrefetch('what did bob say earlier about boomerang', 'c', 'asker')).toBeNull()
  })

  it('ordinary replies cost nothing', () => {
    withKey()
    expect(planRecallPrefetch('whats the best item for shield', 'c', 'asker')).toBeNull()
    expect(planRecallPrefetch('hello', 'c', 'asker')).toBeNull()
  })

  it('content recall → a keyword search', () => {
    withKey()
    const need = planRecallPrefetch('anything funny about boomerang earlier', 'c', 'asker')
    expect(need?.content).toContain('boomerang')
    expect(need?.user).toBeUndefined()
  })

  it('@mention → profile existence + that user\'s search/recent', () => {
    withKey()
    const need = planRecallPrefetch('what did @OldTimer say about boomerang', 'c', 'asker')
    expect(need?.user).toBe('oldtimer')
    expect(need?.profiles).toEqual(['oldtimer'])
    expect(need?.userSearch).toContain('boomerang')
    expect(need?.userRecent).toBe(true)
  })

  it('"first message" → oldest', () => {
    withKey()
    expect(planRecallPrefetch('what was @oldtimer first message', 'c', 'asker')?.userOldest).toBe(true)
  })

  it('local rows already filling the recent read skip the recent fetch', () => {
    withKey()
    for (let i = 0; i < 12; i++) db.logChat('c', 'oldtimer', `message number ${i} here`)
    db.flushWrites()
    const need = planRecallPrefetch('what did @oldtimer say about boomerang', 'c', 'asker')
    expect(need?.userRecent).toBeUndefined()
  })

  it('all-time count → profile; windowed word count past the local horizon → term-count capped at it', () => {
    withKey()
    expect(planRecallPrefetch('how many messages did @oldtimer send all time', 'c', 'asker')?.profiles).toContain('oldtimer')
    db.logChat('c', 'oldtimer', 'hello there friend')
    db.flushWrites()
    db.getDb().run(`UPDATE chat_messages SET created_at = datetime('now', '-10 days')`)
    const need = planRecallPrefetch('how many times did @oldtimer say "boomerang" in the last 3 months', 'c', 'asker')
    expect(need?.words?.term).toBe('boomerang')
    expect(need?.words?.to).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/)
    // window fully inside local retention → local answers, no word fetch
    expect(planRecallPrefetch('how many times did @oldtimer say "boomerang" this week', 'c', 'asker')?.words).toBeUndefined()
  })

  it('pasta recall: fetched only when local has no matching pasta', () => {
    withKey()
    expect(planRecallPrefetch('remind me of the whammy cane copypasta', 'c', 'asker')).toEqual({ pasta: 'remind me of the whammy cane copypasta' })
    for (let i = 0; i < 4; i++) db.logChat('c', `u${i}`, 'whammy cane lion '.repeat(15))
    db.flushWrites()
    expect(planRecallPrefetch('remind me of the whammy cane copypasta', 'c', 'asker')).toBeNull()
  })
})

describe('builders with a remote result, and the fallback when it is null', () => {
  const old = (m: string, days: number) => ({ username: 'oldtimer', display_name: 'oldtimer', message: m, message_id: m, timestamp: new Date(Date.now() - days * 86_400_000).toISOString(), reply_to_id: null })

  it('null remote === no remote: byte-identical recall', () => {
    db.logChat('c', 'oldtimer', 'i love the boomerang build')
    db.flushWrites()
    const q = 'what did @oldtimer say about boomerang'
    const base = buildChatRecall(q, 'c', 'asker')
    expect(base).toContain('boomerang')
    expect(buildChatRecall(q, 'c', 'asker', null)).toBe(base)
    expect(buildChatRecall(q, 'c', 'asker', {})).toBe(base)
  })

  it('remote fills time older than the local horizon', () => {
    db.logChat('c', 'oldtimer', 'i love the boomerang build')
    db.flushWrites()
    const out = buildChatRecall('what did @oldtimer say about boomerang', 'c', 'asker', {
      userSearch: [old('ancient boomerang hot take', 90), old('i love the boomerang build', 0)],
    })
    expect(out).toContain('ancient boomerang hot take')
    expect(out.match(/i love the boomerang build/g)?.length).toBe(1) // not duplicated
  })

  it('a user who exists only in old history is still found (profile.exists)', () => {
    expect(findReferencedUser('what did @ghostly say', 'c')).toBeNull()
    const profiles = new Map([['ghostly', { exists: true, username: 'ghostly', first_seen: '2026-04-24T00:00:00.000Z', last_seen: '2026-05-01T00:00:00.000Z', messages: 40, active_days: 3 }]])
    expect(findReferencedUser('what did @ghostly say', 'c', { profiles })).toBe('ghostly')
    expect(findReferencedUser('what did @ghostly say', 'c', {})).toBeNull()
  })

  it('oldest-message ask leads with the remote history', () => {
    db.logChat('c', 'oldtimer', 'a recent line about stuff')
    db.flushWrites()
    const out = buildChatRecall('what was @oldtimer first message', 'c', 'asker', { userOldest: [old('the very first line ever', 120)] })
    expect(out.indexOf('the very first line ever')).toBeLessThan(out.indexOf('a recent line about stuff'))
  })

  it('all-time total never drops below local; remote profile can raise it', () => {
    db.logChat('c', 'oldtimer', 'one')
    db.flushWrites()
    const profiles = new Map([['oldtimer', { exists: true, username: 'oldtimer', first_seen: '2026-04-24T00:00:00.000Z', last_seen: 'x', messages: 4000, active_days: 90 }]])
    expect(buildChatRecall('how many messages did @oldtimer send all time', 'c', 'asker', { profiles })).toContain('4000 total')
    expect(buildChatRecall('how many messages did @oldtimer send all time', 'c', 'asker', null)).toContain('1 total')
  })

  it('recall seen-set: a reply-prefixed userSearch row and its unprefixed userRecent twin show once', () => {
    db.logChat('c', 'oldtimer', 'a recent line about stuff')
    db.flushWrites()
    const mk = (message: string) => ({ username: 'oldtimer', display_name: 'oldtimer', message, message_id: message, timestamp: new Date(Date.now() - 90 * 86_400_000).toISOString(), reply_to_id: null })
    const out = buildChatRecall('what did @oldtimer say about boomerang', 'c', 'asker', {
      userSearch: [mk('@parent my boomerang take is spicy')],
      userRecent: [mk('my boomerang take is spicy'), mk('another unrelated old line')],
    })
    expect(out.match(/boomerang take is spicy/g)?.length).toBe(1)
    expect(out).toContain('another unrelated old line')
  })

  it('remote pasta beats the local "most repeated" fallback but not a real local match', () => {
    for (let i = 0; i < 4; i++) db.logChat('c', `u${i}`, 'something entirely different that chat repeats '.repeat(5))
    db.flushWrites()
    const remote = { pasta: { message: 'whammy cane lion from long ago', reps: 316, coverage: 2 } }
    const q = 'remind me of the whammy cane copypasta'
    expect(buildChatRecall(q, 'c', 'asker', remote)).toContain('whammy cane lion from long ago')
    expect(buildChatRecall(q, 'c', 'asker', null)).not.toContain('whammy cane lion from long ago')
  })
})

describe('regulars and lore', () => {
  it('isKnownChatter: remote profile with enough messages is an extra positive', () => {
    const mk = (messages: number) => ({ profiles: new Map([['veteran', { exists: true, username: 'veteran', first_seen: 'x', last_seen: 'y', messages, active_days: 10 }]]) })
    expect(isKnownChatter('veteran', 'c')).toBe(false)
    expect(isKnownChatter('veteran', 'c', null)).toBe(false)
    expect(isKnownChatter('veteran', 'c', mk(5000))).toBe(true)
    expect(isKnownChatter('veteran', 'c', mk(20))).toBe(false)
  })

  it('planLorePrefetch: nothing without a key or a multi-word topic', () => {
    expect(planLorePrefetch('the tidolar crime family', 'c')).toBeNull()
    withKey()
    expect(planLorePrefetch('matrix', 'c')).toBeNull()
    expect(planLorePrefetch('the tidolar crime family', 'c')?.profiles).toContain('tidolar')
  })

  it('lore footprint widens with the remote term-footprint', () => {
    const PASTA = 'trumpBirdge MANY PEOPLE ARE SAYING THAT mellen IS WORKING WITH THE TRICKY-TIDOLAR CRIME FAMILY! SAD!! THEY SHOULD BOTH BE LOCKED UP IF YOU ASK ME'
    db.logChat('c', 'tidolar', 'anyone else running boomerang')
    for (const u of ['alice', 'bob', 'carol']) db.logChat('c', u, PASTA)
    db.flushWrites()
    const local = buildLoreDossier('the tidolar crime family', 'c')
    expect(local).not.toBeNull()
    const remote = { footprint: { term: 'tidolar', count: 777, distinct_users: 55, first_seen: '2026-03-01T00:00:00.000Z' } }
    const wide = buildLoreDossier('the tidolar crime family', 'c', remote)
    expect(wide?.text).toContain('777 messages from 55 different chatters')
    expect(wide?.text).toContain('first seen 2026-03-01')
    expect(buildLoreDossier('the tidolar crime family', 'c', null)?.text).toBe(local!.text)
  })
})

describe('older history keeps lore and person dossiers grounded', () => {
  const PASTA = 'trumpBirdge MANY PEOPLE ARE SAYING THAT mellen IS WORKING WITH THE TRICKY-TIDOLAR CRIME FAMILY! SAD!! THEY SHOULD BOTH BE LOCKED UP IF YOU ASK ME'
  const OLD = 'the tidolar crime family was founded in march by a very sneaky chatter'

  it('lore: remote pastas supply bits local no longer holds', () => {
    db.logChat('c', 'tidolar', 'anyone else running boomerang')
    db.flushWrites() // local has the anchor but no bits at all
    expect(buildLoreDossier('the tidolar crime family', 'c')).toBeNull()
    const remote = { pastas: [{ text: OLD, repeats: 30, users: 9, days: 5, first_at: 'x', last_at: 'y' }] }
    const d = buildLoreDossier('the tidolar crime family', 'c', remote)
    expect(d?.text).toContain('x30')
    expect(d?.text).toContain('founded in march')
  })

  it('lore: a wording local already counted is not double counted', () => {
    db.logChat('c', 'tidolar', 'hi')
    for (const u of ['a', 'b', 'c2']) db.logChat('c', u, PASTA)
    db.flushWrites()
    const remote = { pastas: [{ text: PASTA, repeats: 999, users: 9, days: 5, first_at: 'x', last_at: 'y' }] }
    const d = buildLoreDossier('the tidolar crime family', 'c', remote)
    expect(d?.text).toContain('x3 ')
    expect(d?.text).not.toContain('999')
  })

  it('planLorePrefetch asks for the pasta rollup', () => {
    withKey()
    expect(planLorePrefetch('the tidolar crime family', 'c')?.lorePastas).toBe('tidolar crime family')
  })

  it('prefetch carries pastas through', async () => {
    withKey()
    impl = async () => ok([{ text: OLD, repeats: 30, users: 9, days: 5, first_at: 'x', last_at: 'y' }])
    const r = await ctx.prefetchHistory('c', { lorePastas: 'tidolar crime family' })
    expect(r?.pastas?.[0].repeats).toBe(30)
    expect(calls[0]).toContain('/pastas?')
  })

  it('person: always a whole-history sample; thin local also asks for 80 older lines before the local floor', () => {
    db.logChat('c', 'lapsed', 'x one two three')
    db.flushWrites()
    const thin = personNeed('lapsed', 'c')
    expect(thin.userRecent).toBe(true)
    expect(thin.userRecentLimit).toBe(80)
    expect(thin.before).toMatch(/Z$/)
    for (let i = 0; i < 25; i++) db.logChat('c', 'busy', `line ${i}`)
    db.flushWrites()
    expect(personNeed('busy', 'c')).toEqual({ profiles: ['busy'], user: 'busy', userSpread: 20 })
  })

  it('a whole-history sample reads from points spread between first and last day', async () => {
    withKey()
    const asked: number[] = []
    impl = async (url) => {
      if (url.includes('/profile')) return ok({ exists: true, username: 'busy', first_seen: '2026-04-24', last_seen: '2026-12-22', messages: 9000, active_days: 200 })
      const from = new URL(url).searchParams.get('from')!
      asked.push(Date.parse(from))
      return ok([row('busy', `said this around ${from.slice(0, 7)}`, from)])
    }
    const r = await ctx.prefetchHistory('c', { user: 'busy', userSpread: 20 }, 3000)
    // one random point in each fifth of the history. which month it lands in is luck, so count fifths
    const first = Date.parse('2026-04-24T00:00:00.000Z')
    const span = Date.parse('2026-12-22T23:59:59.999Z') - first
    expect(asked).toHaveLength(5)
    asked.sort((x, y) => x - y).forEach((t, i) => {
      // 1ms of slack: the timestamps are rounded to whole milliseconds
      expect(t).toBeGreaterThanOrEqual(first + (i / 5) * span - 1)
      expect(t).toBeLessThanOrEqual(first + ((i + 1) / 5) * span + 1)
    })
    expect(r?.userSpread?.length).toBeGreaterThanOrEqual(3)
    for (let i = 0; i < 25; i++) db.logChat('c', 'busy', `fresh line ${i}`)
    db.flushWrites()
    const d = buildPersonDossier('busy', 'c', r)
    expect(d).toContain('older messages, from across their whole history')
    expect(d).toMatch(/- \[2026-0[4-6]\] said this around/)
  })

  it('person: remote lines top up a thin sample so a lapsed regular still grounds', () => {
    db.logChat('c', 'lapsed', 'only local line')
    db.flushWrites()
    expect(buildPersonDossier('lapsed', 'c')).toBeNull()
    const userRecent = Array.from({ length: 10 }, (_, i) => ({ username: 'lapsed', display_name: 'lapsed', message: `older line number ${i} about boomerang`, message_id: `m${i}`, timestamp: '2026-03-01T00:00:00.000Z', reply_to_id: null }))
    const d = buildPersonDossier('lapsed', 'c', { userRecent })
    expect(d).toContain('older line number 3')
    expect(d).toContain('only local line')
  })

  it('person: a one-off lookup is not their item — only a 3+ lookup habit reaches the dossier', () => {
    for (let i = 0; i < 12; i++) db.logChat('c', 'looker', `chat line ${i} here`)
    db.logCommand({ user: 'looker' }, 'item', 'boomer', 'Boomerang')
    db.logCommand({ user: 'looker' }, 'item', 'boomer', 'Boomerang')
    db.flushWrites()
    expect(buildPersonDossier('looker', 'c')).not.toContain('Boomerang')
    db.logCommand({ user: 'looker' }, 'item', 'boomerang', 'Boomerang')
    db.flushWrites()
    expect(buildPersonDossier('looker', 'c')).toContain('most-looked-up item: Boomerang')
  })

  const prof = (messages = 500) => new Map([['lapsed', { exists: true, username: 'lapsed', first_seen: '2026-03-01T00:00:00.000Z', last_seen: 'y', messages, active_days: 9 }]])
  const seed = (n: number) => { for (let i = 0; i < n; i++) db.logChat('c', 'lapsed', `line ${i} about boomerang builds`); db.flushWrites() }

  it('peak hour: local channel-scoped wins with >=20 local msgs', () => {
    seed(25)
    db.getDb().run(`UPDATE chat_messages SET created_at = date('now', '-1 day') || ' 07:15:00'`)
    const d = buildPersonDossier('lapsed', 'c', { profiles: prof() })
    expect(d).toContain('most active around 07:00 UTC')
    expect(d).not.toContain('21:00')
  })

  it('peak hour: thin local says nothing (no remote peak exists)', () => {
    seed(5)
    const d = buildPersonDossier('lapsed', 'c', { profiles: prof(), userRecent: Array.from({ length: 20 }, (_, i) => ({ username: 'lapsed', display_name: 'lapsed', message: `older ${i} thing`, message_id: `o${i}`, timestamp: '2026-03-01T00:00:00.000Z', reply_to_id: null })) })
    expect(d).not.toContain('most active')
  })

  it('reply prefix and dup-bypass invisibles do not defeat dedupe (merge, lore, sample)', () => {
    expect(ctx.normText('@Bob, nice  one\u{E0000}')).toBe('nice one')
    expect(ctx.normText('nice one \u034F')).toBe(ctx.normText('@bob nice one'))
    expect(ctx.normText('@a @b hi')).toBe('@b hi') // only ONE leading login
    const local = [{ username: 'amy', message: 'nice one', created_at: '2026-10-10 10:00:00' }]
    const out = ctx.mergeHistory(local, [row('amy', '@bob nice one', '2026-01-01T00:00:00.000Z')])
    expect(out).toBe(local)
    // lore: remote copy of a pasta posted as a reply is the same wording local already counted
    for (const u of ['a', 'b', 'c2']) db.logChat('c', u, PASTA)
    db.logChat('c', 'tidolar', 'hi')
    db.flushWrites()
    const d = buildLoreDossier('the tidolar crime family', 'c', { pastas: [{ text: '@someone ' + PASTA + ' \u{E0000}', repeats: 999, users: 1, days: 1, first_at: 'x', last_at: 'y' }] })
    expect(d?.text).not.toContain('999')
    // person sample: same line in remote with the prefix is not appended twice
    db.logChat('c', 'lapsed', 'only local line here')
    db.flushWrites()
    const pd = buildPersonDossier('lapsed', 'c', { userRecent: [{ username: 'lapsed', display_name: 'lapsed', message: '@x only local line here', message_id: 'm', timestamp: '2026-03-01T00:00:00.000Z', reply_to_id: null }, ...Array.from({ length: 8 }, (_, i) => ({ username: 'lapsed', display_name: 'lapsed', message: `older ${i} unique`, message_id: `o${i}`, timestamp: '2026-03-01T00:00:00.000Z', reply_to_id: null }))] })
    expect(pd?.match(/only local line here/g)?.length).toBe(1)
  })
})

const { chatterRankWindow } = await import('./ai-build-recall')
const { parseChatDay } = await import('./ai-query')
const { STANDINGS_RE } = await import('./ai-build')

const pushChat = (u: string, m: string, ago: string) => {
  db.logChat('c', u, m); db.flushWrites()
  db.getDb().run(`UPDATE chat_messages SET created_at = datetime('now', '${ago}') WHERE message = ?`, [m])
}

describe('every kind of history ask reaches heatsync', () => {

  it('top chatters: their own window, not the trivia standings', () => {
    expect(chatterRankWindow('who chats the most here')).toBe('all')
    expect(chatterRankWindow('top 5 chatters this month')).toBe(30)
    expect(chatterRankWindow('biggest yapper this week')).toBe(7)
    expect(chatterRankWindow('whats the best item')).toBeNull()
    expect(STANDINGS_RE.test('top chatters')).toBe(false)
    withKey()
    expect(planRecallPrefetch('top 5 chatters all time', 'c', 'x')).toEqual({ topChatters: 'all' })
    const out = buildChatRecall('top 5 chatters all time', 'c', 'x', { topChatters: [{ username: 'dongblob', messages: 41234, active_days: 200 }] })
    expect(out).toContain('1. dongblob 41,234 msgs')
    expect(out).toContain('all time')
  })
  it('top chatters with heatsync down: the local 30 days, said as that', () => {
    pushChat('bob', 'hello there one', '-1 days')
    expect(buildChatRecall('who chats the most here', 'c', 'x', null)).toContain('only the last 30 days')
  })

  it('chat-wide term count → term footprint', () => {
    withKey()
    expect(planRecallPrefetch('how many times has chat said KEKW', 'c', 'x')?.footprint).toBe('KEKW')
    const out = buildChatRecall('how many times has chat said KEKW', 'c', 'x', { footprint: { term: 'KEKW', count: 1234, distinct_users: 56, first_seen: '2026-05-01T10:00:00.000Z' } })
    expect(out).toContain('said 1,234 times by 56 chatters, first on 2026-05-01')
    expect(buildChatRecall('how many times has chat said KEKW', 'c', 'x', null)).toContain('never guess one')
  })

  it('a specific day', () => {
    const now = new Date('2026-12-22T12:00:00Z')
    expect(parseChatDay('what was chat saying on may 10', now)).toBe('2026-05-10')
    expect(parseChatDay('what happened in chat last christmas', now)).toBe('2025-12-25')
    expect(parseChatDay('what did chat talk about on dec 30', now)).toBe('2025-12-30')
    expect(parseChatDay('chat logs 2026-06-01', now)).toBe('2026-06-01')
    expect(parseChatDay('may 10', now)).toBeNull()
    expect(parseChatDay('chat on 2026-02-30', now)).toBeNull()
    expect(parseChatDay('chat on 2027-01-01', now)).toBeNull()
  })
  it('a day older than local goes to heatsync; a local day does not', () => {
    withKey()
    pushChat('bob', 'hello there two', '-10 days')
    expect(planRecallPrefetch('what was chat saying on 2026-05-10', 'c', 'x')).toEqual({ day: '2026-05-10' })
    const recent = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)
    expect(planRecallPrefetch(`what was chat saying on ${recent}`, 'c', 'x')).toBeNull()
  })
  it('a day renders real lines spread across it, or says it was quiet', () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(`u${i}`, `line number ${i} of the day`, `2026-05-10T${String(Math.floor(i / 2)).padStart(2, '0')}:00:00.000Z`))
    const out = buildChatRecall('what was chat saying on 2026-05-10', 'c', 'x', { day: rows })
    expect(out).toContain('Chat on 2026-05-10')
    expect(out).toContain('line number 0 of the day')
    expect(out).toContain('[18:00]') // the evening, not just the morning
    expect(buildChatRecall('what was chat saying on 2026-05-10', 'c', 'x', { day: [] })).toContain('nothing logged')
  })

  it('a chatter\'s total over a window older than local adds heatsync\'s days', () => {
    withKey()
    pushChat('bob', 'hello there three', '-10 days')
    pushChat('bob', 'hello there four', '-1 days')
    const need = planRecallPrefetch('how many messages has @bob sent this year', 'c', 'x')
    expect(need?.userCount?.to).toBe(new Date(Date.now() - 11 * 86_400_000).toISOString().slice(0, 10))
    expect(need?.userCount?.from.startsWith(String(new Date().getUTCFullYear()))).toBe(true)
    const out = buildChatRecall('how many messages has @bob sent this year', 'c', 'x', { userCount: 500 })
    expect(out).toContain('502 total messages')
  })
})

describe('a first sighting on the archive\'s first day is not "first ever"', () => {
  it('says the logs start there', () => {
    const out = buildChatRecall('how many times has chat said Kreygasm', 'c', 'x', { footprint: { term: 'Kreygasm', count: 322, distinct_users: 149, first_seen: '2026-04-24T01:00:00.000Z' }, firstDay: '2026-04-24' })
    expect(out).toContain('the day the logs start')
  })
})

describe('tenure and windowless counts read the whole history', () => {
  const p = (messages: number) => new Map([['bob', { exists: true, username: 'bob', first_seen: '2026-04-26', last_seen: '2026-12-22', messages, active_days: 225 }]])
  it('a tenure ask about the asker or an @name fetches their profile, even with no recall words', () => {
    withKey()
    expect(planRecallPrefetch('how long have i been chatting here', 'c', 'bob')).toEqual({ profiles: ['bob'] })
    expect(planRecallPrefetch('am i a regular', 'c', 'bob')).toEqual({ profiles: ['bob'] })
    expect(planRecallPrefetch('is @alice new here', 'c', 'bob')).toEqual({ profiles: ['alice'] })
    expect(planRecallPrefetch('how long has the patch been out', 'c', 'bob')?.profiles).toBeUndefined()
  })
  it('renders the real span and count, local as the floor', () => {
    pushChat('bob', 'a line from today', '-0 days')
    const out = buildChatRecall('how long have i been chatting here', 'c', 'bob', { profiles: p(15515) })
    expect(out).toContain('first message 2026-04-26')
    expect(out).toContain('15,515 messages over 225 active days')
    expect(buildChatRecall('how long have i been chatting here', 'c', 'bob', null)).toContain('never call that their first message ever')
    expect(buildChatRecall('is @ghost a regular', 'c', 'bob', { profiles: new Map([['ghost', { exists: false, username: 'ghost', first_seen: null, last_seen: null, messages: 0, active_days: 0 }]]) })).toContain('no chat logged')
  })
  it('"how many messages have i sent" is an all-time count, not a text search', () => {
    withKey()
    const need = planRecallPrefetch('how many messages have i sent', 'c', 'bob')
    expect(need?.profiles).toEqual(['bob'])
    expect(need?.userSearch).toBeUndefined()
    expect(buildChatRecall('how many messages have i sent', 'c', 'bob', { profiles: p(15515) })).toContain('15515 total messages')
    expect(planRecallPrefetch('how often did i say kekw', 'c', 'bob')?.words?.term).toBe('kekw')
  })
})

const { memoChatLines } = await import('./ai-background')
describe('memo chat lines', () => {
  it('mixes whole-history lines with recent ones, local only without a key', async () => {
    pushChat('bob', 'i always go weapons on vanessa', '-1 days')
    expect(await memoChatLines('bob', 'c')).toEqual(['i always go weapons on vanessa'])
    withKey()
    impl = async (url) => url.includes('/profile')
      ? profile(900, '2026-05-01T00:00:00.000Z')
      : ok([row('bob', 'back in may i mained pygmalien every run', '2026-05-03T10:00:00.000Z')])
    const lines = await memoChatLines('bob', 'c')
    expect(lines).toContain('back in may i mained pygmalien every run')
    expect(lines).toContain('i always go weapons on vanessa')
  })
})
