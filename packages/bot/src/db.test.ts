import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import { unlinkSync } from 'fs'
import { resolve } from 'path'
import { tmpdir } from 'os'

// dynamic import to avoid mock.module conflicts from other test files
const db = await import('./db')
const { buildChatRecall, buildRecallContext } = await import('./ai-build-recall')
const { formatContextSummary } = await import('./ai-build-chat')
const { isPastaRecall, findChatPasta, isConfidentPasta } = await import('./pasta')

let dbPath: string

function cleanPath(p: string) {
  try { unlinkSync(p) } catch {}
  try { unlinkSync(p + '-wal') } catch {}
  try { unlinkSync(p + '-shm') } catch {}
}

describe('db', () => {
  beforeEach(() => {
    dbPath = resolve(tmpdir(), `.bazaarinfo-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
    db.initDb(dbPath)
  })

  afterEach(() => {
    try { db.closeDb() } catch {}
    cleanPath(dbPath)
  })

  it('forgotten users: case-insensitive, reversible', () => {
    expect(db.isForgotten('Bob')).toBe(false)
    db.forgetUser('Bob'); db.forgetUser('bob')
    expect(db.isForgotten('BOB')).toBe(true)
    db.unforgetUser('bob')
    expect(db.isForgotten('bob')).toBe(false)
  })

  it('initializes without error', () => {
    expect(db.getDb()).toBeTruthy()
  })

  it('creates and retrieves users', () => {
    const id1 = db.getOrCreateUser('TestUser')
    const id2 = db.getOrCreateUser('testuser')
    expect(id1).toBe(id2)
  })

  it('logs commands and increments user total', () => {
    db.logCommand({ user: 'alice', channel: 'bob' }, 'item', 'boomerang', 'Boomerang', 'Gold')
    db.logCommand({ user: 'alice', channel: 'bob' }, 'miss', 'xyzfake')
    db.flushWrites()

    const stats = db.getUserStats('alice')
    expect(stats).toBeTruthy()
    expect(stats!.total_commands).toBe(2)
  })

  it('returns null for unknown user stats', () => {
    const stats = db.getUserStats('nobody')
    expect(stats).toBeNull()
  })

  it('gets user stats with favorite item', () => {
    db.logCommand({ user: 'alice' }, 'item', 'boom', 'Boomerang')
    db.logCommand({ user: 'alice' }, 'item', 'boom', 'Boomerang')
    db.logCommand({ user: 'alice' }, 'item', 'shield', 'Shield')
    db.flushWrites()
    // twice is not a favourite yet
    expect(db.getUserStats('alice')!.favorite_item).toBeNull()

    db.logCommand({ user: 'alice' }, 'item', 'boom', 'Boomerang')
    db.flushWrites()
    const stats = db.getUserStats('alice')
    expect(stats!.favorite_item).toBe('Boomerang')
  })

  it("ai/miss markers never poison favorite_item or top items ('fallback' is not an item)", () => {
    db.logCommand({ user: 'alice' }, 'ai', 'what is love', 'fallback')
    db.logCommand({ user: 'alice' }, 'ai', 'who won', 'fallback')
    db.logCommand({ user: 'alice' }, 'ai', 'hello', 'fallback')
    db.logCommand({ user: 'alice' }, 'miss', 'xyzfake', 'xyzfake')
    for (let i = 0; i < 3; i++) db.logCommand({ user: 'alice' }, 'item', 'boom', 'Boomerang')
    db.flushWrites()

    expect(db.getUserStats('alice')!.favorite_item).toBe('Boomerang')
    expect(db.getUserTopItems('alice')).toEqual(['Boomerang'])
  })

  it("'is it alive' probes (!b test, !b hello) never count as someone's item", () => {
    for (let i = 0; i < 4; i++) db.logCommand({ user: 'dave' }, 'item', 'test', 'Test Subject Alpha')
    db.logCommand({ user: 'dave' }, 'item', ' Hello ', 'Hemlock')
    db.logCommand({ user: 'dave' }, 'item', 'b', 'Bubble Gum')
    for (let i = 0; i < 3; i++) db.logCommand({ user: 'dave' }, 'item', 'test subject', 'Test Subject Alpha')
    db.flushWrites()
    expect(db.getUserTopItems('dave')).toEqual(['Test Subject Alpha'])
    expect(db.getUserTopItems('dave', 5, 4)).toEqual([])
    expect(db.getUserStats('dave')!.favorite_item).toBe('Test Subject Alpha')
  })

  it('top items can require a minimum lookup count', () => {
    for (let i = 0; i < 3; i++) db.logCommand({ user: 'carol' }, 'item', 'boom', 'Boomerang')
    db.logCommand({ user: 'carol' }, 'item', 'test subject', 'Test Subject Alpha')
    db.flushWrites()
    expect(db.getUserTopItems('carol', 4, 1)).toEqual(['Boomerang', 'Test Subject Alpha'])
    expect(db.getUserTopItems('carol', 4)).toEqual(['Boomerang'])
  })

  it('channel leaderboard works', () => {
    db.logCommand({ user: 'alice', channel: 'test' }, 'item', 'a', 'A')
    db.logCommand({ user: 'alice', channel: 'test' }, 'item', 'b', 'B')
    db.logCommand({ user: 'bob', channel: 'test' }, 'item', 'c', 'C')
    db.flushWrites()

    const leaders = db.getChannelLeaderboard('test', 5)
    expect(leaders.length).toBe(2)
    expect(leaders[0].username).toBe('alice')
    expect(leaders[0].total_commands).toBe(2)
  })

  it('trivia lifecycle works', () => {
    const gameId = db.createTriviaGame('test', 1, 'Which item?', 'Boomerang')
    expect(gameId).toBeGreaterThan(0)

    const userId = db.getOrCreateUser('winner')
    db.recordTriviaAttempt(userId)
    db.recordTriviaAnswer(gameId, userId, 'Boomerang', true, 5000)
    db.recordTriviaWin(gameId, userId, 5000, 3)

    const stats = db.getUserStats('winner')
    expect(stats!.trivia_wins).toBe(1)
    expect(stats!.trivia_attempts).toBe(1)
    expect(stats!.trivia_fastest_ms).toBe(5000)
  })

  it('trivia streak tracking', () => {
    const userId = db.getOrCreateUser('streaker')

    for (let i = 0; i < 3; i++) {
      const gid = db.createTriviaGame('test', 1, 'q', 'a')
      db.recordTriviaWin(gid, userId, 1000, 1)
    }

    let stats = db.getUserStats('streaker')
    expect(stats!.trivia_streak).toBe(3)
    expect(stats!.trivia_best_streak).toBe(3)

    db.resetTriviaStreak(userId)
    stats = db.getUserStats('streaker')
    expect(stats!.trivia_streak).toBe(0)
    expect(stats!.trivia_best_streak).toBe(3)
  })

  it('trivia leaderboard works', () => {
    const u1 = db.getOrCreateUser('winner1')
    const u2 = db.getOrCreateUser('winner2')

    const g1 = db.createTriviaGame('test', 1, 'q1', 'a1')
    db.recordTriviaWin(g1, u1, 1000, 1)
    const g2 = db.createTriviaGame('test', 1, 'q2', 'a2')
    db.recordTriviaWin(g2, u1, 1000, 1)
    const g3 = db.createTriviaGame('test', 1, 'q3', 'a3')
    db.recordTriviaWin(g3, u2, 1000, 1)

    const leaders = db.getTriviaLeaderboard('test', 5)
    expect(leaders.length).toBe(2)
    expect(leaders[0].username).toBe('winner1')
    expect(leaders[0].trivia_wins).toBe(2)
  })

  it('trivia points: accumulate on user, sum per-channel, order the leaderboard', () => {
    const u1 = db.getOrCreateUser('ptlow')
    const u2 = db.getOrCreateUser('pthigh')
    // u1 wins twice cheaply (3pts total); u2 wins once big (10pts) — u2 leads on POINTS
    // despite fewer wins, proving points (not win-count) is the currency.
    db.recordTriviaWin(db.createTriviaGame('pc', 1, 'q', 'a'), u1, 1000, 1, 2)
    db.recordTriviaWin(db.createTriviaGame('pc', 1, 'q', 'a'), u1, 1000, 1, 1)
    db.recordTriviaWin(db.createTriviaGame('pc', 1, 'q', 'a'), u2, 1000, 1, 10)

    expect(db.getUserStats('ptlow')!.trivia_points).toBe(3)
    expect(db.getUserStats('pthigh')!.trivia_points).toBe(10)

    const board = db.getTriviaLeaderboard('pc', 5)
    expect(board[0].username).toBe('pthigh') // 10pts beats 3pts despite 1 win vs 2
    expect(board[0].points).toBe(10)
    expect(board[1].points).toBe(3)
  })

  it('migrations are idempotent — re-running initDb is a no-op', () => {
    // schema already at latest; running again must not throw or duplicate columns
    expect(() => db.initDb(dbPath)).not.toThrow()
    const u = db.getOrCreateUser('migsafe')
    db.recordTriviaWin(db.createTriviaGame('mc', 1, 'q', 'a'), u, 1000, 1, 5)
    expect(db.getUserStats('migsafe')!.trivia_points).toBe(5)
  })

  it('user_ai_budget prunes only rows older than the window', () => {
    db.bumpUserAiUnits('today', 5)
    db.pruneOldUserAiBudget(7)
    expect(db.getUserAiUnits('today')).toBe(5)
  })

  it('migrations are idempotent — ask_misses survives a second initDb run', () => {
    db.logAskMiss({ user: 'alice', channel: 'test' }, 'best shield', 'deadline')
    db.flushWrites()

    expect(() => db.initDb(dbPath)).not.toThrow()

    const rows = db.getDb().query('SELECT reason FROM ask_misses').all() as { reason: string }[]
    expect(rows.length).toBe(1)
    expect(rows[0].reason).toBe('deadline')
  })

  // --- ask_misses (gap 2: a failed ask used to write nothing at all) ---

  it('logAskMiss records a reason and attributes it to the user/channel', () => {
    db.logAskMiss({ user: 'alice', channel: 'test' }, 'best shield build', 'sanitizer_blocked')
    db.flushWrites()

    const rows = db.getDb().query(
      'SELECT u.username, m.channel, m.query, m.reason FROM ask_misses m JOIN users u ON u.id = m.user_id',
    ).all() as { username: string; channel: string; query: string; reason: string }[]
    expect(rows.length).toBe(1)
    expect(rows[0].username).toBe('alice')
    expect(rows[0].channel).toBe('test')
    expect(rows[0].query).toBe('best shield build')
    expect(rows[0].reason).toBe('sanitizer_blocked')
  })

  it('logAskMiss tolerates a missing user (anonymous/system context)', () => {
    expect(() => db.logAskMiss({ channel: 'test' }, 'ambient thing', 'queue_full')).not.toThrow()
    db.flushWrites()

    const rows = db.getDb().query('SELECT user_id, reason FROM ask_misses').all() as { user_id: number | null; reason: string }[]
    expect(rows.length).toBe(1)
    expect(rows[0].user_id).toBeNull()
    expect(rows[0].reason).toBe('queue_full')
  })

  it('ask_misses is independent of ask_queries — a miss never lands in the answered table', () => {
    db.logAskMiss({ user: 'bob', channel: 'test' }, 'unanswerable', 'timeout')
    db.flushWrites()

    expect(db.getRecentAsks('bob', 5)).toEqual([])
    const misses = db.getDb().query('SELECT reason FROM ask_misses').all() as { reason: string }[]
    expect(misses.length).toBe(1)
  })

  it('logAsk populates context_summary with the compact section record', () => {
    db.logAsk({ user: 'alice', channel: 'test' }, 'best shield', 'shield spam op', 100, 500, 'gameBlock:412,recentChat:903')
    db.flushWrites()

    const row = db.getDb().query('SELECT context_summary FROM ask_queries WHERE query = ?').get('best shield') as { context_summary: string }
    expect(row.context_summary).toBe('gameBlock:412,recentChat:903')
  })

  it('logAsk leaves context_summary NULL when omitted (back-compat call sites)', () => {
    db.logAsk({ user: 'alice', channel: 'test' }, 'pyg good?', 'solid mid', 120, 600)
    db.flushWrites()

    const row = db.getDb().query('SELECT context_summary FROM ask_queries WHERE query = ?').get('pyg good?') as { context_summary: string | null }
    expect(row.context_summary).toBeNull()
  })

  // --- formatContextSummary (pure formatter — names+sizes only, never content) ---

  it('formatContextSummary renders name:len pairs in the given order', () => {
    const out = formatContextSummary([
      { name: 'gameBlock', len: 412 },
      { name: 'schedule', len: 180 },
      { name: 'recentChat', len: 903 },
      { name: 'hs', len: 274 },
    ])
    expect(out).toBe('gameBlock:412,schedule:180,recentChat:903,hs:274')
  })

  it('formatContextSummary returns an empty string for no sections', () => {
    expect(formatContextSummary([])).toBe('')
  })

  it('formatContextSummary never emits section content — only the shape name:number survives', () => {
    // the input type itself only carries a name and a length, but prove the OUTPUT is
    // structurally incapable of carrying prose even if a section name were adversarial —
    // it never round-trips anything but the name string and a digit count.
    const secret = 'DO NOT LOG THIS viewer chat / memo text 12345'
    const out = formatContextSummary([{ name: 'recentChat', len: secret.length }])
    expect(out).not.toContain(secret)
    expect(out).toBe(`recentChat:${secret.length}`)
    // format is strictly name:digits(,name:digits)* — no free text ever appears
    expect(out).toMatch(/^([a-zA-Z0-9_]+:\d+)(,[a-zA-Z0-9_]+:\d+)*$/)
  })

  // --- stream sessions (next-stream predictor) ---

  it('records and retrieves stream sessions, idempotent per (channel, started_at)', () => {
    db.recordStreamSession('nl_kripp', 1_000_000, 1_000_000)
    db.recordStreamSession('nl_kripp', 1_000_000, 2_000_000) // same start → bumps last_seen only
    db.recordStreamSession('nl_kripp', 5_000_000, 5_000_000)
    db.recordStreamSession('other', 3_000_000, 3_000_000) // different channel, isolated

    const rows = db.getStreamSessions('nl_kripp')
    expect(rows.length).toBe(2)
    expect(rows[0]).toEqual({ startedAt: 1_000_000, lastSeenAt: 2_000_000 })
    expect(rows[1].startedAt).toBe(5_000_000)
  })

  it('getStreamSessions honors the since cutoff and lowercases channel', () => {
    db.recordStreamSession('NL_Kripp', 1_000, 1_000)
    db.recordStreamSession('nl_kripp', 9_000, 9_000)
    const recent = db.getStreamSessions('nl_kripp', 5_000)
    expect(recent.map((r) => r.startedAt)).toEqual([9_000])
  })

  // --- chat summaries ---

  it('logs and retrieves summaries', () => {
    db.logSummary('test', 1, 'chat about boomerangs', 200)
    db.logSummary('test', 1, 'moved to shields discussion', 200)
    db.flushWrites()

    const rows = db.getLatestSummaries('test', 5)
    expect(rows.length).toBe(2)
    expect(rows[0].summary).toBe('moved to shields discussion')
    expect(rows[1].summary).toBe('chat about boomerangs')
  })

  it('getSessionSummaries filters by session', () => {
    db.logSummary('test', 1, 'session 1 stuff', 200)
    db.logSummary('test', 2, 'session 2 stuff', 200)
    db.flushWrites()

    const s1 = db.getSessionSummaries('test', 1)
    expect(s1.length).toBe(1)
    expect(s1[0].summary).toBe('session 1 stuff')

    const s2 = db.getSessionSummaries('test', 2)
    expect(s2.length).toBe(1)
    expect(s2[0].summary).toBe('session 2 stuff')
  })

  it('getMaxSessionId returns highest session', () => {
    expect(db.getMaxSessionId('test')).toBe(0)

    db.logSummary('test', 3, 'summary', 200)
    db.logSummary('test', 5, 'summary', 200)
    db.flushWrites()

    expect(db.getMaxSessionId('test')).toBe(5)
  })

  // --- FTS ---

  it('FTS search finds chat messages', () => {
    db.logChat('test', 'alice', 'boomerang is overpowered')
    db.logChat('test', 'bob', 'shield build is better')
    db.logChat('test', 'alice', 'boomerang scales with crit')
    db.flushWrites()

    const hits = db.searchChatFTS('test', 'boomerang')
    expect(hits.length).toBe(2)
    expect(hits[0].username).toBe('alice')
  })

  it('FTS search filters by username', () => {
    db.logChat('test', 'alice', 'boomerang rush')
    db.logChat('test', 'bob', 'boomerang is fine')
    db.flushWrites()

    const hits = db.searchChatFTS('test', 'boomerang', 10, 'alice')
    expect(hits.length).toBe(1)
    expect(hits[0].username).toBe('alice')
  })

  it('FTS search filters by channel', () => {
    db.logChat('chan1', 'alice', 'boomerang')
    db.logChat('chan2', 'bob', 'boomerang')
    db.flushWrites()

    const hits = db.searchChatFTS('chan1', 'boomerang')
    expect(hits.length).toBe(1)
    expect(hits[0].username).toBe('alice')
  })

  // --- recent-chatter check (gates bare-handle trivia topics) ---

  it('userChattedSince is scoped to the name, the channel and the window', () => {
    db.logChat('rc-chan', 'HamsTornado', 'hello')
    db.logChat('other-chan', 'elsewhere', 'hello')
    db.flushWrites()

    expect(db.userChattedSince('hamstornado', 'rc-chan', '-6 hours')).toBe(true)
    expect(db.userChattedSince('HAMSTORNADO', 'rc-chan', '-6 hours')).toBe(true) // case-insensitive
    expect(db.userChattedSince('hamstornado', 'other-chan', '-6 hours')).toBe(false) // per-channel
    expect(db.userChattedSince('nobody', 'rc-chan', '-6 hours')).toBe(false)
    expect(db.userChattedSince('hamstornado', 'rc-chan', '+1 hour')).toBe(false) // window respected
  })

  // --- pasta recall (recite existing chat pasta verbatim) ---

  const PASTA = 'day 1,847 of watching kripp play the exact same pygmalien max hp build. globe. whammy. belt. lion cane. i have memorized the item pickups in my sleep. my therapist recognizes the icons now.'

  it('classifies recall verbs as pasta recall, not creative generation', () => {
    expect(isPastaRecall('can you remind me of the whammy cane copypasta')).toBe(true)
    expect(isPastaRecall('wtf just give us the pasta')).toBe(true)
    expect(isPastaRecall('recite the frog copypasta')).toBe(true)
    expect(isPastaRecall('repost that rant again')).toBe(true)
    // create verbs / indefinite article = fresh generation, not recall
    expect(isPastaRecall('write a pasta about kripp')).toBe(false)
    expect(isPastaRecall('make me a copypasta')).toBe(false)
    expect(isPastaRecall('do a bit about the meta')).toBe(false)
    // no pasta noun at all
    expect(isPastaRecall('whats the meta right now')).toBe(false)
  })

  it('recites a logged pasta verbatim on recall', () => {
    for (let i = 0; i < 4; i++) db.logChat('kripp', `chatter${i}`, PASTA)
    db.flushWrites()

    const out = buildChatRecall('remind me of the whammy cane copypasta', 'kripp', 'askuser')
    expect(out).toContain('VERBATIM')
    expect(out).toContain('day 1,847')
    expect(out).toContain('lion cane')
  })

  it('finds the pasta by distinctive keyword, not most-recent noise', () => {
    db.logChat('kripp', 'noise', 'lion cane is a diamond weapon that scales with max health nicely')
    for (let i = 0; i < 3; i++) db.logChat('kripp', `c${i}`, PASTA)
    db.flushWrites()

    const out = buildChatRecall('recite the whammy copypasta', 'kripp')
    expect(out).toContain('day 1,847') // full pasta wins on keyword coverage + length
  })

  it('admits when a requested pasta is not logged — no fabricated retirement', () => {
    const out = buildChatRecall('remind me of the nonexistent zzzqqq copypasta', 'emptychan')
    expect(out).toContain('NOT in chat logs')
    expect(out).toContain('don\'t have that one logged')
  })

  // --- retention + FTS sync ---

  it('pruneOldChats removes old messages and FTS stays in sync', async () => {
    db.logChat('test', 'alice', 'old message about boomerang')
    db.logChat('test', 'bob', 'new message about shield')
    db.flushWrites()

    // backdate the first message to 200 days ago
    db.getDb().run(`UPDATE chat_messages SET created_at = datetime('now', '-200 days') WHERE username = 'alice'`)

    // both should be searchable before prune
    expect(db.searchChatFTS('test', 'boomerang').length).toBe(1)
    expect(db.searchChatFTS('test', 'shield').length).toBe(1)

    // prune at 180 days — alice's message should be deleted
    await db.pruneOldChats(180)

    // old message gone from FTS, new message survives
    expect(db.searchChatFTS('test', 'boomerang').length).toBe(0)
    expect(db.searchChatFTS('test', 'shield').length).toBe(1)

    // FTS row count matches chat_messages
    const chatCount = db.getDb().query('SELECT COUNT(*) as n FROM chat_messages').get() as { n: number }
    const ftsCount = db.getDb().query('SELECT COUNT(*) as n FROM chat_fts').get() as { n: number }
    expect(ftsCount.n).toBe(chatCount.n)
  })

  it('messages at exactly 180 days survive prune', async () => {
    db.logChat('test', 'alice', 'boundary message')
    db.flushWrites()

    // set to exactly 179 days ago — should survive
    db.getDb().run(`UPDATE chat_messages SET created_at = datetime('now', '-179 days')`)
    await db.pruneOldChats(180)

    expect(db.searchChatFTS('test', 'boundary').length).toBe(1)
  })

  it('pruneOldChats deletes in chunks, yields between them, keeps fts in sync', async () => {
    for (let i = 0; i < 25; i++) db.logChat('test', 'chunker', `ancient chunkword${i}`)
    db.logChat('test', 'bob', 'fresh chunkword')
    db.flushWrites()
    db.getDb().run(`UPDATE chat_messages SET created_at = datetime('now', '-200 days') WHERE username = 'chunker'`)
    let ticks = 0
    const t = setInterval(() => { ticks++ }, 0)
    const n = await db.pruneOldChats(180, 10)
    clearInterval(t)
    expect(n).toBeGreaterThanOrEqual(25) // plus any rows earlier tests backdated
    expect(ticks).toBeGreaterThan(0) // the loop gave the event loop a turn
    expect(db.searchChatFTS('test', 'chunkword0').length).toBe(0)
    expect(db.searchChatFTS('test', 'fresh').length).toBe(1)
    const chatCount = db.getDb().query('SELECT COUNT(*) as n FROM chat_messages').get() as { n: number }
    const ftsCount = db.getDb().query('SELECT COUNT(*) as n FROM chat_fts').get() as { n: number }
    expect(ftsCount.n).toBe(chatCount.n)
  })

  it('summaries are never pruned when not called', () => {
    db.logSummary('test', 1, 'ancient summary', 200)
    db.flushWrites()

    // backdate to 1 year ago
    db.getDb().run(`UPDATE chat_summaries SET created_at = datetime('now', '-365 days')`)

    // no pruneOldSummaries call — summary should persist
    const rows = db.getLatestSummaries('test', 10)
    expect(rows.length).toBe(1)
    expect(rows[0].summary).toBe('ancient summary')
  })

  // --- getRecentAsks ---

  it('getRecentAsks returns past interactions newest first', () => {
    db.logAsk({ user: 'alice', channel: 'test' }, 'best shield', 'shield spam op', 100, 500)
    db.logAsk({ user: 'alice', channel: 'test' }, 'pyg good?', 'solid mid', 120, 600)
    db.flushWrites()

    const asks = db.getRecentAsks('alice', 5)
    expect(asks.length).toBe(2)
    expect(asks[0].query).toBe('pyg good?')
    expect(asks[0].response).toBe('solid mid')
    expect(asks[1].query).toBe('best shield')
  })

  it('getRecentAsks returns empty for unknown user', () => {
    const asks = db.getRecentAsks('nobody', 5)
    expect(asks).toEqual([])
  })

  it('getRecentAsks respects limit', () => {
    for (let i = 0; i < 5; i++) {
      db.logAsk({ user: 'bob', channel: 'test' }, `q${i}`, `r${i}`, 100, 500)
    }
    db.flushWrites()

    const asks = db.getRecentAsks('bob', 2)
    expect(asks.length).toBe(2)
  })

  it('pruneOldSummaries removes old entries', () => {
    db.logSummary('test', 1, 'old summary', 200)
    db.flushWrites()

    // manually backdate the row
    db.getDb().run(`UPDATE chat_summaries SET created_at = datetime('now', '-60 days')`)

    db.logSummary('test', 1, 'new summary', 200)
    db.flushWrites()

    db.pruneOldSummaries(30)

    const rows = db.getLatestSummaries('test', 10)
    expect(rows.length).toBe(1)
    expect(rows[0].summary).toBe('new summary')
  })

  it('searchAskFTS finds by query terms', () => {
    db.logAsk({ user: 'alice', channel: 'test' }, 'reynad lizard conspiracy', 'that bit ran its course', 100, 500)
    db.logAsk({ user: 'bob', channel: 'test' }, 'best vanessa build', 'aquatic weapons all day', 100, 500)
    db.flushWrites()

    const results = db.searchAskFTS('test', 'lizard OR reynad', 5)
    expect(results.length).toBe(1)
    expect(results[0].query).toContain('lizard')
    expect(results[0].response).toContain('ran its course')
    expect(results[0].username).toBe('alice')
  })

  it('searchAskFTS finds by response terms', () => {
    db.logAsk({ user: 'alice', channel: 'test' }, 'what do you think', 'aquatic weapons are broken right now', 100, 500)
    db.flushWrites()

    const results = db.searchAskFTS('test', 'aquatic OR weapons', 5)
    expect(results.length).toBe(1)
    expect(results[0].response).toContain('aquatic')
  })

  // the people box: real budget units for this channel's askers, so a reset shows (2026-09-27)
  it('top askers are this channel\'s askers with their real daily units', () => {
    db.logAsk({ user: 'zed', channel: 'topchan' }, 'q', 'r', 100, 500)
    db.flushWrites()
    db.bumpUserAiUnits('zed', 3)
    expect(db.getTopAskersToday('topchan')).toEqual([{ user: 'zed', units: 3 }])
    expect(db.getTopAskersToday('quietchan')).toEqual([])
    db.clearUserAiUnitsToday('zed')
    expect(db.getTopAskersToday('topchan')).toEqual([{ user: 'zed', units: 0 }])
  })

  // an old title answer rode "title" into "whats the title track" (leak probe 2026-09-27)
  it('recall keeps old title answers for title asks only', () => {
    db.logAsk({ user: 'alice', channel: 'test' }, 'title', 'nl_kripp title right now: "Back to Stream Soon"', 100, 500)
    db.logAsk({ user: 'bob', channel: 'test' }, 'best title track on that album', 'the title track slaps', 100, 500)
    db.flushWrites()
    expect(buildRecallContext('whats the title track', 'test')).not.toContain('Back to Stream Soon')
    expect(buildRecallContext('whats his title', 'test')).toContain('Back to Stream Soon')
  })

  it('searchAskFTS scoped to channel', () => {
    db.logAsk({ user: 'alice', channel: 'ch1' }, 'reynad lizard', 'nah', 100, 500)
    db.logAsk({ user: 'bob', channel: 'ch2' }, 'reynad lizard', 'yeah', 100, 500)
    db.flushWrites()

    const results = db.searchAskFTS('ch1', 'lizard OR reynad', 5)
    expect(results.length).toBe(1)
    expect(results[0].response).toBe('nah')
  })

  it('searchAskFTS returns empty for no matches', () => {
    db.logAsk({ user: 'alice', channel: 'test' }, 'hello', 'hi', 100, 500)
    db.flushWrites()

    const results = db.searchAskFTS('test', 'nonexistent', 5)
    expect(results.length).toBe(0)
  })

  // --- countUserWordUsage LIKE wildcard escaping ---

  it('countUserWordUsage treats % as a literal character, not a wildcard', () => {
    db.logChat('test', 'alice', 'i am at 50% health')
    db.logChat('test', 'alice', 'pizza is great')
    db.logChat('test', 'alice', 'another message with no percent')
    db.flushWrites()

    // literal "%" should match only the one message containing it
    expect(db.countUserWordUsage('alice', 'test', '%', null)).toBe(1)
    // literal "50%" should also match only that one message
    expect(db.countUserWordUsage('alice', 'test', '50%', null)).toBe(1)
    // literal "50" appears only in "50% health"
    expect(db.countUserWordUsage('alice', 'test', '50', null)).toBe(1)
    // plain word count is unaffected
    expect(db.countUserWordUsage('alice', 'test', 'pizza', null)).toBe(1)
    // underscore is treated literally too
    db.logChat('test', 'alice', 'snake_case variable')
    db.flushWrites()
    expect(db.countUserWordUsage('alice', 'test', 'snake_case', null)).toBe(1)
    // bare _ must not match single-char wildcard across all messages
    expect(db.countUserWordUsage('alice', 'test', '_', null)).toBe(1)
  })

  it('countUserWordUsage sinceExpr path also escapes LIKE wildcards', () => {
    db.logChat('test', 'bob', 'has a 100% win rate')
    db.logChat('test', 'bob', 'unrelated message')
    db.flushWrites()

    // with sinceExpr, "%" still matches only the one message that literally contains %
    expect(db.countUserWordUsage('bob', 'test', '%', '-1 year')).toBe(1)
    // full phrase match
    expect(db.countUserWordUsage('bob', 'test', '100%', '-1 year')).toBe(1)
  })

  // --- trivia bank ---
  // A round verifies several candidates and ships one; the rest are banked so the next ask
  // on that topic costs nothing. The invariants that matter: a banked question is served
  // exactly once, the caller's freshness gate can veto a row without consuming it, and a
  // duplicate can never enter the shelf.

  const q = (question: string, answer: string, accept: string[] = []) => ({ question, answer, accept })

  it('banks a question and serves it back once', () => {
    db.bankTrivia('fireemblem', 'Fire Emblem', q('who composed it?', 'Yuka Tsujiyoko', ['tsujiyoko']), 3, false)
    const got = db.takeBankedTrivia('fireemblem')
    expect(got?.question).toBe('who composed it?')
    expect(got?.accept).toEqual(['tsujiyoko'])
    expect(got?.quality).toBe(3)
    // single-use: the row is consumed, so it can never be asked a second time
    expect(db.takeBankedTrivia('fireemblem')).toBeNull()
  })

  it('serves the strongest question first, and soft ones only after strong ones', () => {
    db.bankTrivia('birds', 'birds', q('soft one?', 'a'), 3, true)
    db.bankTrivia('birds', 'birds', q('weak one?', 'b'), 2, false)
    db.bankTrivia('birds', 'birds', q('best one?', 'c'), 3, false)
    expect(db.takeBankedTrivia('birds')?.question).toBe('best one?')
    expect(db.takeBankedTrivia('birds')?.question).toBe('weak one?')
    expect(db.takeBankedTrivia('birds')?.question).toBe('soft one?')
  })

  it('skips a row the caller vetoes without consuming it', () => {
    db.bankTrivia('cats', 'cats', q('stale one?', 'a'), 3, false)
    db.bankTrivia('cats', 'cats', q('fresh one?', 'b'), 3, false)
    const got = db.takeBankedTrivia('cats', (row) => row.answer === 'a')
    expect(got?.answer).toBe('b')
    // the vetoed row survives — it is only stale relative to THIS round
    expect(db.countBankedTrivia('cats')).toBe(1)
    expect(db.takeBankedTrivia('cats')?.answer).toBe('a')
  })

  it('returns null rather than a veto-only shelf', () => {
    db.bankTrivia('dogs', 'dogs', q('only one?', 'a'), 3, false)
    expect(db.takeBankedTrivia('dogs', () => true)).toBeNull()
    expect(db.countBankedTrivia('dogs')).toBe(1)
  })

  it('never banks the same question, or the same answer for a topic, twice', () => {
    db.bankTrivia('rome', 'rome', q('who built it?', 'Agrippa'), 3, false)
    db.bankTrivia('rome', 'rome', q('who built it?', 'Agrippa'), 3, false)
    expect(db.countBankedTrivia('rome')).toBe(1)
    // the same fact reworded is the repeat that matters — same answer, different wording
    db.bankTrivia('rome', 'rome', q('name the builder?', 'agrippa'), 3, false)
    expect(db.countBankedTrivia('rome')).toBe(1)
  })

  it('keeps shelves separate by topic', () => {
    db.bankTrivia('cats', 'cats', q('cat one?', 'a'), 3, false)
    expect(db.takeBankedTrivia('dogs')).toBeNull()
    expect(db.countBankedTrivia('cats')).toBe(1)
  })

  it('drops a corrupt row instead of serving an unwinnable question', () => {
    db.bankTrivia('glitch', 'glitch', q('broken?', 'a'), 3, false)
    db.bankTrivia('glitch', 'glitch', q('fine?', 'b'), 3, false)
    // simulate a row whose accept list is not valid JSON
    db.getDb().run(`UPDATE trivia_bank SET accept_json = 'not json' WHERE answer = 'a'`)
    expect(db.takeBankedTrivia('glitch')?.answer).toBe('b')
    expect(db.countBankedTrivia('glitch')).toBe(0)
  })

  it('records cache tokens separately from uncached input', () => {
    db.recordAiSpend('spendchan', 100, 20, 900, 50)
    const s = db.getDailyAiSpend('spendchan')
    expect(s.input_tokens).toBe(100)
    expect(s.cache_read_tokens).toBe(900)
    expect(s.cache_write_tokens).toBe(50)
    db.recordAiSpend('spendchan', 10, 5, 90, 0)
    expect(db.getDailyAiSpend('spendchan').cache_read_tokens).toBe(990)
  })

  it('defaults cache columns to zero for a call site that does not report them', () => {
    db.recordAiSpend('nocache', 10, 5)
    expect(db.getDailyAiSpend('nocache').cache_read_tokens).toBe(0)
  })

  it('prunes the extractor\'s null-sentinel facts, keeping real ones', () => {
    const garbage = [
      'No facts to extract.',
      'No facts about X found in the provided text.',
      'There are no facts to extract.',
      'No facts extracted.',
      'Output: (nothing to extract)',
      'Output: *(nothing to extract)*',
      '1. The user never identifies themselves as "mellen"',
      '# Facts about iloveice987',
      "To extract facts about a person, I'd need",
      'Since no facts about the user were stated',
    ]
    for (const fact of garbage) db.insertUserFact('nullfactuser', fact, fact)
    db.insertUserFact('nullfactuser', 'favorite item is tour bus', 'x')
    db.insertUserFact('nullfactuser', "doesn't play bazaar", 'x')
    db.insertUserFact('nullfactuser', 'i got 30k gems', 'x')
    db.flushWrites()
    expect(db.getUserFactCount('nullfactuser')).toBe(13)

    db.pruneNullFacts()

    const remaining = db.getUserNotes('nullfactuser', 10).map((n) => n.fact)
    expect(remaining.sort()).toEqual(['favorite item is tour bus', "doesn't play bazaar", 'i got 30k gems'].sort())
  })

  it('is idempotent — a second prune pass finds nothing left to delete', () => {
    db.insertUserFact('nullfactuser2', 'No facts to extract.', 'x')
    db.insertUserFact('nullfactuser2', 'mains vanessa', 'x')
    db.flushWrites()
    db.pruneNullFacts()
    expect(() => db.pruneNullFacts()).not.toThrow()
    expect(db.getUserNotes('nullfactuser2', 10).map((n) => n.fact)).toEqual(['mains vanessa'])
  })

  it('prunes stale facts for a gone-quiet user, keeps an old fact for a still-active one', () => {
    db.insertUserFact('staleuser', 'mains vanessa', 'x')
    db.insertUserFact('activeuser', 'plays weapons', 'x')
    db.flushWrites()
    db.getDb().run(`UPDATE user_facts SET created_at = datetime('now', '-200 days') WHERE username IN ('staleuser', 'activeuser')`)
    // activeuser asked something recently; staleuser has no ask at all
    db.logAsk({ user: 'activeuser', channel: 'testchan' }, 'q', 'r')
    db.flushWrites()

    db.pruneStaleUserFacts(180)

    expect(db.getUserFacts('staleuser', 10)).toEqual([])
    expect(db.getUserNotes('activeuser', 10).map((n) => n.fact)).toEqual(['plays weapons'])
  })

  it('prunes memos for users unseen past the window, keeps recently-seen users', () => {
    db.upsertUserMemo('gonequiet', 'mains pyg, runs the buh zar bit', 5)
    db.upsertUserMemo('stillhere', 'mains vanessa, writes in german', 5)
    db.getOrCreateUser('gonequiet')
    db.getOrCreateUser('stillhere')
    db.getDb().run(`UPDATE users SET last_seen = datetime('now', '-400 days') WHERE LOWER(username) = 'gonequiet'`)

    db.pruneStaleUserMemos(365)

    expect(db.getUserMemo('gonequiet')).toBeNull()
    expect(db.getUserMemo('stillhere')).not.toBeNull()
  })

  // --- user_events (raids/subs/resubs/gift trains/announcements) ---

  it('migration creates the user_events table', () => {
    const row = db.getDb().query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user_events'`).get()
    expect(row).not.toBeNull()
  })

  it('logUserEvent + getUserEvents round-trip', () => {
    db.logUserEvent({ channel: 'chan', login: 'alice', kind: 'resub', detail: 'resubbed (14 months)', months: 14 })
    const rows = db.getUserEvents('alice', 8)
    expect(rows.length).toBe(1)
    expect(rows[0]).toMatchObject({ channel: 'chan', kind: 'resub', detail: 'resubbed (14 months)', months: 14 })
  })

  it('a gift-train event updates the same row instead of inserting a new one per re-render', () => {
    db.logUserEvent({ channel: 'chan', login: 'carl', kind: 'gift', detail: 'gifted 1 subs', count: 1 })
    db.logUserEvent({ channel: 'chan', login: 'carl', kind: 'gift', detail: 'gifted 2 subs', count: 2 })
    db.logUserEvent({ channel: 'chan', login: 'carl', kind: 'gift', detail: 'gifted 3 subs', count: 3 })
    const rows = db.getUserEvents('carl', 10)
    expect(rows.length).toBe(1)
    expect(rows[0]).toMatchObject({ detail: 'gifted 3 subs', count: 3 })
  })

  it('a gift event outside the 10-minute window starts a new row', () => {
    db.logUserEvent({ channel: 'chan', login: 'dana', kind: 'gift', detail: 'gifted 1 subs', count: 1 })
    db.getDb().run(`UPDATE user_events SET created_at = datetime('now', '-11 minutes') WHERE login = 'dana'`)
    db.logUserEvent({ channel: 'chan', login: 'dana', kind: 'gift', detail: 'gifted a sub to eve', count: 1 })
    const rows = db.getUserEvents('dana', 10)
    expect(rows.length).toBe(2)
  })

  it('getChannelEvents reads events for a channel within a time window', () => {
    db.logUserEvent({ channel: 'events-chan', login: 'frank', kind: 'raid', detail: 'raided with 500 viewers', count: 500 })
    const rows = db.getChannelEvents('events-chan', '-1 hours', 10)
    expect(rows.length).toBe(1)
    expect(rows[0]).toMatchObject({ kind: 'raid', count: 500 })
  })

  it('pruneOldUserEvents drops only rows past the day cap', () => {
    db.logUserEvent({ channel: 'chan', login: 'oldevent', kind: 'sub', detail: 'subscribed (tier 1)' })
    db.getDb().run(`UPDATE user_events SET created_at = datetime('now', '-100 days') WHERE login = 'oldevent'`)
    db.logUserEvent({ channel: 'chan', login: 'freshevent', kind: 'sub', detail: 'subscribed (tier 1)' })

    db.pruneOldUserEvents(90)

    expect(db.getUserEvents('oldevent', 10)).toEqual([])
    expect(db.getUserEvents('freshevent', 10).length).toBe(1)
  })

  it('getChannelEvents rows carry the login', () => {
    db.logUserEvent({ channel: 'events-chan2', login: 'gina', kind: 'raid', detail: 'raided with 10 viewers', count: 10 })
    const rows = db.getChannelEvents('events-chan2', '-1 hours', 10)
    expect(rows[0].login).toBe('gina')
  })

  // --- CLEARMSG/CLEARCHAT: what a mod removes must vanish from sqlite too ---

  it('migration 31 adds message_id to chat_messages and deleted_by_mod to ask_queries', () => {
    const chatCols = (db.getDb().query(`PRAGMA table_info(chat_messages)`).all() as { name: string }[]).map((c) => c.name)
    const askCols = (db.getDb().query(`PRAGMA table_info(ask_queries)`).all() as { name: string }[]).map((c) => c.name)
    expect(chatCols).toContain('message_id')
    expect(askCols).toContain('deleted_by_mod')
  })

  it('logChat stores message_id when given, NULL otherwise', () => {
    db.logChat('modtest', 'alice', 'has an id', 'msg-a')
    db.logChat('modtest', 'bob', 'no id here')
    db.flushWrites()
    const rows = db.getDb().query(
      `SELECT username, message_id FROM chat_messages WHERE channel = 'modtest' ORDER BY id`,
    ).all() as { username: string; message_id: string | null }[]
    expect(rows[0].message_id).toBe('msg-a')
    expect(rows[1].message_id).toBeNull()
  })

  it('deleteChatMessage beats the debounced flush — a clearmsg for a not-yet-flushed message leaves nothing behind', () => {
    db.logChat('modtest', 'alice', 'queued message', 'msg-q')
    const removed = db.deleteChatMessage('modtest', 'msg-q', { login: 'alice', text: 'queued message' })
    expect(removed).toBe(1)
    db.flushWrites()
    expect(db.getDb().query(`SELECT COUNT(*) as n FROM chat_messages WHERE channel = 'modtest'`).get()).toMatchObject({ n: 0 })
  })

  it('deleteChatMessage deletes a flushed row by message_id, and it disappears from FTS', () => {
    db.logChat('modtest', 'alice', 'unique blorpword here', 'msg-1')
    db.flushWrites()
    expect(db.searchChatFTS('modtest', 'blorpword').length).toBe(1)

    const removed = db.deleteChatMessage('modtest', 'msg-1', { login: 'alice', text: 'unique blorpword here' })
    expect(removed).toBe(1)
    expect(db.getDb().query(`SELECT COUNT(*) as n FROM chat_messages WHERE channel = 'modtest'`).get()).toMatchObject({ n: 0 })
    expect(db.searchChatFTS('modtest', 'blorpword').length).toBe(0)
  })

  it('deleteChatMessage falls back to login+text when no message_id is known', () => {
    db.logChat('modtest', 'alice', 'no id line')
    db.flushWrites()
    const removed = db.deleteChatMessage('modtest', undefined, { login: 'ALICE', text: 'no id line' })
    expect(removed).toBe(1)
    expect(db.getDb().query(`SELECT COUNT(*) as n FROM chat_messages WHERE channel = 'modtest'`).get()).toMatchObject({ n: 0 })
  })

  it('deleteUserChat purges a matching pending writeQueue row before it ever hits sqlite', () => {
    db.logChat('modtest', 'frank', 'about to be banned')
    const removed = db.deleteUserChat('modtest', 'frank', null)
    expect(removed).toBe(1)
    db.flushWrites()
    expect(db.getDb().query(`SELECT COUNT(*) as n FROM chat_messages WHERE username = 'frank'`).get()).toMatchObject({ n: 0 })
  })

  it('deleteUserChat with sinceMs keeps an older row, deletes one inside the window', () => {
    db.logChat('modtest', 'carl', 'old message')
    db.flushWrites()
    db.getDb().run(`UPDATE chat_messages SET created_at = datetime('now', '-2 hours') WHERE username = 'carl'`)
    db.logChat('modtest', 'carl', 'fresh message')
    db.flushWrites()

    const sinceMs = Date.now() - 60 * 60_000 // 1 hour ago — older row predates this, fresh one doesn't
    const removed = db.deleteUserChat('modtest', 'carl', sinceMs)
    expect(removed).toBe(1)
    const rows = db.getDb().query(`SELECT message FROM chat_messages WHERE username = 'carl'`).all() as { message: string }[]
    expect(rows.map((r) => r.message)).toEqual(['old message'])
  })

  it('deleteUserChat with sinceMs=null (a ban) purges every row for that user in that channel, and no one else\'s', () => {
    db.logChat('modtest', 'dave', 'line 1')
    db.logChat('modtest', 'dave', 'line 2')
    db.logChat('modtest', 'eve', 'unrelated')
    db.logChat('otherchan', 'dave', 'other channel line')
    db.flushWrites()

    const removed = db.deleteUserChat('modtest', 'dave', null)
    expect(removed).toBe(2)
    expect(db.getDb().query(`SELECT COUNT(*) as n FROM chat_messages WHERE channel = 'modtest' AND username = 'dave'`).get()).toMatchObject({ n: 0 })
    expect(db.getDb().query(`SELECT COUNT(*) as n FROM chat_messages WHERE channel = 'modtest' AND username = 'eve'`).get()).toMatchObject({ n: 1 })
    expect(db.getDb().query(`SELECT COUNT(*) as n FROM chat_messages WHERE channel = 'otherchan' AND username = 'dave'`).get()).toMatchObject({ n: 1 })
  })

  it('markResponseDeleted flushes a still-queued ask row before matching', () => {
    db.logAsk({ user: 'alice', channel: 'modtest' }, 'q3', 'queued reply')
    expect(db.markResponseDeleted('modtest', 'queued reply')).toBe(true)
  })

  it('markResponseDeleted flags only the newest matching ask_queries row', () => {
    db.logAsk({ user: 'alice', channel: 'modtest' }, 'q1', 'the bad reply')
    db.flushWrites()
    db.logAsk({ user: 'bob', channel: 'modtest' }, 'q2', 'the bad reply')
    db.flushWrites()

    expect(db.markResponseDeleted('modtest', 'the bad reply')).toBe(true)
    const rows = db.getDb().query(
      `SELECT query, deleted_by_mod FROM ask_queries WHERE channel = 'modtest' ORDER BY id`,
    ).all() as { query: string; deleted_by_mod: number }[]
    expect(rows.find((r) => r.query === 'q1')!.deleted_by_mod).toBe(0)
    expect(rows.find((r) => r.query === 'q2')!.deleted_by_mod).toBe(1)
  })

  it('markResponseDeleted returns false when nothing matches', () => {
    expect(db.markResponseDeleted('modtest', 'never said this')).toBe(false)
  })

  it('deleteRecentResponse removes a bot line from channel_recent_responses', () => {
    db.logRecentResponse('modtest', 'a reply that got cleared')
    db.logRecentResponse('modtest', 'a reply that survives')
    const removed = db.deleteRecentResponse('modtest', 'a reply that got cleared')
    expect(removed).toBe(1)
    expect(db.loadRecentResponsesTimed('modtest', 10).map((r) => r.response)).toEqual(['a reply that survives'])
  })
})

// Pasta recall used to return the wrong message entirely. Two ranking bugs compounded:
// bm25 penalises long documents, so a 43-char chat line sharing a keyword outranked the
// 494-char pasta chat had posted 316 times; and sorting purely by repeats surfaced the
// auto-posted ad announcements ("Shop on Amazon...", 2831 reps, 73 chars) instead.
describe('pasta candidate ranking', () => {
  // own db lifecycle — this block sits outside describe('db') so it gets no setup from it
  let pastaDbPath: string
  const CH = 'pastachan'
  const PASTA = '"Give me a second, guys," Kripp says. "Gotta hit up the bathroom." He turns down the volume and immediately gives Dex a swift kick down a flight of stairs, then slams Rania into the coffee table without breaking eye contact.'
  const AD = 'Subscribe to Kripp for daily highlights and guides -- http://example.com/sub'

  beforeEach(() => {
    pastaDbPath = resolve(tmpdir(), `.bazaarinfo-pasta-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
    db.initDb(pastaDbPath)
    for (let i = 0; i < 30; i++) db.logChat(CH, `spammer${i}`, PASTA)
    for (let i = 0; i < 60; i++) db.logChat(CH, 'adbot', AD)
    db.logChat(CH, 'someone', 'Kripp kicked dex down a flight of stairs? D:')
    db.flushWrites()
  })

  afterEach(() => {
    try { db.closeDb() } catch {}
    cleanPath(pastaDbPath)
  })

  it('picks the long repeated pasta over a short line that shares keywords', () => {
    const hit = findChatPasta('recite the pasta where dex gets kicked down the stairs', CH)
    expect(hit?.message).toBe(PASTA)
  })

  it('never returns an auto-posted ad, however often it repeats', () => {
    const hit = findChatPasta('recite the kripp daily highlights pasta', CH)
    expect(hit?.message).not.toBe(AD)
  })

  it('trusts a well-matched, heavily repeated hit enough to post verbatim', () => {
    const hit = findChatPasta('recite the pasta where dex gets kicked down the stairs', CH)
    expect(hit && isConfidentPasta(hit)).toBe(true)
  })

  it('does not trust a barely-matched one-off — that still goes through the model', () => {
    expect(isConfidentPasta({ message: 'x', reps: 2, coverage: 1 })).toBe(false)
  })
})

describe('loadRecentResponsesTimed', () => {
  // own db lifecycle, like the pasta block above
  let timedDbPath: string
  beforeEach(() => {
    timedDbPath = resolve(tmpdir(), `.bazaarinfo-timed-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
    db.initDb(timedDbPath)
  })
  afterEach(() => {
    db.closeDb()
    try { unlinkSync(timedDbPath) } catch {}
  })

  it('returns the newest N bot replies oldest-first with their clock, per channel', () => {
    db.logRecentResponse('#timed', 'first')
    db.logRecentResponse('#timed', 'second')
    db.logRecentResponse('#other', 'elsewhere')
    const rows = db.loadRecentResponsesTimed('#timed', 12)
    expect(rows.map((r) => r.response)).toEqual(['first', 'second'])
    expect(rows.every((r) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(r.created_at))).toBe(true)
    expect(db.loadRecentResponsesTimed('#TIMED', 1).map((r) => r.response)).toEqual(['second'])
  })
})
