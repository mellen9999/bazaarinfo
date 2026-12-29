import { Database, type Statement } from 'bun:sqlite'
import { homedir } from 'os'
import { resolve } from 'path'

import { log } from './log'
import { stripMetaTraits } from './memo-hygiene'
import { isGrounded, isJunkNote } from './people-notes'

const DB_PATH = resolve(homedir(), '.bazaarinfo.db')

let db: Database

export type CmdType = 'item' | 'enchant' | 'enchants' | 'mob' | 'hero' | 'skill' | 'tag' | 'day' | 'event' | 'miss' | 'ai' | 'glossary'

// --- prepared statements (initialized after migrations) ---

let stmts: {
  upsertUser: Statement
  selectUserId: Statement
  insertCommand: Statement
  incrUserCommands: Statement
  insertChat: Statement
  hasChatted: Statement
  chattedSince: Statement
  insertAsk: Statement
  insertAskMiss: Statement
  incrUserAsks: Statement
  selectUser: Statement
  selectUserFav: Statement
  channelLeaderboard: Statement
  insertTriviaGame: Statement
  lastInsertId: Statement
  insertTriviaAnswer: Statement
  updateTriviaWin: Statement
  updateTriviaUserWin: Statement
  incrTriviaAttempt: Statement
  resetTriviaStreak: Statement
  triviaLeaderboard: Statement
  channelMessages: Statement
  userMessages: Statement
  userTopItems: Statement
  channelRegulars: Statement
  insertAlias: Statement
  deleteAlias: Statement
  selectAliases: Statement
  insertSummary: Statement
  latestSummaries: Statement
  sessionSummaries: Statement
  maxSessionId: Statement
  searchFTS: Statement
  searchFTSByUser: Statement
  termFootprint: Statement
  searchPastaFTS: Statement
  recentAsks: Statement
  searchAskFTS: Statement
  selectMemo: Statement
  upsertMemo: Statement
  recentAsksForMemo: Statement
  insertUserFact: Statement
  getUserFacts: Statement
  countUserFacts: Statement
  userMessagesDetailed: Statement
  getCachedTwitchUser: Statement
  setCachedTwitchUser: Statement
  getCachedFollowage: Statement
  setCachedFollowage: Statement
  getChannelVoice: Statement
  upsertChannelVoice: Statement
  voiceMessages: Statement
  insertRecentResponse: Statement
  getRecentResponses: Statement
  getRecentResponsesTimed: Statement
  pruneRecentResponses: Statement
  insertLesson: Statement
  getTopLessons: Statement
  bumpLesson: Statement
  countLessons: Statement
  searchLessonFTS: Statement
  upsertAiSpend: Statement
  selectAiSpend: Statement
  upsertAiSpendSource: Statement
  totalAiSpend: Statement
  bumpUserAiUnits: Statement
  selectUserAiUnits: Statement
  upsertBadges: Statement
  deleteBadges: Statement
}

// "is the bot alive" probes: `!b test` fuzzy-matches Test Subject Alpha, `!b hello` Hemlock.
// they're pokes, not interest, so they never count toward someone's favorite/top items
// (live 2026-11-22: a person-trivia round asked for luna_bright's "most looked-up item" and
// the answer was four `!b test`s). one-char queries are the same accident.
const PROBE_QUERIES = ['test', 'testing', 'hello', 'hi', 'hey', 'ping', 'yo', 'lol']
// looked up once is not a favourite
const FAV_MIN_LOOKUPS = 3
const NOT_PROBE = `LENGTH(TRIM(query)) > 1 AND LOWER(TRIM(query)) NOT IN (${PROBE_QUERIES.map((q) => `'${q}'`).join(', ')})`

function prepareStatements() {
  stmts = {
    upsertUser: db.prepare(
      `INSERT INTO users (username) VALUES (?) ON CONFLICT(username) DO UPDATE SET last_seen = datetime('now')`,
    ),
    selectUserId: db.prepare('SELECT id FROM users WHERE username = ?'),
    insertCommand: db.prepare(
      'INSERT INTO commands (user_id, channel, cmd_type, query, match_name, tier) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    incrUserCommands: db.prepare('UPDATE users SET total_commands = total_commands + 1 WHERE id = ?'),
    insertChat: db.prepare(
      'INSERT INTO chat_messages (channel, username, message, message_id) VALUES (?, ?, ?, ?)',
    ),
    hasChatted: db.prepare('SELECT 1 FROM chat_messages WHERE username = ? AND channel = ? LIMIT 1'),
    chattedSince: db.prepare(
      `SELECT 1 FROM chat_messages WHERE LOWER(username) = ? AND channel = ?
       AND created_at >= datetime('now', ?) LIMIT 1`,
    ),
    insertAsk: db.prepare(
      'INSERT INTO ask_queries (user_id, channel, query, context_summary, response, tokens_used, latency_ms) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    insertAskMiss: db.prepare(
      'INSERT INTO ask_misses (user_id, channel, query, reason) VALUES (?, ?, ?, ?)',
    ),
    incrUserAsks: db.prepare('UPDATE users SET ask_count = ask_count + 1 WHERE id = ?'),
    selectUser: db.prepare('SELECT * FROM users WHERE username = ?'),
    selectUserFav: db.prepare(
      `SELECT match_name, COUNT(*) as cnt FROM commands
       WHERE user_id = ? AND match_name IS NOT NULL AND cmd_type NOT IN ('miss', 'ai') AND ${NOT_PROBE}
       GROUP BY match_name HAVING cnt >= ${FAV_MIN_LOOKUPS} ORDER BY cnt DESC LIMIT 1`,
    ),
    channelLeaderboard: db.prepare(
      `SELECT u.username, COUNT(*) as total_commands FROM commands c
       JOIN users u ON c.user_id = u.id
       WHERE c.channel = ?
       GROUP BY c.user_id ORDER BY total_commands DESC LIMIT ?`,
    ),
    insertTriviaGame: db.prepare(
      'INSERT INTO trivia_games (channel, question_type, question_text, correct_answer) VALUES (?, ?, ?, ?)',
    ),
    lastInsertId: db.prepare('SELECT last_insert_rowid() as id'),
    insertTriviaAnswer: db.prepare(
      'INSERT INTO trivia_answers (game_id, user_id, answer_text, is_correct, answer_time_ms) VALUES (?, ?, ?, ?, ?)',
    ),
    updateTriviaWin: db.prepare(
      'UPDATE trivia_games SET winner_id = ?, answer_time_ms = ?, participant_count = ?, points = ? WHERE id = ?',
    ),
    updateTriviaUserWin: db.prepare(
      `UPDATE users SET
        trivia_wins = trivia_wins + 1,
        trivia_points = trivia_points + ?,
        trivia_streak = trivia_streak + 1,
        trivia_best_streak = MAX(trivia_best_streak, trivia_streak + 1),
        trivia_fastest_ms = CASE
          WHEN trivia_fastest_ms IS NULL THEN ?
          WHEN ? < trivia_fastest_ms THEN ?
          ELSE trivia_fastest_ms
        END
      WHERE id = ?`,
    ),
    incrTriviaAttempt: db.prepare('UPDATE users SET trivia_attempts = trivia_attempts + 1 WHERE id = ?'),
    resetTriviaStreak: db.prepare('UPDATE users SET trivia_streak = 0 WHERE id = ?'),
    triviaLeaderboard: db.prepare(
      `SELECT u.username, COALESCE(SUM(tg.points), 0) as points, COUNT(*) as trivia_wins FROM users u
       JOIN trivia_games tg ON tg.winner_id = u.id
       WHERE tg.channel = ?
       GROUP BY u.id ORDER BY points DESC, trivia_wins DESC LIMIT ?`,
    ),
    channelMessages: db.prepare(
      'SELECT message FROM chat_messages WHERE channel = ? ORDER BY created_at DESC LIMIT ?',
    ),
    userMessages: db.prepare(
      'SELECT message FROM chat_messages WHERE LOWER(username) = ? AND channel = ? ORDER BY created_at DESC LIMIT ?',
    ),
    userTopItems: db.prepare(
      `SELECT match_name, COUNT(*) as cnt FROM commands c
       JOIN users u ON c.user_id = u.id
       WHERE LOWER(u.username) = ? AND c.match_name IS NOT NULL AND c.cmd_type NOT IN ('miss', 'ai') AND ${NOT_PROBE}
       GROUP BY c.match_name ORDER BY cnt DESC LIMIT ?`,
    ),
    channelRegulars: db.prepare(
      `SELECT LOWER(username) as username, COUNT(*) as msgs FROM chat_messages
       WHERE channel = ? GROUP BY LOWER(username) ORDER BY msgs DESC LIMIT ?`,
    ),
    insertAlias: db.prepare('INSERT OR REPLACE INTO aliases (alias, target, added_by) VALUES (?, ?, ?)'),
    deleteAlias: db.prepare('DELETE FROM aliases WHERE alias = ?'),
    selectAliases: db.prepare('SELECT alias, target, added_by FROM aliases ORDER BY alias'),
    insertSummary: db.prepare(
      'INSERT INTO chat_summaries (channel, session_id, summary, msg_count) VALUES (?, ?, ?, ?)',
    ),
    latestSummaries: db.prepare(
      'SELECT summary, created_at FROM chat_summaries WHERE channel = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    ),
    sessionSummaries: db.prepare(
      'SELECT summary, created_at FROM chat_summaries WHERE channel = ? AND session_id = ? ORDER BY created_at ASC',
    ),
    maxSessionId: db.prepare(
      'SELECT MAX(session_id) as max_id FROM chat_summaries WHERE channel = ?',
    ),
    // bm25 ranks by textual relevance (best match first), recency as tiebreaker —
    // an OR query matching all terms now outranks a newer message matching just one.
    searchFTS: db.prepare(
      `SELECT cm.username, cm.message, cm.created_at FROM chat_fts
       JOIN chat_messages cm ON cm.id = chat_fts.rowid
       WHERE chat_fts MATCH ? AND cm.channel = ?
       ORDER BY bm25(chat_fts), cm.created_at DESC LIMIT ?`,
    ),
    // Copypasta lookup. Deliberately NOT ordered by bm25: bm25 penalises long documents,
    // and a copypasta is long by definition — the real 494-char pasta was unreachable at
    // any limit while 40-char chat lines that merely shared a keyword ranked top.
    // Ranking is by what actually makes something a pasta: chat repeats it, and it is long.
    // The length floor is also what separates a pasta from the auto-posted ad announcements
    // ("Shop on Amazon...", 2831 reps, 73 chars) that otherwise dominate a repeat sort.
    searchPastaFTS: db.prepare(
      `SELECT cm.message, COUNT(*) AS reps FROM chat_fts
       JOIN chat_messages cm ON cm.id = chat_fts.rowid
       WHERE chat_fts MATCH ? AND cm.channel = ?
         AND LENGTH(cm.message) >= ?
         AND SUBSTR(cm.message, 1, 1) NOT IN ('!', '/')
       GROUP BY cm.message
       HAVING reps >= ?
       ORDER BY reps DESC, LENGTH(cm.message) DESC LIMIT ?`,
    ),
    searchFTSByUser: db.prepare(
      `SELECT cm.username, cm.message, cm.created_at FROM chat_fts
       JOIN chat_messages cm ON cm.id = chat_fts.rowid
       WHERE chat_fts MATCH ? AND cm.channel = ? AND LOWER(cm.username) = ?
       ORDER BY bm25(chat_fts), cm.created_at DESC LIMIT ?`,
    ),
    // how big a term's footprint in this channel is — the evidence that something is
    // CHANNEL LORE rather than a word chat happens to use. no LIMIT: the counts are the
    // whole point, and the FTS index makes even a 40k-hit term a single scan of matches.
    termFootprint: db.prepare(
      `SELECT COUNT(*) AS msgs, COUNT(DISTINCT LOWER(cm.username)) AS users, MIN(cm.created_at) AS first_seen
       FROM chat_fts JOIN chat_messages cm ON cm.id = chat_fts.rowid
       WHERE chat_fts MATCH ? AND cm.channel = ?`,
    ),
    recentAsks: db.prepare(
      `SELECT query, response, created_at FROM ask_queries
       WHERE user_id = ? AND disputed = 0 ORDER BY created_at DESC, id DESC LIMIT ?`,
    ),
    searchAskFTS: db.prepare(
      `SELECT u.username, aq.query, aq.response, aq.created_at
       FROM ask_fts f
       JOIN ask_queries aq ON aq.id = f.rowid
       LEFT JOIN users u ON aq.user_id = u.id
       WHERE ask_fts MATCH ? AND aq.channel = ? AND aq.disputed = 0
       ORDER BY bm25(ask_fts), aq.created_at DESC LIMIT ?`,
    ),
    selectMemo: db.prepare('SELECT memo, ask_count_at, grounded FROM user_memos WHERE username = ? AND grounded >= 1'),
    upsertMemo: db.prepare(
      `INSERT INTO user_memos (username, memo, ask_count_at, updated_at, grounded)
       VALUES (?, ?, ?, datetime('now'), ${MEMO_PROVEN})
       ON CONFLICT(username) DO UPDATE SET memo = excluded.memo, ask_count_at = excluded.ask_count_at, updated_at = datetime('now'), grounded = ${MEMO_PROVEN}`,
    ),
    recentAsksForMemo: db.prepare(
      `SELECT aq.query, aq.response FROM ask_queries aq
       WHERE aq.user_id = ? AND aq.response IS NOT NULL
       ORDER BY aq.created_at DESC LIMIT ?`,
    ),
    insertUserFact: db.prepare('INSERT INTO user_facts (username, fact, source) VALUES (?, ?, ?)'),
    getUserFacts: db.prepare('SELECT id, fact, source, created_at FROM user_facts WHERE LOWER(username) = ? AND source IS NOT NULL AND denied = 0 ORDER BY created_at DESC, id DESC LIMIT ?'),
    countUserFacts: db.prepare('SELECT COUNT(*) as cnt FROM user_facts WHERE LOWER(username) = ?'),
    userMessagesDetailed: db.prepare(
      'SELECT username, message, created_at FROM chat_messages WHERE LOWER(username) = ? AND channel = ? ORDER BY created_at DESC LIMIT ?',
    ),
    getCachedTwitchUser: db.prepare('SELECT twitch_id, display_name, account_created_at, cached_at FROM twitch_users WHERE username = ?'),
    setCachedTwitchUser: db.prepare(
      `INSERT INTO twitch_users (username, twitch_id, display_name, account_created_at, cached_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(username) DO UPDATE SET twitch_id = excluded.twitch_id, display_name = excluded.display_name, account_created_at = excluded.account_created_at, cached_at = datetime('now')`,
    ),
    upsertBadges: db.prepare(
      `INSERT INTO user_badges (username, channel, snapshot) VALUES (?, ?, ?)
       ON CONFLICT(username, channel) DO UPDATE SET snapshot = excluded.snapshot, updated_at = datetime('now')`,
    ),
    deleteBadges: db.prepare('DELETE FROM user_badges WHERE username = ? AND channel = ?'),
    getCachedFollowage: db.prepare('SELECT followed_at, cached_at FROM channel_follows WHERE username = ? AND channel = ?'),
    setCachedFollowage: db.prepare(
      `INSERT INTO channel_follows (username, channel, followed_at, cached_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(username, channel) DO UPDATE SET followed_at = excluded.followed_at, cached_at = datetime('now')`,
    ),
    getChannelVoice: db.prepare('SELECT voice, updated_at FROM channel_voices WHERE channel = ?'),
    upsertChannelVoice: db.prepare(
      `INSERT INTO channel_voices (channel, voice, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(channel) DO UPDATE SET voice = excluded.voice, updated_at = datetime('now')`,
    ),
    voiceMessages: db.prepare(
      `SELECT username, message FROM chat_messages
       WHERE channel = ? AND LENGTH(message) BETWEEN 15 AND 200
       AND message NOT LIKE '!%' AND message NOT LIKE '/%'
       ORDER BY created_at DESC LIMIT ?`,
    ),
    insertRecentResponse: db.prepare(
      'INSERT INTO channel_recent_responses (channel, response) VALUES (?, ?)',
    ),
    getRecentResponses: db.prepare(
      'SELECT response FROM channel_recent_responses WHERE channel = ? ORDER BY created_at DESC LIMIT ?',
    ),
    getRecentResponsesTimed: db.prepare(
      'SELECT response, created_at FROM channel_recent_responses WHERE channel = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    ),
    pruneRecentResponses: db.prepare(
      `DELETE FROM channel_recent_responses WHERE channel = ? AND id NOT IN (
        SELECT id FROM channel_recent_responses WHERE channel = ? ORDER BY created_at DESC LIMIT ?
      )`,
    ),
    insertLesson: db.prepare('INSERT OR IGNORE INTO chat_lessons (lesson) VALUES (?)'),
    getTopLessons: db.prepare('SELECT id, lesson FROM chat_lessons ORDER BY hits DESC, last_hit DESC LIMIT ?'),
    bumpLesson: db.prepare(`UPDATE chat_lessons SET hits = hits + 1, last_hit = datetime('now') WHERE id = ?`),
    countLessons: db.prepare('SELECT COUNT(*) as cnt FROM chat_lessons'),
    searchLessonFTS: db.prepare(
      `SELECT cl.id, cl.lesson FROM chat_lessons_fts f
       JOIN chat_lessons cl ON cl.id = f.rowid
       WHERE f.lesson MATCH ? LIMIT ?`,
    ),
    upsertAiSpend: db.prepare(
      `INSERT INTO ai_spend (channel, day, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, calls, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, datetime('now'))
       ON CONFLICT(channel, day) DO UPDATE SET
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
         cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
         calls = calls + 1,
         updated_at = datetime('now')`,
    ),
    selectAiSpend: db.prepare(
      `SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, calls FROM ai_spend WHERE channel = ? AND day = ?`,
    ),
    upsertAiSpendSource: db.prepare(
      `INSERT INTO ai_spend_source (day, source, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, calls)
       VALUES (?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT(day, source) DO UPDATE SET
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
         cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
         calls = calls + 1`,
    ),
    totalAiSpend: db.prepare(
      `SELECT SUM(input_tokens + output_tokens) as tokens, SUM(calls) as calls FROM ai_spend WHERE day = ?`,
    ),
    bumpUserAiUnits: db.prepare(
      `INSERT INTO user_ai_budget (user, day, units) VALUES (?, ?, ?)
       ON CONFLICT(user, day) DO UPDATE SET units = units + excluded.units`,
    ),
    selectUserAiUnits: db.prepare(`SELECT units FROM user_ai_budget WHERE user = ? AND day = ?`),
  }
}

// --- user ID cache ---

const userIdCache = new Map<string, { id: number; lastUpsert: number }>()
const USER_CACHE_MAX = 10_000

// --- deferred write queue ---

type WriteOp =
  | { type: 'chat'; channel: string; username: string; message: string; messageId: string | null }
  | { type: 'command'; userId: number | null; channel: string | null; cmdType: string; query: string | null; matchName: string | null; tier: string | null }
  | { type: 'ask'; userId: number | null; channel: string | null; query: string; contextSummary: string | null; response: string | null; tokens: number | null; latency: number | null }
  | { type: 'ask_miss'; userId: number | null; channel: string | null; query: string; reason: string }
  | { type: 'incr_commands'; userId: number }
  | { type: 'incr_asks'; userId: number }
  | { type: 'summary'; channel: string; sessionId: number; summary: string; msgCount: number }
  | { type: 'user_fact'; username: string; fact: string; source: string | null }
  | { type: 'badges'; username: string; channel: string; snapshot: string }
  | { type: 'badges_clear'; username: string; channel: string }

const writeQueue: WriteOp[] = []
const MAX_QUEUE = 10_000
let flushTimer: Timer | null = null
const FLUSH_INTERVAL = 100 // flush every 100ms

function scheduleFlush() {
  if (writeQueue.length >= MAX_QUEUE) {
    log(`write queue full (${MAX_QUEUE}), force flushing`)
    flushWrites()
    return
  }
  if (flushTimer) return
  flushTimer = setTimeout(flushWrites, FLUSH_INTERVAL)
}

export function flushWrites() {
  flushTimer = null
  if (writeQueue.length === 0) return
  const batch = writeQueue.splice(0)
  try {
    db.transaction(() => {
      for (const op of batch) {
        switch (op.type) {
          case 'chat':
            stmts.insertChat.run(op.channel, op.username, op.message, op.messageId)
            break
          case 'command':
            stmts.insertCommand.run(op.userId, op.channel, op.cmdType, op.query, op.matchName, op.tier)
            break
          case 'ask':
            stmts.insertAsk.run(op.userId, op.channel, op.query, op.contextSummary, op.response, op.tokens, op.latency)
            break
          case 'ask_miss':
            stmts.insertAskMiss.run(op.userId, op.channel, op.query, op.reason)
            break
          case 'incr_commands':
            stmts.incrUserCommands.run(op.userId)
            break
          case 'incr_asks':
            stmts.incrUserAsks.run(op.userId)
            break
          case 'summary':
            stmts.insertSummary.run(op.channel, op.sessionId, op.summary, op.msgCount)
            break
          case 'user_fact':
            stmts.insertUserFact.run(op.username, op.fact, op.source)
            break
          case 'badges':
            stmts.upsertBadges.run(op.username, op.channel, op.snapshot)
            break
          case 'badges_clear':
            stmts.deleteBadges.run(op.username, op.channel)
            break
        }
      }
    })()
  } catch (e) {
    log(`flush error (batch of ${batch.length}): ${e}`)
    // retry individually — salvage what we can
    for (const op of batch) {
      try {
        switch (op.type) {
          case 'chat': stmts.insertChat.run(op.channel, op.username, op.message, op.messageId); break
          case 'command': stmts.insertCommand.run(op.userId, op.channel, op.cmdType, op.query, op.matchName, op.tier); break
          case 'ask': stmts.insertAsk.run(op.userId, op.channel, op.query, op.contextSummary, op.response, op.tokens, op.latency); break
          case 'ask_miss': stmts.insertAskMiss.run(op.userId, op.channel, op.query, op.reason); break
          case 'incr_commands': stmts.incrUserCommands.run(op.userId); break
          case 'incr_asks': stmts.incrUserAsks.run(op.userId); break
          case 'summary': stmts.insertSummary.run(op.channel, op.sessionId, op.summary, op.msgCount); break
          case 'user_fact': stmts.insertUserFact.run(op.username, op.fact, op.source); break
          case 'badges': stmts.upsertBadges.run(op.username, op.channel, op.snapshot); break
          case 'badges_clear': stmts.deleteBadges.run(op.username, op.channel); break
        }
      } catch (e2) {
        log(`flush retry failed (${op.type}): ${e2}`)
      }
    }
  }
}

// --- migrations ---

const migrations: (() => void)[] = [
  // migration 0: initial schema
  () => {
    db.run(`CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT UNIQUE COLLATE NOCASE NOT NULL,
      first_seen TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen TEXT NOT NULL DEFAULT (datetime('now')),
      total_commands INTEGER NOT NULL DEFAULT 0,
      trivia_wins INTEGER NOT NULL DEFAULT 0,
      trivia_attempts INTEGER NOT NULL DEFAULT 0,
      trivia_streak INTEGER NOT NULL DEFAULT 0,
      trivia_best_streak INTEGER NOT NULL DEFAULT 0,
      trivia_fastest_ms INTEGER,
      ask_count INTEGER NOT NULL DEFAULT 0
    )`)

    db.run(`CREATE TABLE commands (
      id INTEGER PRIMARY KEY,
      user_id INTEGER REFERENCES users(id),
      channel TEXT,
      cmd_type TEXT NOT NULL,
      query TEXT,
      match_name TEXT,
      tier TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    db.run(`CREATE INDEX idx_commands_created ON commands(created_at)`)
    db.run(`CREATE INDEX idx_commands_user ON commands(user_id)`)

    db.run(`CREATE TABLE chat_messages (
      id INTEGER PRIMARY KEY,
      channel TEXT NOT NULL,
      username TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    db.run(`CREATE INDEX idx_chat_channel_time ON chat_messages(channel, created_at)`)
    db.run(`CREATE INDEX idx_chat_username ON chat_messages(username)`)

    db.run(`CREATE TABLE trivia_games (
      id INTEGER PRIMARY KEY,
      channel TEXT NOT NULL,
      question_type INTEGER NOT NULL,
      question_text TEXT NOT NULL,
      correct_answer TEXT NOT NULL,
      winner_id INTEGER REFERENCES users(id),
      answer_time_ms INTEGER,
      participant_count INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)

    db.run(`CREATE TABLE trivia_answers (
      id INTEGER PRIMARY KEY,
      game_id INTEGER NOT NULL REFERENCES trivia_games(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      answer_text TEXT NOT NULL,
      is_correct INTEGER NOT NULL DEFAULT 0,
      answer_time_ms INTEGER NOT NULL
    )`)

    db.run(`CREATE TABLE ask_queries (
      id INTEGER PRIMARY KEY,
      user_id INTEGER REFERENCES users(id),
      channel TEXT,
      query TEXT NOT NULL,
      context_summary TEXT,
      response TEXT,
      tokens_used INTEGER,
      latency_ms INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)

    db.run(`CREATE TABLE daily_stats (
      date TEXT NOT NULL,
      channel TEXT NOT NULL,
      total_commands INTEGER NOT NULL DEFAULT 0,
      unique_users INTEGER NOT NULL DEFAULT 0,
      hits INTEGER NOT NULL DEFAULT 0,
      misses INTEGER NOT NULL DEFAULT 0,
      trivia_games INTEGER NOT NULL DEFAULT 0,
      ask_queries INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (date, channel)
    )`)
  },
  // migration 1: performance indexes
  () => {
    db.run(`CREATE INDEX idx_commands_channel ON commands(channel, user_id)`)
    db.run(`CREATE INDEX idx_trivia_channel_winner ON trivia_games(channel, winner_id)`)
    db.run(`CREATE INDEX idx_commands_hits ON commands(match_name) WHERE cmd_type != 'miss'`)
  },
  // migration 2: dynamic aliases
  () => {
    db.run(`CREATE TABLE aliases (
      alias TEXT PRIMARY KEY COLLATE NOCASE,
      target TEXT NOT NULL,
      added_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
  },
  // migration 3: chat summaries + FTS
  () => {
    db.run(`CREATE TABLE chat_summaries (
      id INTEGER PRIMARY KEY,
      channel TEXT NOT NULL,
      session_id INTEGER NOT NULL,
      summary TEXT NOT NULL,
      msg_count INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    db.run(`CREATE INDEX idx_summaries_channel_session ON chat_summaries(channel, session_id)`)
    db.run(`CREATE INDEX idx_summaries_channel_time ON chat_summaries(channel, created_at DESC)`)

    // FTS5 content-external — no storage duplication
    db.run(`CREATE VIRTUAL TABLE chat_fts USING fts5(message, content='chat_messages', content_rowid='id')`)
    // backfill existing messages
    db.run(`INSERT INTO chat_fts(rowid, message) SELECT id, message FROM chat_messages`)
    // auto-sync triggers
    db.run(`CREATE TRIGGER chat_fts_insert AFTER INSERT ON chat_messages BEGIN
      INSERT INTO chat_fts(rowid, message) VALUES (new.id, new.message);
    END`)
    db.run(`CREATE TRIGGER chat_fts_delete AFTER DELETE ON chat_messages BEGIN
      INSERT INTO chat_fts(chat_fts, rowid, message) VALUES ('delete', old.id, old.message);
    END`)
  },
  // migration 4: index for ask_queries user lookups
  () => {
    db.run(`CREATE INDEX idx_ask_user ON ask_queries(user_id, created_at DESC)`)
  },
  // migration 5: FTS on ask_queries for contextual recall
  () => {
    db.run(`CREATE VIRTUAL TABLE ask_fts USING fts5(query, response, content='ask_queries', content_rowid='id')`)
    db.run(`INSERT INTO ask_fts(rowid, query, response) SELECT id, query, COALESCE(response, '') FROM ask_queries`)
    db.run(`CREATE TRIGGER ask_fts_insert AFTER INSERT ON ask_queries BEGIN
      INSERT INTO ask_fts(rowid, query, response) VALUES (new.id, new.query, COALESCE(new.response, ''));
    END`)
    db.run(`CREATE TRIGGER ask_fts_delete AFTER DELETE ON ask_queries BEGIN
      INSERT INTO ask_fts(ask_fts, rowid, query, response) VALUES ('delete', old.id, old.query, COALESCE(old.response, ''));
    END`)
  },
  // migration 6: per-user AI memory memos
  () => {
    db.run(`CREATE TABLE user_memos (
      username TEXT PRIMARY KEY COLLATE NOCASE,
      memo TEXT NOT NULL,
      ask_count_at INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
  },
  // migration 7: per-user extracted facts (long-term memory)
  () => {
    db.run(`CREATE TABLE user_facts (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL COLLATE NOCASE,
      fact TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    db.run(`CREATE INDEX idx_user_facts_username ON user_facts(LOWER(username))`)

    db.run(`CREATE VIRTUAL TABLE user_facts_fts USING fts5(
      fact, content='user_facts', content_rowid='id'
    )`)
    db.run(`CREATE TRIGGER user_facts_fts_insert AFTER INSERT ON user_facts BEGIN
      INSERT INTO user_facts_fts(rowid, fact) VALUES (new.id, new.fact);
    END`)
    db.run(`CREATE TRIGGER user_facts_fts_delete AFTER DELETE ON user_facts BEGIN
      INSERT INTO user_facts_fts(user_facts_fts, rowid, fact)
        VALUES ('delete', old.id, old.fact);
    END`)
  },
  // migration 8: twitch user cache (account age, display name)
  () => {
    db.run(`CREATE TABLE twitch_users (
      username TEXT PRIMARY KEY COLLATE NOCASE,
      twitch_id TEXT NOT NULL,
      display_name TEXT,
      account_created_at TEXT,
      cached_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
  },
  // migration 9: channel followage cache
  () => {
    db.run(`CREATE TABLE channel_follows (
      username TEXT NOT NULL COLLATE NOCASE,
      channel TEXT NOT NULL COLLATE NOCASE,
      followed_at TEXT,
      cached_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (username, channel)
    )`)
  },
  // migration 10: fix chat_messages index to use LOWER(username) for case-insensitive lookups
  () => {
    db.run(`DROP INDEX IF EXISTS idx_chat_username`)
    db.run(`CREATE INDEX idx_chat_username ON chat_messages(LOWER(username))`)
  },
  // migration 11: channel voice profiles (chat style mimicry)
  () => {
    db.run(`CREATE TABLE channel_voices (
      channel TEXT PRIMARY KEY COLLATE NOCASE,
      voice TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
  },
  // migration 12: drop unused daily_stats table
  () => {
    db.run(`DROP TABLE IF EXISTS daily_stats`)
  },
  // migration 13: channel_recent_responses for cross-restart variety memory
  () => {
    db.run(`CREATE TABLE channel_recent_responses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL COLLATE NOCASE,
      response TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    db.run(`CREATE INDEX idx_crr_channel ON channel_recent_responses(channel, created_at DESC)`)
  },
  // migration 14: chat_lessons — auto-learned Twitch culture patterns
  () => {
    db.run(`CREATE TABLE chat_lessons (
      id INTEGER PRIMARY KEY,
      lesson TEXT NOT NULL UNIQUE,
      hits INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_hit TEXT
    )`)
    db.run(`CREATE INDEX idx_lessons_rank ON chat_lessons(hits DESC, last_hit DESC)`)

    db.run(`CREATE VIRTUAL TABLE chat_lessons_fts USING fts5(lesson, content='chat_lessons', content_rowid='id')`)
    db.run(`CREATE TRIGGER chat_lessons_fts_insert AFTER INSERT ON chat_lessons BEGIN
      INSERT INTO chat_lessons_fts(rowid, lesson) VALUES (new.id, new.lesson);
    END`)
    db.run(`CREATE TRIGGER chat_lessons_fts_delete AFTER DELETE ON chat_lessons BEGIN
      INSERT INTO chat_lessons_fts(chat_lessons_fts, rowid, lesson) VALUES ('delete', old.id, old.lesson);
    END`)
  },

  // migration 15: ask_queries channel+time index for FTS search performance
  () => {
    db.run(`CREATE INDEX IF NOT EXISTS idx_ask_channel_time ON ask_queries(channel, created_at DESC)`)
  },
  // migration 16: per-channel AI spend ledger (token + call budgeting)
  () => {
    db.run(`CREATE TABLE ai_spend (
      channel TEXT NOT NULL COLLATE NOCASE,
      day TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      calls INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (channel, day)
    )`)
    db.run(`CREATE INDEX idx_ai_spend_day ON ai_spend(day)`)
  },
  // migration 17: raid game tables
  () => {
    db.run(`CREATE TABLE raids (
      id INTEGER PRIMARY KEY,
      channel TEXT NOT NULL COLLATE NOCASE,
      hero TEXT NOT NULL,
      day INTEGER NOT NULL DEFAULT 1,
      hp INTEGER NOT NULL DEFAULT 20,
      gold INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0,
      losses INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      last_resolved_at TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      started_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    db.run(`CREATE INDEX idx_raids_channel_active ON raids(channel, status)`)

    db.run(`CREATE TABLE raid_slots (
      raid_id INTEGER NOT NULL REFERENCES raids(id),
      position INTEGER NOT NULL,
      username TEXT COLLATE NOCASE,
      board_json TEXT NOT NULL DEFAULT '[]',
      submitted_this_day INTEGER,
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_active_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (raid_id, position)
    )`)
    db.run(`CREATE INDEX idx_slots_username ON raid_slots(username)`)

    db.run(`CREATE TABLE raid_submissions (
      raid_id INTEGER NOT NULL REFERENCES raids(id),
      day INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id),
      shop_slot INTEGER NOT NULL,
      submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (raid_id, day, user_id)
    )`)

    db.run(`CREATE TABLE raid_votes (
      raid_id INTEGER NOT NULL REFERENCES raids(id),
      day INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id),
      choice TEXT NOT NULL,
      PRIMARY KEY (raid_id, day, user_id)
    )`)

    db.run(`CREATE TABLE raid_resolutions (
      id INTEGER PRIMARY KEY,
      raid_id INTEGER NOT NULL REFERENCES raids(id),
      day INTEGER NOT NULL,
      narrative TEXT NOT NULL,
      combat_log_json TEXT NOT NULL,
      outcome TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    db.run(`CREATE INDEX idx_resolutions_raid ON raid_resolutions(raid_id, day)`)
  },
  // migration 18: per-channel raid pace setting
  () => {
    db.run(`CREATE TABLE raid_channel_settings (
      channel TEXT PRIMARY KEY COLLATE NOCASE,
      pace TEXT NOT NULL DEFAULT 'normal',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
  },
  // migration 19: difficulty+speed-weighted trivia points — the leaderboard currency.
  // points are stored per winning game (for per-channel SUM leaderboards) and
  // accumulated on the user (for global !stats).
  () => {
    db.run(`ALTER TABLE users ADD COLUMN trivia_points INTEGER NOT NULL DEFAULT 0`)
    db.run(`ALTER TABLE trivia_games ADD COLUMN points INTEGER NOT NULL DEFAULT 0`)
  },
  // migration 20: logged stream sessions — one row per (channel, started_at) from Helix.
  // feeds the deterministic next-stream predictor (schedule.ts). started_at is the
  // authoritative Helix timestamp so re-polls of the same live session are idempotent.
  () => {
    db.run(`CREATE TABLE stream_sessions (
      channel TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      PRIMARY KEY (channel, started_at)
    )`)
    db.run(`CREATE INDEX idx_stream_sessions_channel ON stream_sessions(channel, started_at)`)
  },
  // migration 21: idx_commands_hits was created WHERE cmd_type != 'miss', but the queries
  // it exists for (selectUserFav / userTopItems) filter cmd_type NOT IN ('miss','ai') —
  // SQLite's partial-index implication check can't prove NOT IN from !=, so the index was
  // pure write amplification with zero read benefit. recreate with the real predicate.
  () => {
    db.run(`DROP INDEX IF EXISTS idx_commands_hits`)
    db.run(`CREATE INDEX idx_commands_hits ON commands(match_name) WHERE cmd_type NOT IN ('miss', 'ai')`)
  },
  // migration 22: ask_misses — a failed ask (retries exhausted, sanitizer blocked every
  // attempt, deadline, circuit breaker open, exception, ...) used to return null and log
  // NOTHING, so `SELECT COUNT(*) FROM ask_queries WHERE response IS NULL` always read 0 —
  // "no failures" when it actually meant "failures are unobservable". this table is the
  // miss-side counterpart to ask_queries: every genuinely-attempted ask that got no reply
  // lands here with a short machine-readable reason, so a viewer asking into the void is
  // finally visible.
  () => {
    db.run(`CREATE TABLE ask_misses (
      id INTEGER PRIMARY KEY,
      user_id INTEGER REFERENCES users(id),
      channel TEXT,
      query TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    db.run(`CREATE INDEX idx_ask_misses_channel_time ON ask_misses(channel, created_at DESC)`)
    db.run(`CREATE INDEX idx_ask_misses_reason ON ask_misses(reason)`)
  },

  // migration 23: cache token columns on the spend ledger. cached input is billed at ~0.1x
  // and cache writes at ~1.25x, so folding them into input_tokens both overstates the bill
  // and hides whether prompt caching is hitting at all. these two columns are the only
  // evidence that the caching work did anything.
  () => {
    db.run(`ALTER TABLE ai_spend ADD COLUMN cache_read_tokens INTEGER NOT NULL DEFAULT 0`)
    db.run(`ALTER TABLE ai_spend ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0`)
  },

  // migration 24: the trivia bank. best-of-N verifies several candidates per round and
  // ships exactly one — the rest were binned, having already passed the same panel. banking
  // them makes a repeat topic (23% of asks) cost zero API calls and zero wait. rows are
  // single-use: serving one deletes it, so a banked question can never be asked twice.
  () => {
    db.run(`CREATE TABLE trivia_bank (
      id INTEGER PRIMARY KEY,
      topic_key TEXT NOT NULL,
      topic_raw TEXT NOT NULL,
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      accept_json TEXT NOT NULL,
      quality INTEGER NOT NULL DEFAULT 2,
      soft INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    // serve order: strongest first, and never two questions on one topic landing on the
    // same fact — the unique index makes the "same answer reworded" dupe unbankable.
    db.run(`CREATE INDEX idx_trivia_bank_topic ON trivia_bank(topic_key, soft, quality DESC)`)
    db.run(`CREATE UNIQUE INDEX idx_trivia_bank_answer ON trivia_bank(topic_key, lower(answer))`)
    db.run(`CREATE UNIQUE INDEX idx_trivia_bank_question ON trivia_bank(lower(question))`)
  },

  // migration 25: per-subsystem spend. ai_spend answers "how much did this channel cost
  // today" but not "which feature spent it" — pinning the aug 2026 blowout on one code
  // path took a log-mining session that a GROUP BY should have answered. kept as its own
  // table rather than a column on ai_spend so the daily-cap query and its primary key are
  // untouched. `source` is the call-site tag ('ai-trivia', 'summary', ...).
  () => {
    db.run(`CREATE TABLE ai_spend_source (
      day TEXT NOT NULL,
      source TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      calls INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, source)
    )`)
  },

  // migration 26: the per-user daily AI budget, persisted. It used to live only in a Map,
  // so every restart handed the whole chat a fresh 40 units — the one behaviour a spend
  // ceiling cannot have, since restarts are routine (deploys, crashes, Restart=always).
  // One row per (user, PT day); pruned weekly. `units` is weighted, not a call count —
  // a custom trivia round bills 10.
  () => {
    db.run(`CREATE TABLE user_ai_budget (
      user TEXT NOT NULL,
      day TEXT NOT NULL,
      units INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user, day)
    )`)
  },

  // migration 27: per-user event log (raids/subs/resubs/gift trains/announcements) — the
  // "everything a person does" memory, separate from chat_messages (which feeds regulars/
  // recall/pasta detection — an event row there would poison all three). one row per
  // train for a gift train (stream-events.ts collapses the re-renders; db.ts updates the
  // same row rather than inserting one per subgift).
  () => {
    db.run(`CREATE TABLE user_events (
      id INTEGER PRIMARY KEY,
      channel TEXT NOT NULL,
      login TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      months INTEGER,
      count INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    db.run(`CREATE INDEX idx_user_events_login ON user_events(login, created_at DESC)`)
    db.run(`CREATE INDEX idx_user_events_channel ON user_events(channel, created_at DESC)`)
  },

  // migration 28: what a chatter's badges say, per channel — the newest snapshot only
  // (sub months, gifted-subs tier, bits tier, roles), written when it changes, read by
  // the user context and the person-trivia dossier. no api call: it rides on every message.
  () => {
    db.run(`CREATE TABLE user_badges (
      username TEXT NOT NULL COLLATE NOCASE,
      channel TEXT NOT NULL COLLATE NOCASE,
      snapshot TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (username, channel)
    )`)
  },

  // migration 29: every per-user chat read is `LOWER(username) = ? AND channel = ? ORDER BY
  // created_at` — the old single-column index made sqlite sort the user's whole history
  // per lookup (a 100k-row chatter = ~180ms of sync stall on the reply path). the composite
  // serves those reads, the username-only counts, and the two chat-profile aggregates.
  () => {
    db.run(`DROP INDEX IF EXISTS idx_chat_username`)
    db.run(`CREATE INDEX idx_chat_user_channel_time ON chat_messages(LOWER(username), channel, created_at)`)
  },

  // migration 30: every cached followage was null — the token never had
  // moderator:read:followers, so each read 401'd and the null got stored as "not following".
  // drop them; the fetchers now skip unreadable channels and never cache an unreadable result.
  () => {
    db.run(`DELETE FROM channel_follows WHERE followed_at IS NULL`)
  },

  // migration 31: CLEARMSG/CLEARCHAT need to find the exact row to hard-delete. message_id
  // is twitch's per-message uuid, only known going forward — the 457k existing rows stay
  // NULL forever, so the index is partial (costs nothing on them, serves every new row).
  // deleted_by_mod flags an ask_queries row whose bot OUTPUT got clearmsg'd, so the quality
  // report can gate on "did a mod have to clean up after us" instead of nobody ever knowing.
  () => {
    db.run(`ALTER TABLE chat_messages ADD COLUMN message_id TEXT`)
    db.run(`CREATE INDEX idx_chat_msgid ON chat_messages(message_id) WHERE message_id IS NOT NULL`)
    db.run(`ALTER TABLE ask_queries ADD COLUMN deleted_by_mod INTEGER NOT NULL DEFAULT 0`)
  },
  // migration 32: the shirt-colour read for a broadcast (shirt.ts). keyed on the same
  // (channel, started_at) as stream_sessions so a restart mid-stream finds the existing
  // read instead of paying for another vision call, and the rows accumulate into the
  // history chat bets against.
  () => {
    db.run(`CREATE TABLE shirt_reads (
      channel TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      color TEXT NOT NULL,
      hex TEXT NOT NULL DEFAULT '',
      confidence REAL NOT NULL,
      captured_at INTEGER NOT NULL,
      PRIMARY KEY (channel, started_at)
    )`)
  },
  // migration 33: shirt_looks replaces shirt_reads — EVERY look at the cam is a row (shirt.ts).
  // shirt_reads kept one best-confidence row per broadcast, so a mid-stream change (the intro
  // robe -> the actual shirt) was invisible and the lock captured the robe for the whole
  // stream. rows are never pruned (~10 a broadcast). the colour family is derived at read time
  // (shirt-colour.ts), so it is deliberately not a column.
  () => {
    db.run(`CREATE TABLE shirt_looks (
      channel TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      captured_at INTEGER NOT NULL,
      color TEXT NOT NULL,
      garment TEXT NOT NULL DEFAULT '',
      hex TEXT NOT NULL DEFAULT '',
      confidence REAL NOT NULL,
      cam TEXT NOT NULL DEFAULT '',
      frame_hash TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (channel, captured_at)
    )`)
    db.run(`CREATE INDEX idx_shirt_looks_broadcast ON shirt_looks(channel, started_at)`)
    db.run(`INSERT INTO shirt_looks (channel, started_at, captured_at, color, hex, confidence)
            SELECT channel, started_at, captured_at, color, hex, confidence FROM shirt_reads`)
    db.run(`DROP TABLE IF EXISTS shirt_reads`)
  },
  // migration 34: web_search_spend — web searches bill per request ($10/1k), outside the
  // token ledger. one row per PT day; the chat search gate (ai-search-gate.ts) closes at
  // WEB_SEARCH_DAILY_CAP, and a cap that forgets on restart is not a cap.
  () => {
    db.run(`CREATE TABLE web_search_spend (
      day TEXT PRIMARY KEY,
      searches INTEGER NOT NULL DEFAULT 0
    )`)
  },
  // migration 35: panel_audit — every control-panel action, who did it, where. shown in
  // the panel so each mod sees what the others changed.
  () => {
    db.run(`CREATE TABLE panel_audit (
      id INTEGER PRIMARY KEY,
      ts INTEGER NOT NULL,
      login TEXT NOT NULL,
      channel TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT ''
    )`)
    db.run(`CREATE INDEX idx_panel_audit_channel ON panel_audit(channel, ts DESC)`)
  },
  // migration 36: ignored_users — a mod's "stop responding to X". unlike a directive mute
  // it survives restarts; expires_at NULL = until the stream ends (see ignore.ts).
  () => {
    db.run(`CREATE TABLE ignored_users (
      channel TEXT NOT NULL,
      login TEXT NOT NULL,
      by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      PRIMARY KEY (channel, login)
    )`)
  },
  // migration 37: strip "how they treat the bot" clauses from stored memos ("disputes memo
  // accuracy", "tests boundaries") — they came back as dunks. the writer filters new memos.
  () => {
    const rows = db.query('SELECT username, memo FROM user_memos').all() as { username: string; memo: string }[]
    const upd = db.prepare('UPDATE user_memos SET memo = ? WHERE username = ?')
    const del = db.prepare('DELETE FROM user_memos WHERE username = ?')
    for (const r of rows) {
      const clean = stripMetaTraits(r.memo)
      if (clean === r.memo) continue
      if (clean) upd.run(clean, r.username)
      else del.run(r.username)
    }
  },
  // migration 38: channel_controls — the write-through store behind every panel toggle that
  // used to be "until restart": mod pauses, trivia topic bans, the per-channel ai switch, the
  // new goals switch, the global ai-trivia override (channel='*'). one row per (channel, key);
  // NULL expires_at = until a mod lifts it. each owning module lazy-loads this the same way
  // ignore.ts lazy-loads ignored_users — no cross-module coupling, no second action path.
  () => {
    db.run(`CREATE TABLE channel_controls (
      channel TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      by TEXT NOT NULL,
      expires_at INTEGER,
      PRIMARY KEY (channel, key)
    )`)
  },
  // migration 39: panel_audit gets a source column ('panel' | 'chat') — a mod's plain-talk
  // "pause trivia" in chat used to act but leave no audit trail; now both doors log to the
  // same table. existing rows predate the chat path, so they backfill as 'panel'.
  () => {
    db.run(`ALTER TABLE panel_audit ADD COLUMN source TEXT NOT NULL DEFAULT 'panel'`)
  },
  // migration 40: trivia_games.flagged — a mod pressed "bad q" on a round. the flag is the
  // record the eval script reads back as a must-reject case, so a known-wrong question can
  // never quietly come back after a prompt or model change.
  () => {
    db.run(`ALTER TABLE trivia_games ADD COLUMN flagged INTEGER NOT NULL DEFAULT 0`)
    db.run(`ALTER TABLE trivia_games ADD COLUMN flagged_by TEXT`)
  },
  // migration 41: ignored_users.forever — a mod can pick "until lifted" over the default
  // "until the stream ends". existing rows backfill as stream-scoped.
  () => {
    db.run(`ALTER TABLE ignored_users ADD COLUMN forever INTEGER NOT NULL DEFAULT 0`)
  },
  // migration 42: forgotten_users — chatters who asked to be erased. remote (heatsync) log
  // rows by these names are dropped on arrival so a removal holds across both stores.
  () => {
    db.run(`CREATE TABLE IF NOT EXISTS forgotten_users (
      username TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
  },
  // migration 43: emote_optouts — chatters who asked not to be the target of emote bits
  // ("LICK wollip"). a wall aimed at them lands on whoever asked instead.
  () => {
    db.run(`CREATE TABLE IF NOT EXISTS emote_optouts (
      username TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
  },  // migration 44: ping_optouts — chatters who asked the bot not to @ them. their name goes
  // out bare and replies to them are not threaded (a twitch reply pings too).
  () => {
    db.run(`CREATE TABLE IF NOT EXISTS ping_optouts (
      username TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
  },
  // migration 45: notes about people carry their proof. source = the chatter's own line, filled
  // from the ask a note was drawn from where it is still held and does back it. a note or memo
  // without proof stays stored and unread. denied = they said it's wrong. disputed = so was the reply.
  () => {
    const add = (table: string, col: string, type: string) => {
      const has = (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col)
      if (!has) db.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`)
    }
    add('user_facts', 'source', 'TEXT')
    add('user_facts', 'denied', 'INTEGER NOT NULL DEFAULT 0')
    add('user_memos', 'grounded', 'INTEGER NOT NULL DEFAULT 0')
    add('ask_queries', 'disputed', 'INTEGER NOT NULL DEFAULT 0')
    const asks = db.prepare(`SELECT a.query FROM ask_queries a JOIN users u ON u.id = a.user_id
      WHERE LOWER(u.username) = LOWER(?) AND a.created_at BETWEEN datetime(?, '-30 seconds') AND datetime(?, '+5 seconds') ORDER BY a.id DESC`)
    for (const f of db.query('SELECT id, username, fact, created_at FROM user_facts').all() as { id: number; username: string; fact: string; created_at: string }[]) {
      if (isJunkNote(f.fact)) continue
      const hit = (asks.all(f.username, f.created_at, f.created_at) as { query: string }[]).find((a) => isGrounded(f.fact, a.query))
      if (hit) db.run('UPDATE user_facts SET source = ? WHERE id = ?', [hit.query.slice(0, 200), f.id])
    }
  },
  // migration 46: relays — "next time you see X tell them Y", kept until X next chats (relay.ts)
  () => {
    db.run(`CREATE TABLE IF NOT EXISTS relays (
      id INTEGER PRIMARY KEY,
      channel TEXT NOT NULL,
      sender TEXT NOT NULL,
      recipient TEXT NOT NULL,
      message TEXT NOT NULL,
      message_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      delivered_at TEXT,
      tries INTEGER NOT NULL DEFAULT 0
    )`)
    db.run('CREATE INDEX IF NOT EXISTS idx_relays_recipient ON relays(channel, recipient, delivered_at)')
  },
  // migration 47: relays.kind — 'tell' is quoted, 'do' ("give him a hug") is said as an act
  () => {
    const has = (db.query('PRAGMA table_info(relays)').all() as { name: string }[]).some((c) => c.name === 'kind')
    if (!has) db.run("ALTER TABLE relays ADD COLUMN kind TEXT NOT NULL DEFAULT 'tell'")
  },
]

function runMigrations() {
  db.run(`CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)`)
  const row = db.query('SELECT version FROM schema_version').get() as { version: number } | null
  let current = row?.version ?? -1

  if (current === -1 && !row) {
    db.run('INSERT INTO schema_version (version) VALUES (-1)')
  }

  for (let i = current + 1; i < migrations.length; i++) {
    log(`running migration ${i}...`)
    db.transaction(() => {
      migrations[i]()
      db.run('UPDATE schema_version SET version = ?', [i])
    })()
    current = i
  }

  if (current >= 0) log(`db schema at version ${current}`)
}

export function initDb(path?: string) {
  db = new Database(path ?? DB_PATH)
  db.run('PRAGMA journal_mode = WAL')
  db.run('PRAGMA synchronous = NORMAL')
  db.run('PRAGMA busy_timeout = 5000')
  db.run('PRAGMA foreign_keys = ON')
  runMigrations()
  prepareStatements()
  userIdCache.clear()
}

// stream sessions — feeds the deterministic next-stream predictor (schedule.ts).
// idempotent per (channel, started_at): re-polling the same live session just bumps last_seen.
export function recordStreamSession(channel: string, startedAt: number, lastSeen: number) {
  db.query(
    `INSERT INTO stream_sessions (channel, started_at, last_seen) VALUES (?, ?, ?)
     ON CONFLICT(channel, started_at) DO UPDATE SET last_seen = excluded.last_seen`,
  ).run(channel.toLowerCase(), startedAt, lastSeen)
}

export function getStreamSessions(channel: string, sinceMs = 0): { startedAt: number; lastSeenAt: number }[] {
  return db
    .query(
      'SELECT started_at AS startedAt, last_seen AS lastSeenAt FROM stream_sessions WHERE channel = ? AND started_at >= ? ORDER BY started_at',
    )
    .all(channel.toLowerCase(), sinceMs) as { startedAt: number; lastSeenAt: number }[]
}

// shirt looks — every look at the cam is a row (shirt.ts). the outfit, its changes and the
// per-broadcast colour are all DERIVED from these rows at read time; nothing here decides.
/** user_memos.grounded for a memo held to the current proof rule; 1 = the older, looser one */
export const MEMO_PROVEN = 2

export interface ShirtLook {
  startedAt: number
  capturedAt: number
  color: string
  garment: string
  hex: string
  confidence: number
  cam: string
  frameHash: string
}

const SHIRT_COLS = `started_at AS startedAt, captured_at AS capturedAt, color, garment, hex, confidence, cam, frame_hash AS frameHash`

export function recordShirtLook(channel: string, look: ShirtLook) {
  db.query(
    `INSERT INTO shirt_looks (channel, started_at, captured_at, color, garment, hex, confidence, cam, frame_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(channel.toLowerCase(), look.startedAt, look.capturedAt, look.color, look.garment, look.hex, look.confidence, look.cam, look.frameHash)
}

/** one broadcast's looks, oldest first. */
export function getShirtLooks(channel: string, startedAt: number): ShirtLook[] {
  return db
    .query(`SELECT ${SHIRT_COLS} FROM shirt_looks WHERE channel = ? AND started_at = ? ORDER BY captured_at`)
    .all(channel.toLowerCase(), startedAt) as ShirtLook[]
}

/** every look of the last N broadcasts, oldest first — the history the odds are built from. */
export function getRecentShirtLooks(channel: string, broadcasts = 20): ShirtLook[] {
  const ch = channel.toLowerCase()
  return db
    .query(
      `SELECT ${SHIRT_COLS} FROM shirt_looks
       WHERE channel = ? AND started_at IN (
         SELECT DISTINCT started_at FROM shirt_looks WHERE channel = ? ORDER BY started_at DESC LIMIT ?
       )
       ORDER BY started_at, captured_at`,
    )
    .all(ch, ch, broadcasts) as ShirtLook[]
}

/**
 * frame hashes of the last N broadcasts. a bot restarted between streams has no memory of
 * yesterday's thumbnail, and the CDN keeps serving it for minutes after go-live — these are
 * what stop that frame from being read as today's shirt.
 */
export function getSeenFrameHashes(channel: string, broadcasts = 2): string[] {
  const ch = channel.toLowerCase()
  return (db
    .query(
      `SELECT frame_hash AS h FROM shirt_looks
       WHERE channel = ? AND frame_hash != '' AND started_at IN (
         SELECT DISTINCT started_at FROM shirt_looks WHERE channel = ? ORDER BY started_at DESC LIMIT ?
       )`,
    )
    .all(ch, ch, broadcasts) as { h: string }[]).map((r) => r.h)
}

// channels with any logged stream history — the set a schedule ask can name
export function getScheduleChannels(): string[] {
  return (db.query('SELECT DISTINCT channel FROM stream_sessions').all() as { channel: string }[]).map((r) => r.channel)
}

// how long each table keeps rows, in days — the one source for the daily prune (index.ts)
// and the retention table in PRIVACY.md (privacy-policy.test.ts holds the two equal).
// chat older than this lives in heatsync's logs api, not here.
export const RETENTION_DAYS = {
  chat: 30,
  askQueries: 90,
  triviaGames: 180,
  summaries: 365,
  userEvents: 90,
  userFacts: 180,
  userMemos: 365,
  relays: 30,
  triviaBank: 90,
  aiSpend: 60,
  aiSpendSource: 60,
  userAiBudget: 7,
} as const
const PRUNE_CHUNK = 5000

// chunked + yielding: the first run after a retention cut removes hundreds of thousands of
// rows through the fts delete trigger, which must not stall the event loop in one go.
export async function pruneOldChats(days = 30, chunk = PRUNE_CHUNK): Promise<number> {
  let total = 0
  try {
    const cutoff = `-${days} days`
    for (;;) {
      const result = db.run(
        `DELETE FROM chat_messages WHERE id IN (
           SELECT id FROM chat_messages WHERE created_at < datetime('now', ?) LIMIT ?
         )`,
        [cutoff, chunk],
      )
      total += result.changes
      if (result.changes < chunk) break
      await new Promise<void>((r) => setTimeout(r, 0))
    }
    if (total > 0) log(`pruned ${total} chat messages older than ${days}d`)
  } catch (e) {
    log(`prune error: ${e}`)
  }
  return total
}

export function closeDb() {
  // flush pending writes before closing
  if (flushTimer) clearTimeout(flushTimer)
  flushWrites()
  db?.close()
}

// test-only — direct db access for backdating rows in tests
export function getDb(): Database {
  return db
}

// --- helpers ---

const UPSERT_THROTTLE = 60_000 // skip last_seen update if <60s since last

export function getOrCreateUser(username: string): number {
  const lower = username.toLowerCase()
  const cached = userIdCache.get(lower)
  const now = Date.now()
  if (cached !== undefined) {
    // LRU refresh: re-insert so Map iteration order reflects recency — eviction below
    // drops the first key, which without this was insertion order (a day-1 hot chatter
    // could be evicted while a 5-minute-old lurker survived).
    userIdCache.delete(lower)
    userIdCache.set(lower, cached)
    // throttle last_seen upsert — skip if recently updated
    if (now - cached.lastUpsert < UPSERT_THROTTLE) return cached.id
    stmts.upsertUser.run(lower)
    cached.lastUpsert = now
    return cached.id
  }
  stmts.upsertUser.run(lower)
  const row = stmts.selectUserId.get(lower) as { id: number }
  if (userIdCache.size >= USER_CACHE_MAX) {
    // evict oldest entry
    const first = userIdCache.keys().next().value!
    userIdCache.delete(first)
  }
  userIdCache.set(lower, { id: row.id, lastUpsert: now })
  return row.id
}

export function logCommand(
  ctx: { user?: string; channel?: string },
  cmdType: CmdType,
  query?: string,
  matchName?: string,
  tier?: string,
) {
  const userId = ctx.user ? getOrCreateUser(ctx.user) : null
  writeQueue.push({
    type: 'command',
    userId,
    channel: ctx.channel ?? null,
    cmdType,
    query: query ?? null,
    matchName: matchName ?? null,
    tier: tier ?? null,
  })
  if (userId) writeQueue.push({ type: 'incr_commands', userId })
  scheduleFlush()
}

export function logChat(channel: string, username: string, message: string, messageId?: string) {
  writeQueue.push({ type: 'chat', channel, username: username.toLowerCase(), message, messageId: messageId ?? null })
  scheduleFlush()
}

// CLEARMSG: a mod deleted one line. What they remove must vanish from sqlite too, or every
// recall/pasta/voice/person-trivia read path keeps surfacing content the streamer just
// pulled. Purges the writeQueue FIRST — the 100ms debounced flush means a fresh message can
// still be sitting there, un-flushed, when the clearmsg for it arrives. Returns rows removed
// (queue + db) so a caller can log "found nothing to delete" instead of assuming success.
export function deleteChatMessage(channel: string, messageId: string | undefined, fallback: { login: string; text: string }): number {
  const login = fallback.login.toLowerCase()
  let queueRemoved = 0
  for (let i = writeQueue.length - 1; i >= 0; i--) {
    const op = writeQueue[i]
    if (op.type !== 'chat' || op.channel !== channel) continue
    const match = messageId ? op.messageId === messageId : op.username === login && op.message === fallback.text
    if (!match) continue
    writeQueue.splice(i, 1)
    queueRemoved++
  }
  // count-then-delete, not delete-then-read-.changes: the chat_fts delete trigger does
  // several shadow-table writes per row, and sqlite3_changes() counts THOSE too (verified:
  // a single-row delete here reports changes=7) — .changes on this table is meaningless.
  try {
    let changes = 0
    if (messageId) {
      const before = (db.query('SELECT COUNT(*) as n FROM chat_messages WHERE channel = ? AND message_id = ?').get(channel, messageId) as { n: number }).n
      if (before > 0) {
        db.run('DELETE FROM chat_messages WHERE channel = ? AND message_id = ?', [channel, messageId])
        changes = before
      }
    }
    if (changes === 0) {
      const sql = `chat_messages WHERE channel = ? AND LOWER(username) = ? AND message = ? AND created_at >= datetime('now', '-24 hours')`
      const before = (db.query(`SELECT COUNT(*) as n FROM ${sql}`).get(channel, login, fallback.text) as { n: number }).n
      if (before > 0) {
        db.run(`DELETE FROM ${sql}`, [channel, login, fallback.text])
        changes = before
      }
    }
    return changes + queueRemoved
  } catch (e) {
    log(`delete chat message error: ${e}`)
    return queueRemoved
  }
}

// CLEARCHAT with a target user: a timeout/ban, or a mod's "clear this person's chat" — twitch
// sends the same event for both, only sinceMs tells them apart (a ban carries no window, it's
// everything). Same writeQueue-first purge as deleteChatMessage, for the same reason.
export function deleteUserChat(channel: string, login: string, sinceMs: number | null): number {
  const lower = login.toLowerCase()
  let queueRemoved = 0
  for (let i = writeQueue.length - 1; i >= 0; i--) {
    const op = writeQueue[i]
    if (op.type !== 'chat' || op.channel !== channel || op.username !== lower) continue
    writeQueue.splice(i, 1)
    queueRemoved++
  }
  // same count-then-delete reasoning as deleteChatMessage — the fts trigger poisons .changes
  try {
    const cond = sinceMs !== null ? `AND created_at >= datetime(?/1000, 'unixepoch')` : ''
    const params: (string | number)[] = sinceMs !== null ? [channel, lower, sinceMs] : [channel, lower]
    const before = (db.query(`SELECT COUNT(*) as n FROM chat_messages WHERE channel = ? AND LOWER(username) = ? ${cond}`).get(...params) as { n: number }).n
    if (before > 0) db.run(`DELETE FROM chat_messages WHERE channel = ? AND LOWER(username) = ? ${cond}`, params)
    return before + queueRemoved
  } catch (e) {
    log(`delete user chat error: ${e}`)
    return queueRemoved
  }
}

// a mod deleted the BOT's own reply — flag the ask_queries row so quality-report can surface
// "chat had to clean up after us" as a regression signal, never silently. `ask` logging is
// itself queued (logAsk), so flush first or the UPDATE can miss a row that landed a moment ago.
export function markResponseDeleted(channel: string, text: string): boolean {
  try {
    flushWrites()
    const result = db.run(
      `UPDATE ask_queries SET deleted_by_mod = 1 WHERE id = (
        SELECT id FROM ask_queries WHERE channel = ? AND response = ?
        AND created_at >= datetime('now', '-24 hours') ORDER BY id DESC LIMIT 1
      )`,
      [channel, text],
    )
    return result.changes > 0
  } catch (e) {
    log(`mark response deleted error: ${e}`)
    return false
  }
}

// same bot-reply deletion, but for the channel_recent_responses variety memory — otherwise a
// clearmsg'd line keeps blocking itself from being said again via the anti-repeat check.
export function deleteRecentResponse(channel: string, text: string): number {
  try {
    return db.run('DELETE FROM channel_recent_responses WHERE channel = ? AND response = ?', [channel.toLowerCase(), text]).changes
  } catch (e) {
    log(`delete recent response error: ${e}`)
    return 0
  }
}

// Has this name ever chatted in this channel? Source of truth for "real user"
// when anchoring @mentions the model emits — covers chatters older than the
// recent-chat window the model sees. Positive-only cache: a real user stays
// real, so we never re-query confirmed names; misses re-query (cheap, indexed).
const chattedCache = new Set<string>()
export function userHasChatted(username: string, channel: string): boolean {
  const lc = username.toLowerCase()
  const key = `${channel}\x00${lc}`
  if (chattedCache.has(key)) return true
  if (!stmts.hasChatted.get(lc, channel)) return false
  if (chattedCache.size > 5000) chattedCache.clear()
  chattedCache.add(key)
  return true
}

// Has this name chatted in this channel inside the window? Unlike userHasChatted this is
// time-bounded and deliberately uncached — it answers "is this someone in chat RIGHT NOW",
// which is what separates a bare handle used as a trivia topic from a same-spelled word.
export function userChattedSince(username: string, channel: string, sinceExpr = '-6 hours'): boolean {
  return !!stmts.chattedSince.get(username.toLowerCase(), channel, sinceExpr)
}

export interface UserStats {
  username: string
  total_commands: number
  ask_count: number
  trivia_wins: number
  trivia_points: number
  trivia_attempts: number
  trivia_streak: number
  trivia_best_streak: number
  trivia_fastest_ms: number | null
  first_seen: string
  favorite_item: string | null
  chat_messages: number
}

export function getUserStats(username: string, channel?: string): UserStats | null {
  const user = stmts.selectUser.get(username.toLowerCase()) as (UserStats & { id: number }) | null
  if (!user) return null

  const fav = stmts.selectUserFav.get(user.id) as { match_name: string; cnt: number } | null

  let chatMessages = 0
  if (channel) {
    const row = db.query(
      'SELECT COUNT(*) as cnt FROM chat_messages WHERE LOWER(username) = ? AND channel = ?',
    ).get(username.toLowerCase(), channel) as { cnt: number }
    chatMessages = row.cnt
  } else {
    const row = db.query(
      'SELECT COUNT(*) as cnt FROM chat_messages WHERE LOWER(username) = ?',
    ).get(username.toLowerCase()) as { cnt: number }
    chatMessages = row.cnt
  }

  return {
    username: user.username,
    total_commands: user.total_commands,
    ask_count: user.ask_count ?? 0,
    trivia_wins: user.trivia_wins,
    trivia_points: user.trivia_points ?? 0,
    trivia_attempts: user.trivia_attempts,
    trivia_streak: user.trivia_streak,
    trivia_best_streak: user.trivia_best_streak,
    trivia_fastest_ms: user.trivia_fastest_ms,
    first_seen: user.first_seen,
    favorite_item: fav?.match_name ?? null,
    chat_messages: chatMessages,
  }
}

export function formatAccountAge(isoDate: string): string {
  const ms = Date.now() - new Date(isoDate).getTime()
  if (isNaN(ms) || ms < 0) return 'unknown'
  const days = Math.floor(ms / 86_400_000)
  if (days < 30) return `${days}d old`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months}mo old`
  const years = Math.floor(months / 12)
  const rem = months % 12
  return rem > 0 ? `${years}y${rem}mo old` : `${years}y old`
}

export function getChannelLeaderboard(channel: string, limit = 5): { username: string; total_commands: number }[] {
  return stmts.channelLeaderboard.all(channel, limit) as { username: string; total_commands: number }[]
}


// trivia helpers
export function createTriviaGame(
  channel: string,
  questionType: number,
  questionText: string,
  correctAnswer: string,
): number {
  stmts.insertTriviaGame.run(channel, questionType, questionText, correctAnswer)
  return (stmts.lastInsertId.get() as { id: number }).id
}

export function recordTriviaAnswer(
  gameId: number,
  userId: number,
  answerText: string,
  isCorrect: boolean,
  answerTimeMs: number,
) {
  stmts.insertTriviaAnswer.run(gameId, userId, answerText, isCorrect ? 1 : 0, answerTimeMs)
}

// a round whose question never reached chat (automod held it) — remove it outright so it
// doesn't read back as a dead 0-player round. answers go first (foreign key).
export function deleteTriviaGame(gameId: number) {
  db.query('DELETE FROM trivia_answers WHERE game_id = ?').run(gameId)
  db.query('DELETE FROM trivia_games WHERE id = ?').run(gameId)
}

export interface RecentTriviaGame { id: number; question: string; answer: string; flagged: boolean }

// the channel's latest AI-written rounds (question_type 21), newest first. answers are
// included on purpose — callers must exclude the live round themselves (control.snapshot).
export function recentAiTriviaGames(channel: string, limit: number): RecentTriviaGame[] {
  const rows = db.query(
    `SELECT id, question_text, correct_answer, flagged FROM trivia_games
     WHERE channel = ? AND question_type = 21 ORDER BY id DESC LIMIT ?`,
  ).all(channel, limit) as { id: number; question_text: string; correct_answer: string; flagged: number }[]
  return rows.map((r) => ({ id: r.id, question: r.question_text, answer: r.correct_answer, flagged: r.flagged === 1 }))
}

// is `gameId` one of this channel's last `within` rounds (any type)? the panel may only
// act on what it was shown.
export function isRecentTriviaGame(channel: string, gameId: number, within: number): boolean {
  const rows = db.query('SELECT id FROM trivia_games WHERE channel = ? ORDER BY id DESC LIMIT ?').all(channel, within) as { id: number }[]
  return rows.some((r) => r.id === gameId)
}

const normBank = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * Mark a round as a bad question and purge its twin from the bank: every banked row (any
 * topic shelf) whose normalized question OR answer matches, so the same wrong fact can't be
 * served back under a different topic key. One transaction — flag and purge land together.
 * Returns the purged count, or null when the game doesn't exist in this channel.
 */
export function flagTriviaGame(gameId: number, by: string, channel: string): number | null {
  return db.transaction(() => {
    const g = db.query('SELECT question_text, correct_answer FROM trivia_games WHERE id = ? AND channel = ?')
      .get(gameId, channel) as { question_text: string; correct_answer: string } | null
    if (!g) return null
    db.query('UPDATE trivia_games SET flagged = 1, flagged_by = ? WHERE id = ?').run(by, gameId)
    const nq = normBank(g.question_text)
    const na = normBank(g.correct_answer)
    const rows = db.query('SELECT id, question, answer FROM trivia_bank').all() as { id: number; question: string; answer: string }[]
    const del = db.prepare('DELETE FROM trivia_bank WHERE id = ?')
    let n = 0
    for (const r of rows) {
      if ((nq && normBank(r.question) === nq) || (na && normBank(r.answer) === na)) {
        del.run(r.id)
        n++
      }
    }
    return n
  })()
}

export function recordTriviaWin(gameId: number, userId: number, answerTimeMs: number, participantCount: number, points = 0) {
  // one transaction: a failure between the two writes would otherwise leave the game row
  // showing a winner while the user's aggregate wins/points/streak silently never update.
  db.transaction(() => {
    stmts.updateTriviaWin.run(userId, answerTimeMs, participantCount, points, gameId)
    stmts.updateTriviaUserWin.run(points, answerTimeMs, answerTimeMs, answerTimeMs, userId)
  })()
}

/**
 * Persist how many people tried a round that nobody won.
 *
 * participant_count was only ever written by recordTriviaWin, so every unwon round read
 * back as "0 players" no matter how many had guessed — rounds with ten recorded answers
 * all showed zero. That makes the losses, which are exactly the rounds worth studying,
 * unreadable.
 */
export function recordTriviaEnd(gameId: number, participantCount: number) {
  db.query('UPDATE trivia_games SET participant_count = ? WHERE id = ? AND winner_id IS NULL')
    .run(participantCount, gameId)
}

export function recordTriviaAttempt(userId: number) {
  stmts.incrTriviaAttempt.run(userId)
}

export function resetTriviaStreak(userId: number) {
  stmts.resetTriviaStreak.run(userId)
}

export function getTriviaLeaderboard(channel: string, limit = 5): { username: string; points: number; trivia_wins: number }[] {
  return stmts.triviaLeaderboard.all(channel, limit) as { username: string; points: number; trivia_wins: number }[]
}

// the most recent finished trivia round in a channel + who won it (null if it timed out
// with no winner). lets "who won the trivia?" be answered from real data instead of the
// AI inventing a winner. returns null if the channel has never run a round.
export function getLastTriviaResult(channel: string): { question: string; answer: string; winner: string | null } | null {
  const row = db.query(
    `SELECT g.question_text AS question, g.correct_answer AS answer, u.username AS winner
     FROM trivia_games g LEFT JOIN users u ON u.id = g.winner_id
     WHERE g.channel = ? ORDER BY g.id DESC LIMIT 1`,
  ).get(channel) as { question: string; answer: string; winner: string | null } | undefined
  return row ? { question: row.question, answer: row.answer, winner: row.winner ?? null } : null
}

export function getTriviaStreak(userId: number): number {
  const row = db.query('SELECT trivia_streak FROM users WHERE id = ?').get(userId) as { trivia_streak: number } | undefined
  return row?.trivia_streak ?? 0
}

export function getTriviaWins(userId: number): number {
  const row = db.query('SELECT trivia_wins FROM users WHERE id = ?').get(userId) as { trivia_wins: number } | undefined
  return row?.trivia_wins ?? 0
}

// per-question-type solve stats for adaptive difficulty weighting.
// returns rows for question types seen in this channel in the last 30 days.
export function getTriviaTypeStats(channel: string): { question_type: number; games: number; wins: number }[] {
  return db.query(
    `SELECT question_type,
            COUNT(*) as games,
            SUM(CASE WHEN winner_id IS NOT NULL THEN 1 ELSE 0 END) as wins
       FROM trivia_games
      WHERE channel = ? AND started_at > datetime('now', '-30 days')
      GROUP BY question_type`,
  ).all(channel) as { question_type: number; games: number; wins: number }[]
}

// channel chat style profile
export function getChannelMessages(channel: string, limit = 5000): string[] {
  const rows = stmts.channelMessages.all(channel, limit) as { message: string }[]
  return rows.map((r) => r.message)
}

// most recent N messages per channel — used to hydrate the in-memory chatbuf on startup
// so the bot has short-term recall immediately after restart instead of waiting for new traffic.
export function getRecentChannelChat(channel: string, limit: number): { username: string; message: string; created_at: string }[] {
  const rows = db.query(
    `SELECT username, message, created_at FROM chat_messages
     WHERE channel = ? ORDER BY id DESC LIMIT ?`,
  ).all(channel, limit) as { username: string; message: string; created_at: string }[]
  return rows.reverse()
}

// Find spammed/repeated long messages in a time window — copypastas, memes, bits.
// Surfaces "what was that thing chat was spamming yesterday" without needing FTS keywords.
export function findRepeatedMessages(channel: string, sinceExpr: string | null, minRepeats = 3, minLen = 80, limit = 5): { message: string; count: number; created_at: string }[] {
  const sql = sinceExpr === null
    ? `SELECT message, COUNT(*) as count, MAX(created_at) as created_at FROM chat_messages
       WHERE channel = ? AND LENGTH(message) >= ?
       GROUP BY message HAVING COUNT(*) >= ?
       ORDER BY count DESC, created_at DESC LIMIT ?`
    : `SELECT message, COUNT(*) as count, MAX(created_at) as created_at FROM chat_messages
       WHERE channel = ? AND LENGTH(message) >= ? AND created_at >= date('now', ?)
       GROUP BY message HAVING COUNT(*) >= ?
       ORDER BY count DESC, created_at DESC LIMIT ?`
  const stmt = db.query(sql)
  const args = sinceExpr === null
    ? [channel, minLen, minRepeats, limit]
    : [channel, minLen, sinceExpr, minRepeats, limit]
  return stmt.all(...args) as { message: string; count: number; created_at: string }[]
}

// chat messages for a channel within a time window (full DB, not just in-memory buffer)
// sinceExpr: SQLite date modifier like '-0 days' (today), '-7 days', '-30 days', or null for all time
export function getChannelMessagesSince(channel: string, sinceExpr: string | null): string[] {
  if (sinceExpr === null) {
    const rows = db.query(
      `SELECT message FROM chat_messages WHERE channel = ? ORDER BY created_at DESC LIMIT 10000`,
    ).all(channel) as { message: string }[]
    return rows.map((r) => r.message).reverse()
  }
  const rows = db.query(
    `SELECT message FROM chat_messages WHERE channel = ? AND created_at >= date('now', ?) ORDER BY created_at ASC`,
  ).all(channel, sinceExpr) as { message: string }[]
  return rows.map((r) => r.message)
}

// people's lines from the last `days` days, oldest first, minus the `exclude` logins (this bot,
// command bots) — the emote glossary learns how chat uses an emote, not how a bot does.
export function getChatterLines(channel: string, days: number, exclude: Iterable<string>): string[] {
  const skip = [...new Set([...exclude].map((u) => u.toLowerCase()).filter(Boolean))]
  const notIn = skip.length ? ` AND username NOT IN (${skip.map(() => '?').join(',')})` : ''
  const rows = db.query(
    `SELECT message FROM chat_messages WHERE channel = ? AND created_at >= datetime('now', ?)${notIn} ORDER BY created_at ASC`,
  ).all(channel, `-${Math.max(1, Math.floor(days))} days`, ...skip) as { message: string }[]
  return rows.map((r) => r.message)
}

// per-user chat messages within a time window
export function getUserMessagesSince(username: string, channel: string, sinceExpr: string | null, limit = 5000): string[] {
  if (sinceExpr === null) {
    const rows = db.query(
      `SELECT message FROM chat_messages WHERE LOWER(username) = ? AND channel = ? ORDER BY created_at ASC LIMIT ?`,
    ).all(username.toLowerCase(), channel, limit) as { message: string }[]
    return rows.map((r) => r.message)
  }
  const rows = db.query(
    `SELECT message FROM chat_messages WHERE LOWER(username) = ? AND channel = ? AND created_at >= date('now', ?) ORDER BY created_at ASC LIMIT ?`,
  ).all(username.toLowerCase(), channel, sinceExpr, limit) as { message: string }[]
  return rows.map((r) => r.message)
}

// count how many of a user's messages contain a word/phrase within a time window
export function countUserWordUsage(username: string, channel: string, word: string, sinceExpr: string | null): number {
  const escaped = word.replace(/[\\%_]/g, (c) => '\\' + c)
  const pattern = `%${escaped}%`
  if (sinceExpr === null) {
    const row = db.query(
      `SELECT COUNT(*) as cnt FROM chat_messages WHERE LOWER(username) = ? AND channel = ? AND message LIKE ? ESCAPE '\\' COLLATE NOCASE`,
    ).get(username.toLowerCase(), channel, pattern) as { cnt: number }
    return row.cnt
  }
  const row = db.query(
    `SELECT COUNT(*) as cnt FROM chat_messages WHERE LOWER(username) = ? AND channel = ? AND created_at >= date('now', ?) AND message LIKE ? ESCAPE '\\' COLLATE NOCASE`,
  ).get(username.toLowerCase(), channel, sinceExpr, pattern) as { cnt: number }
  return row.cnt
}

// count total messages for a user within a time window
export function countUserMessages(username: string, channel: string, sinceExpr: string | null): number {
  if (sinceExpr === null) {
    const row = db.query(
      `SELECT COUNT(*) as cnt FROM chat_messages WHERE LOWER(username) = ? AND channel = ?`,
    ).get(username.toLowerCase(), channel) as { cnt: number }
    return row.cnt
  }
  const row = db.query(
    `SELECT COUNT(*) as cnt FROM chat_messages WHERE LOWER(username) = ? AND channel = ? AND created_at >= date('now', ?)`,
  ).get(username.toLowerCase(), channel, sinceExpr) as { cnt: number }
  return row.cnt
}

// per-user chat messages
export function getUserMessages(username: string, channel: string, limit = 500): string[] {
  const rows = stmts.userMessages.all(username.toLowerCase(), channel, limit) as { message: string }[]
  return rows.map((r) => r.message)
}

// per-user chat messages with timestamps (for chat recall context)
export function getUserMessagesDetailed(username: string, channel: string, limit = 15): FTSResult[] {
  return stmts.userMessagesDetailed.all(username.toLowerCase(), channel, limit) as FTSResult[]
}

// the local horizon: oldest chat row we still hold for a channel ('YYYY-MM-DD HH:MM:SS' UTC)
export function getOldestChatTs(channel: string): string | null {
  const r = db.query('SELECT MIN(created_at) AS t FROM chat_messages WHERE channel = ?').get(channel) as { t: string | null } | null
  return r?.t ?? null
}

// per-user oldest messages (for "earliest/first message" queries)
export function getUserMessagesOldest(username: string, channel: string, limit = 10): FTSResult[] {
  return db.query(
    'SELECT username, message, created_at FROM chat_messages WHERE LOWER(username) = ? AND channel = ? ORDER BY created_at ASC LIMIT ?',
  ).all(username.toLowerCase(), channel, limit) as FTSResult[]
}

/** chat between two instants ('YYYY-MM-DD HH:MM:SS' utc, inclusive), oldest first, optionally one chatter's */
export function getChatBetween(channel: string, from: string, to: string, limit = 5000, username?: string): FTSResult[] {
  return username
    ? db.query('SELECT username, message, created_at FROM chat_messages WHERE LOWER(username) = ? AND channel = ? AND created_at BETWEEN ? AND ? ORDER BY created_at ASC LIMIT ?').all(username.toLowerCase(), channel, from, to, limit) as FTSResult[]
    : db.query('SELECT username, message, created_at FROM chat_messages WHERE channel = ? AND created_at BETWEEN ? AND ? ORDER BY created_at ASC LIMIT ?').all(channel, from, to, limit) as FTSResult[]
}

// a random sample of the retained chat, optionally one chatter's — the local fallback for a
// random-quote draw when heatsync can't answer. ORDER BY RANDOM() scans the window, which is
// fine for a once-per-ask fallback over a 30-day table.
export function getRandomChatLines(channel: string, limit = 200, username?: string): FTSResult[] {
  return username
    ? db.query('SELECT username, message, created_at FROM chat_messages WHERE LOWER(username) = ? AND channel = ? ORDER BY RANDOM() LIMIT ?').all(username.toLowerCase(), channel, limit) as FTSResult[]
    : db.query('SELECT username, message, created_at FROM chat_messages WHERE channel = ? ORDER BY RANDOM() LIMIT ?').all(channel, limit) as FTSResult[]
}

// user's top looked-up items. minCount drops items looked up fewer times than that —
// rows come back count-desc, so the survivors are still the top ones.
export function getUserTopItems(username: string, limit = 5, minCount = FAV_MIN_LOOKUPS): string[] {
  const lower = username.toLowerCase()
  const rows = stmts.userTopItems.all(lower, limit) as { match_name: string; cnt: number }[]
  return rows.filter((r) => r.cnt >= minCount).map((r) => r.match_name)
}

// channel regulars (by message count)
export function getChannelRegulars(channel: string, limit = 20): { username: string; msgs: number }[] {
  return stmts.channelRegulars.all(channel, limit) as { username: string; msgs: number }[]
}

// ai ask logging
export function logAsk(
  ctx: { user?: string; channel?: string },
  query: string,
  response: string | null,
  tokensUsed?: number,
  latencyMs?: number,
  contextSummary?: string,
) {
  const userId = ctx.user ? getOrCreateUser(ctx.user) : null
  writeQueue.push({
    type: 'ask',
    userId,
    channel: ctx.channel ?? null,
    query,
    contextSummary: contextSummary ?? null,
    response,
    tokens: tokensUsed ?? null,
    latency: latencyMs ?? null,
  })
  if (userId) writeQueue.push({ type: 'incr_asks', userId })
  scheduleFlush()
}

// a real ask that was attempted and got NO reply — retries exhausted, sanitizer blocked
// every attempt, deadline hit, circuit breaker open, an exception, etc. `reason` is a
// short machine-readable tag (e.g. 'sanitizer_blocked', 'deadline', 'timeout') so a triage
// pass can group and count failure modes instead of finding out about them from a viewer.
// deliberately NOT called for no-op paths (low-value message content, AI disabled/not
// opted into this channel, ambient/passive chatter) — see ai.ts call sites for the cutline.
export function logAskMiss(
  ctx: { user?: string; channel?: string },
  query: string,
  reason: string,
) {
  const userId = ctx.user ? getOrCreateUser(ctx.user) : null
  writeQueue.push({
    type: 'ask_miss',
    userId,
    channel: ctx.channel ?? null,
    query,
    reason,
  })
  scheduleFlush()
}

// alias helpers
export function addAlias(alias: string, target: string, addedBy?: string) {
  stmts.insertAlias.run(alias.toLowerCase(), target, addedBy ?? null)
}

export function removeAlias(alias: string): boolean {
  const result = stmts.deleteAlias.run(alias.toLowerCase())
  return result.changes > 0
}

export function getAllAliases(): { alias: string; target: string; added_by: string | null }[] {
  return stmts.selectAliases.all() as {
    alias: string
    target: string
    added_by: string | null
  }[]
}

// --- chat summary helpers ---

export function logSummary(channel: string, sessionId: number, summary: string, msgCount: number) {
  writeQueue.push({ type: 'summary', channel, sessionId, summary, msgCount })
  scheduleFlush()
}

export interface SummaryRow { summary: string; created_at: string }

export function getLatestSummaries(channel: string, limit = 5): SummaryRow[] {
  return stmts.latestSummaries.all(channel, limit) as SummaryRow[]
}

export function getSessionSummaries(channel: string, sessionId: number): SummaryRow[] {
  return stmts.sessionSummaries.all(channel, sessionId) as SummaryRow[]
}

export function getMaxSessionId(channel: string): number {
  const row = stmts.maxSessionId.get(channel) as { max_id: number | null } | null
  return row?.max_id ?? 0
}

export function forgetUser(username: string): void {
  db.run('INSERT OR IGNORE INTO forgotten_users (username) VALUES (?)', [username.toLowerCase()])
}

export function unforgetUser(username: string): void {
  db.run('DELETE FROM forgotten_users WHERE username = ?', [username.toLowerCase()])
}

export function isForgotten(username: string): boolean {
  return !!db.query('SELECT 1 FROM forgotten_users WHERE username = ?').get(username.toLowerCase())
}

export function setEmoteOptOut(username: string, out: boolean): void {
  if (out) db.run('INSERT OR IGNORE INTO emote_optouts (username) VALUES (?)', [username.toLowerCase()])
  else db.run('DELETE FROM emote_optouts WHERE username = ?', [username.toLowerCase()])
}

export function isEmoteOptedOut(username: string): boolean {
  try {
    return !!db.query('SELECT 1 FROM emote_optouts WHERE username = ?').get(username.toLowerCase().replace(/^@/, ''))
  } catch { return false }
}

/** which of `names` opted out of emote bits — one query for a whole ask's words */
export function emoteOptedOutAmong(names: string[]): string[] {
  const keys = [...new Set(names.map((n) => n.toLowerCase().replace(/^@/, '')))].slice(0, 50)
  if (keys.length === 0) return []
  try {
    return (db.query(`SELECT username FROM emote_optouts WHERE username IN (${keys.map(() => '?').join(',')})`).all(...keys) as { username: string }[]).map((r) => r.username)
  } catch { return [] }
}

export function setPingOptOut(username: string, out: boolean): void {
  if (out) db.run('INSERT OR IGNORE INTO ping_optouts (username) VALUES (?)', [username.toLowerCase()])
  else db.run('DELETE FROM ping_optouts WHERE username = ?', [username.toLowerCase()])
}

/** which of `names` asked not to be pinged — one query for a whole outgoing line */
export function pingOptedOutAmong(names: string[]): string[] {
  const keys = [...new Set(names.map((n) => n.toLowerCase().replace(/^@/, '')))].slice(0, 50)
  if (keys.length === 0) return []
  try {
    return (db.query(`SELECT username FROM ping_optouts WHERE username IN (${keys.map(() => '?').join(',')})`).all(...keys) as { username: string }[]).map((r) => r.username)
  } catch { return [] }
}

export interface FTSResult { username: string; message: string; created_at: string }

export function searchChatFTS(channel: string, query: string, limit = 10, username?: string): FTSResult[] {
  try {
    if (username) {
      return stmts.searchFTSByUser.all(query, channel, username.toLowerCase(), limit) as FTSResult[]
    }
    return stmts.searchFTS.all(query, channel, limit) as FTSResult[]
  } catch {
    return []
  }
}

export interface PastaRow { message: string; reps: number }

/** copypasta candidates for a keyword query — repeated, long, ad-free. See searchPastaFTS. */
export function searchPastaFTS(channel: string, query: string, minLen = 180, minReps = 2, limit = 12): PastaRow[] {
  try {
    return stmts.searchPastaFTS.all(query, channel, minLen, minReps, limit) as PastaRow[]
  } catch {
    return []
  }
}

export interface TermFootprint { msgs: number; users: number; firstSeen: string | null }

/** how often, by how many people, and since when this channel has said something. See termFootprint. */
export function chatTermFootprint(channel: string, ftsQuery: string): TermFootprint {
  try {
    const r = stmts.termFootprint.get(ftsQuery, channel) as { msgs: number; users: number; first_seen: string | null } | null
    return { msgs: r?.msgs ?? 0, users: r?.users ?? 0, firstSeen: r?.first_seen ?? null }
  } catch {
    return { msgs: 0, users: 0, firstSeen: null }
  }
}

// recent AI interactions for a user
export interface AskRow { query: string; response: string | null; created_at: string }

export function getRecentAsks(username: string, limit = 5): AskRow[] {
  const user = stmts.selectUser.get(username.toLowerCase()) as { id: number } | null
  if (!user) return []
  return stmts.recentAsks.all(user.id, limit) as AskRow[]
}

// search prior AI exchanges by topic (FTS)
export interface AskFTSResult { username: string; query: string; response: string | null; created_at: string }

export function searchAskFTS(channel: string, ftsQuery: string, limit = 5): AskFTSResult[] {
  try {
    return stmts.searchAskFTS.all(ftsQuery, channel, limit) as AskFTSResult[]
  } catch {
    return []
  }
}

// --- user memo helpers ---

export interface MemoRow { memo: string; ask_count_at: number; grounded: number }

export function getUserMemo(username: string): MemoRow | null {
  const row = stmts.selectMemo.get(username.toLowerCase()) as MemoRow | null
  return row?.memo ? row : null
}

/** the ask count the memo was last written at, also when nothing could be backed and it is empty */
export function getMemoAskCount(username: string): number | null {
  return (stmts.selectMemo.get(username.toLowerCase()) as MemoRow | null)?.ask_count_at ?? null
}

export function upsertUserMemo(username: string, memo: string, askCount: number) {
  stmts.upsertMemo.run(username.toLowerCase(), memo, askCount)
}

export function getAsksForMemo(username: string, limit = 15): { query: string; response: string }[] {
  const user = stmts.selectUser.get(username.toLowerCase()) as { id: number } | null
  if (!user) return []
  return stmts.recentAsksForMemo.all(user.id, limit) as { query: string; response: string }[]
}

export function getUserAskCount(username: string): number {
  const user = stmts.selectUser.get(username.toLowerCase()) as { ask_count: number } | null
  return user?.ask_count ?? 0
}

export function getBotStats(): { totalUsers: number; totalCommands: number; totalAsks: number; todayCommands: number; todayAsks: number; uniqueToday: number } {
  const totals = db.query(
    `SELECT COUNT(*) as users, SUM(total_commands) as cmds, SUM(ask_count) as asks FROM users`,
  ).get() as { users: number; cmds: number; asks: number }
  const today = db.query(
    `SELECT COUNT(*) as cmds FROM commands WHERE created_at >= date('now')`,
  ).get() as { cmds: number }
  const todayAsks = db.query(
    `SELECT COUNT(*) as asks FROM ask_queries WHERE created_at >= date('now')`,
  ).get() as { asks: number }
  const uniqueToday = db.query(
    `SELECT COUNT(DISTINCT user_id) as users FROM commands WHERE created_at >= date('now')`,
  ).get() as { users: number }
  return {
    totalUsers: totals.users ?? 0,
    totalCommands: totals.cmds ?? 0,
    totalAsks: totals.asks ?? 0,
    todayCommands: today.cmds ?? 0,
    todayAsks: todayAsks.asks ?? 0,
    uniqueToday: uniqueToday.users ?? 0,
  }
}

// --- user facts helpers ---

/** source = the chatter's own line the note came from. a note without one is kept but never read back */
export function insertUserFact(username: string, fact: string, source: string | null = null): void {
  writeQueue.push({ type: 'user_fact', username: username.toLowerCase(), fact, source })
  scheduleFlush()
}

export interface UserNote { id: number; fact: string; source: string; created_at: string }

export function getUserNotes(username: string, limit = 10): UserNote[] {
  return stmts.getUserFacts.all(username.toLowerCase(), limit) as UserNote[]
}

/** a note with its proof attached: the day and the words it was said in */
export function noteText(n: UserNote): string {
  const line = n.source.replace(/\s+/g, ' ').replace(/"/g, "'")
  return `${n.fact} (said ${n.created_at.slice(0, 10)}: "${line.length > 60 ? line.slice(0, 60) + '…' : line}")`
}
/** raw rows; what a reply may use comes from note-trust.ts */
export const getUserFacts = (username: string, limit = 10): string[] => getUserNotes(username, limit).map(noteText)

/** every note on a chatter, also the ones never read back */
export function getAllNotes(username: string): { fact: string; created_at: string }[] {
  return db.query('SELECT fact, created_at FROM user_facts WHERE LOWER(username) = ?').all(username.toLowerCase()) as { fact: string; created_at: string }[]
}
/** changes when a note is added or struck, so nothing cached outlives a denial */
export function getNoteStamp(username: string): string {
  const r = db.query('SELECT COUNT(*) AS n, COALESCE(SUM(denied), 0) AS d FROM user_facts WHERE LOWER(username) = ?').get(username.toLowerCase()) as { n: number; d: number }
  return `${r.n}.${r.d}`
}

export interface AskLine { query: string; created_at: string }
/** what a chatter typed to the bot, newest first */
export function getAskLines(username: string, limit = 2000): AskLine[] {
  const user = stmts.selectUser.get(username.toLowerCase()) as { id: number } | null
  if (!user) return []
  return db.query('SELECT query, created_at FROM ask_queries WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').all(user.id, limit) as AskLine[]
}

/** the chatter says these notes are wrong: never read back again. rows stay as the record of the denial */
export function denyUserNotes(ids: number[]): void {
  for (const id of ids) db.run('UPDATE user_facts SET denied = 1 WHERE id = ?', [id])
}
export function addDeniedNote(username: string, note: string, line: string): void {
  db.run('INSERT INTO user_facts (username, fact, source, denied) VALUES (?, ?, ?, 1)', [username.toLowerCase(), note, line])
}
export function getDeniedNotes(username: string): string[] {
  return (db.query('SELECT fact FROM user_facts WHERE LOWER(username) = ? AND denied = 1').all(username.toLowerCase()) as { fact: string }[]).map((r) => r.fact)
}

/** swap a memo's text without touching its refresh clock */
export function setUserMemoText(username: string, memo: string): void {
  db.run('UPDATE user_memos SET memo = ? WHERE username = ?', [memo, username.toLowerCase()])
}

/** the bot's reply to this chatter was wrong: it never comes back as history */
export function disputeAsk(username: string, response: string): void {
  flushWrites()
  db.run(`UPDATE ask_queries SET disputed = 1 WHERE id = (
    SELECT a.id FROM ask_queries a JOIN users u ON u.id = a.user_id
    WHERE LOWER(u.username) = ? AND a.response = ? ORDER BY a.id DESC LIMIT 1)`, [username.toLowerCase(), response])
}

export function getUserFactCount(username: string): number {
  const row = stmts.countUserFacts.get(username.toLowerCase()) as { cnt: number }
  return row.cnt
}

// the extractor's "i found nothing" answer, in the shapes it's shipped in prod (mirrors
// ai-background.ts's NULL_FACT regex — kept as a LIKE set here, not a shared import, since
// db.ts can't depend on ai-background.ts without a cycle). one-shot at every boot: cheap
// once the backlog is gone, and safe to run twice.
// mirrors NULL_FACT in ai-background.ts (LIKE has no alternation, so one pattern per shape)
const NULL_FACT_LIKE = ['no facts%', 'there are no%', 'there is no%', 'nothing%', 'none%', 'output:%', 'n/a%', '(%', '*%', '#%',
  'to extract%', 'to complete%', 'since no%', 'based on%', '%the user%', '%the bot%', '%this task%', '%provided chat%',
  '%provided text%', '%would need%', "%'d need%", '%facts extracted%', '%facts stated%', '%facts about%', '%request from%',
  '%extractable%', '%extraction%', '%cannot extract%', "%can't extract%", '%to extract%', '%output nothing%', '%no facts%', '%stated facts%']

export function pruneNullFacts(): void {
  try {
    // counted by rows, not run().changes — the fts triggers inflate that figure
    const count = () => (db.query('SELECT COUNT(*) AS n FROM user_facts').get() as { n: number }).n
    const before = count()
    for (const pattern of NULL_FACT_LIKE) db.run(`DELETE FROM user_facts WHERE fact LIKE ?`, [pattern])
    db.run(`DELETE FROM user_facts WHERE fact GLOB '[0-9]*'`)
    const changes = before - count()
    if (changes > 0) log(`pruned ${changes} null-sentinel facts`)
  } catch (e) {
    log(`null fact prune error: ${e}`)
  }
}

// --- twitch user cache helpers ---

export interface CachedTwitchUser {
  twitch_id: string
  display_name: string | null
  account_created_at: string | null
  cached_at: string
}

const TWITCH_USER_TTL = 7 * 86_400_000 // 7 days
const FOLLOWAGE_TTL = 86_400_000 // 1 day

export function getCachedTwitchUser(username: string): CachedTwitchUser | null {
  const row = stmts.getCachedTwitchUser.get(username.toLowerCase()) as CachedTwitchUser | null
  if (!row) return null
  if (Date.now() - new Date(row.cached_at + 'Z').getTime() > TWITCH_USER_TTL) return null
  return row
}

export function setCachedTwitchUser(username: string, twitchId: string, displayName: string | null, accountCreatedAt: string | null) {
  stmts.setCachedTwitchUser.run(username.toLowerCase(), twitchId, displayName, accountCreatedAt)
}

export interface CachedFollowage {
  followed_at: string | null
  cached_at: string
}

export function getCachedFollowage(username: string, channel: string): CachedFollowage | null {
  const row = stmts.getCachedFollowage.get(username.toLowerCase(), channel.toLowerCase()) as CachedFollowage | null
  if (!row) return null
  if (Date.now() - new Date(row.cached_at + 'Z').getTime() > FOLLOWAGE_TTL) return null
  return row
}

export function setCachedFollowage(username: string, channel: string, followedAt: string | null) {
  stmts.setCachedFollowage.run(username.toLowerCase(), channel.toLowerCase(), followedAt)
}

// --- channel voice helpers ---

export interface ChannelVoiceRow { voice: string; updated_at: string }

export function getChannelVoiceProfile(channel: string): ChannelVoiceRow | null {
  return stmts.getChannelVoice.get(channel.toLowerCase()) as ChannelVoiceRow | null
}

export function upsertChannelVoice(channel: string, voice: string) {
  stmts.upsertChannelVoice.run(channel.toLowerCase(), voice)
}

export function getVoiceMessages(channel: string, limit = 500): { username: string; message: string }[] {
  return stmts.voiceMessages.all(channel, limit) as { username: string; message: string }[]
}

// --- channel recent responses (cross-restart variety memory) ---

export function logRecentResponse(channel: string, response: string) {
  stmts.insertRecentResponse.run(channel.toLowerCase(), response)
  stmts.pruneRecentResponses.run(channel.toLowerCase(), channel.toLowerCase(), 20)
}

// same rows with their clock, for interleaving the bot's own lines back into the chat
// buffer after a restart — the bot's outbound never lands in chat_messages.
export function loadRecentResponsesTimed(channel: string, limit = 12): { response: string; created_at: string }[] {
  const rows = stmts.getRecentResponsesTimed.all(channel.toLowerCase(), limit) as { response: string; created_at: string }[]
  return rows.reverse()
}

export function loadRecentResponses(channel: string, limit = 12): string[] {
  const rows = stmts.getRecentResponses.all(channel.toLowerCase(), limit) as { response: string }[]
  return rows.map((r) => r.response).reverse()
}

export function pruneOldSummaries(days = 30) {
  try {
    const result = db.run(
      `DELETE FROM chat_summaries WHERE created_at < datetime('now', ?)`,
      [`-${days} days`],
    )
    if (result.changes > 0) log(`pruned ${result.changes} chat summaries older than ${days}d`)
  } catch (e) {
    log(`summary prune error: ${e}`)
  }
}


// --- chat lessons helpers ---

export function insertChatLesson(lesson: string): void {
  stmts.insertLesson.run(lesson)
}

export function getTopChatLessons(limit = 5): { id: number; lesson: string }[] {
  return stmts.getTopLessons.all(limit) as { id: number; lesson: string }[]
}

export function bumpChatLesson(id: number): void {
  stmts.bumpLesson.run(id)
}

export function getChatLessonCount(): number {
  return (stmts.countLessons.get() as { cnt: number }).cnt
}

export function searchChatLessonsFTS(query: string, limit = 5): { id: number; lesson: string }[] {
  try {
    return stmts.searchLessonFTS.all(query, limit) as { id: number; lesson: string }[]
  } catch {
    return []
  }
}

export function pruneZeroHitLessons(): void {
  try {
    const result = db.run(
      `DELETE FROM chat_lessons WHERE hits = 0 AND id NOT IN (
        SELECT id FROM chat_lessons WHERE hits = 0 ORDER BY created_at DESC LIMIT 100
      )`,
    )
    if (result.changes > 0) log(`pruned ${result.changes} zero-hit lessons`)
  } catch (e) {
    log(`lesson prune error: ${e}`)
  }
}

export function pruneOldAskQueries(days = 90) {
  try {
    const result = db.run(
      `DELETE FROM ask_queries WHERE created_at < datetime('now', ?)`,
      [`-${days} days`],
    )
    if (result.changes > 0) log(`pruned ${result.changes} ask queries older than ${days}d`)
  } catch (e) {
    log(`ask query prune error: ${e}`)
  }
}

// a fact stays as long as the user is still around to be asked about it — this only drops
// facts older than `days` belonging to a user who has ALSO not asked anything in that same
// window. a year-old "mains vanessa" for someone still chatting weekly is not stale.
export function pruneStaleUserFacts(days = 180): void {
  try {
    const result = db.run(
      `DELETE FROM user_facts
       WHERE created_at < datetime('now', ?)
         AND LOWER(username) NOT IN (
           SELECT LOWER(u.username) FROM users u
           JOIN ask_queries a ON a.user_id = u.id
           WHERE a.created_at >= datetime('now', ?)
         )`,
      [`-${days} days`, `-${days} days`],
    )
    if (result.changes > 0) log(`pruned ${result.changes} stale user facts older than ${days}d`)
  } catch (e) {
    log(`user fact prune error: ${e}`)
  }
}

// memos for users who haven't been seen at all in `days` — the memo is for a person no
// longer in chat, not for a specific stale exchange.
export function pruneStaleUserMemos(days = 365): void {
  try {
    const result = db.run(
      `DELETE FROM user_memos
       WHERE LOWER(username) IN (
         SELECT LOWER(username) FROM users WHERE last_seen < datetime('now', ?)
       )`,
      [`-${days} days`],
    )
    if (result.changes > 0) log(`pruned ${result.changes} stale user memos unseen ${days}d+`)
  } catch (e) {
    log(`user memo prune error: ${e}`)
  }
}

// --- per-channel AI spend ledger ---

// the daily AI-spend cap is a per-DAY budget; key it on the PT calendar date (the stream
// day) not UTC — 00:00 UTC is mid-evening PT, so a UTC key would reset the cap mid-stream
// and let spend span two UTC days back-to-back. en-CA formats as YYYY-MM-DD.
const _ptDayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
})
// exported: ai-http latches its hard stop on the same PT day key, so "stopped for the day"
// and "spend for the day" can never disagree about where the day boundary is.
export function ptDay(d: Date = new Date()): string {
  return _ptDayFmt.format(d)
}

// cache tokens are recorded separately because they are priced separately — a cache READ
// costs ~0.1x and a cache WRITE ~1.25x of a normal input token. Folding them into
// input_tokens would make a cache win look like flat spend and hide whether caching is
// working at all; a non-zero cache_read_tokens is the proof.
export function recordAiSpend(
  channel: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
): void {
  try {
    stmts.upsertAiSpend.run(channel.toLowerCase(), ptDay(), inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens)
  } catch (e) {
    log(`ai_spend write failed: ${e}`)
  }
}

// which SUBSYSTEM spent it, not which channel. `source` is the call-site tag.
// web searches this PT day — the counter behind the chat search cap. returns the new total.
export function bumpWebSearches(n: number, day = ptDay()): number {
  db.query(
    `INSERT INTO web_search_spend (day, searches) VALUES (?, ?)
     ON CONFLICT(day) DO UPDATE SET searches = searches + excluded.searches`,
  ).run(day, n)
  return getWebSearchesToday(day)
}

export function getWebSearchesToday(day = ptDay()): number {
  return (db.query(`SELECT searches FROM web_search_spend WHERE day = ?`).get(day) as { searches: number } | null)?.searches ?? 0
}

export function recordAiSpendBySource(
  source: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
): void {
  try {
    stmts.upsertAiSpendSource.run(ptDay(), source, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens)
  } catch (e) {
    log(`ai_spend_source write failed: ${e}`)
  }
}

// --- per-user daily AI budget (see USER_DAILY_AI_CAP in ai-cache) ---
// Both halves are fail-soft: a budget the db can't serve degrades to the in-memory
// counter rather than locking every chatter out of the AI.

export function bumpUserAiUnits(user: string, units: number): void {
  try {
    stmts.bumpUserAiUnits.run(user.toLowerCase(), ptDay(), units)
  } catch (e) {
    log(`user_ai_budget write failed: ${e}`)
  }
}

export function getUserAiUnits(user: string, day = ptDay()): number {
  try {
    const row = stmts.selectUserAiUnits.get(user.toLowerCase(), day) as { units: number } | null
    return row?.units ?? 0
  } catch (e) {
    log(`user_ai_budget read failed: ${e}`)
    return 0
  }
}

export function clearUserAiBudget(): void {
  try {
    db.run(`DELETE FROM user_ai_budget`)
  } catch {
    // test-only reset; a missing table is not worth a log line
  }
}

export function pruneOldUserAiBudget(days = 7): void {
  try {
    const cutoff = ptDay(new Date(Date.now() - days * 86_400_000))
    const result = db.run(`DELETE FROM user_ai_budget WHERE day < ?`, [cutoff])
    if (result.changes > 0) log(`pruned ${result.changes} user_ai_budget rows older than ${days}d`)
  } catch (e) {
    log(`user_ai_budget prune error: ${e}`)
  }
}

export interface SourceSpend {
  source: string
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  calls: number
}

export function getAiSpendBySource(day = ptDay()): SourceSpend[] {
  try {
    return db
      .query(
        `SELECT source, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, calls
         FROM ai_spend_source WHERE day = ? ORDER BY (input_tokens + output_tokens) DESC`,
      )
      .all(day) as SourceSpend[]
  } catch { return [] }
}

export function pruneOldAiSpendSource(days = 60): void {
  try {
    const cutoff = ptDay(new Date(Date.now() - days * 86_400_000))
    const result = db.run(`DELETE FROM ai_spend_source WHERE day < ?`, [cutoff])
    if (result.changes > 0) log(`pruned ${result.changes} ai_spend_source rows older than ${days}d`)
  } catch (e) {
    log(`ai_spend_source prune error: ${e}`)
  }
}

export interface DailySpend {
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  calls: number
}

export function getDailyAiSpend(channel: string): DailySpend {
  const row = stmts.selectAiSpend.get(channel.toLowerCase(), ptDay()) as DailySpend | null
  return row ?? { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, calls: 0 }
}

export function getGlobalDailyAiSpend(): { tokens: number; calls: number } {
  const row = stmts.totalAiSpend.get(ptDay()) as { tokens: number | null; calls: number | null } | null
  return { tokens: row?.tokens ?? 0, calls: row?.calls ?? 0 }
}

// --- trivia bank ---
//
// Verified-but-unshipped questions from best-of-N rounds. A repeat topic serves from here
// for zero API calls and zero wait. Rows are single-use — takeBankedTrivia deletes the row
// it returns, inside one transaction, so two concurrent rounds can never serve the same
// question. Keyed on a normalized topic so "Fire Emblem" and "fire emblem" share a shelf.

export interface BankedTrivia {
  id: number
  question: string
  answer: string
  accept: string[]
  quality: number
  soft: boolean
}

export function bankTrivia(
  topicKey: string,
  topicRaw: string,
  q: { question: string; answer: string; accept: string[] },
  quality: number,
  soft: boolean,
): void {
  try {
    // OR IGNORE: the unique indexes on question and (topic, answer) make re-banking a
    // duplicate a no-op rather than an error — exactly the wanted behavior.
    db.run(
      `INSERT OR IGNORE INTO trivia_bank (topic_key, topic_raw, question, answer, accept_json, quality, soft)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [topicKey, topicRaw.slice(0, 120), q.question, q.answer, JSON.stringify(q.accept), quality, soft ? 1 : 0],
    )
  } catch (e) {
    log(`trivia_bank write failed: ${e}`)
  }
}

/**
 * Claim the best banked question for a topic, or null if the shelf is empty.
 * `reject` lets the caller skip rows that would trip the channel's recent-question /
 * recent-answer gates — a banked question must clear exactly the same bar as a fresh one.
 * Strong questions before soft ("verified but reads easy") ones, highest quality first.
 */
export function takeBankedTrivia(topicKey: string, reject?: (q: BankedTrivia) => boolean): BankedTrivia | null {
  try {
    return db.transaction(() => {
      const rows = db
        .query(
          `SELECT id, question, answer, accept_json, quality, soft FROM trivia_bank
           WHERE topic_key = ? ORDER BY soft ASC, quality DESC, id ASC LIMIT 20`,
        )
        .all(topicKey) as { id: number; question: string; answer: string; accept_json: string; quality: number; soft: number }[]
      for (const r of rows) {
        let accept: string[]
        try {
          const parsed = JSON.parse(r.accept_json)
          accept = Array.isArray(parsed) ? parsed.filter((a): a is string => typeof a === 'string') : []
        } catch {
          // a corrupt row is unusable — drop it rather than serve a question with no
          // accepted answers, which would make the round unwinnable.
          db.run('DELETE FROM trivia_bank WHERE id = ?', [r.id])
          continue
        }
        const q: BankedTrivia = { id: r.id, question: r.question, answer: r.answer, accept, quality: r.quality, soft: r.soft === 1 }
        if (reject?.(q)) continue
        db.run('DELETE FROM trivia_bank WHERE id = ?', [r.id])
        return q
      }
      return null
    })()
  } catch (e) {
    log(`trivia_bank read failed: ${e}`)
    return null
  }
}

export function countBankedTrivia(topicKey: string): number {
  try {
    const row = db.query('SELECT COUNT(*) as n FROM trivia_bank WHERE topic_key = ?').get(topicKey) as { n: number } | null
    return row?.n ?? 0
  } catch { return 0 }
}

export function pruneOldTriviaBank(days = 90): void {
  try {
    const result = db.run(`DELETE FROM trivia_bank WHERE created_at < datetime('now', ?)`, [`-${days} days`])
    if (result.changes > 0) log(`pruned ${result.changes} trivia_bank rows older than ${days}d`)
  } catch (e) {
    log(`trivia_bank prune error: ${e}`)
  }
}

export function pruneOldAiSpend(days = 60): void {
  try {
    const cutoff = ptDay(new Date(Date.now() - days * 86_400_000))
    const result = db.run(`DELETE FROM ai_spend WHERE day < ?`, [cutoff])
    if (result.changes > 0) log(`pruned ${result.changes} ai_spend rows older than ${days}d`)
  } catch (e) {
    log(`ai_spend prune error: ${e}`)
  }
}

export function pruneOldTriviaGames(days = 180) {
  try {
    // trivia_games has `started_at`, not `created_at` — the old column name threw and the
    // catch swallowed it, so this pruned NOTHING and both trivia tables grew unbounded.
    // trivia_answers has no timestamp, so prune it via its games in the same window.
    const result = db.run(
      `DELETE FROM trivia_answers WHERE game_id IN (
        SELECT id FROM trivia_games WHERE started_at < datetime('now', ?)
      )`,
      [`-${days} days`],
    )
    const result2 = db.run(
      `DELETE FROM trivia_games WHERE started_at < datetime('now', ?)`,
      [`-${days} days`],
    )
    const total = (result.changes ?? 0) + (result2.changes ?? 0)
    if (total > 0) log(`pruned ${total} trivia records older than ${days}d`)
  } catch (e) {
    log(`trivia prune error: ${e}`)
  }
}

// --- user events (raids/subs/resubs/gift trains/announcements) ---

export interface UserEvent {
  channel: string
  login: string
  kind: 'sub' | 'resub' | 'gift' | 'raid' | 'announce' | 'cheer'
  detail: string
  months?: number
  count?: number
}

export interface UserEventRow {
  channel: string
  login: string
  kind: string
  detail: string
  months: number | null
  count: number | null
  created_at: string
}

// a gift train re-renders repeatedly as its count climbs (stream-events.ts collapses
// them to one chat line) — mirror that here: update the train's existing row instead of
// inserting one per subgift. everything else is a straight insert.
export function logUserEvent(ev: UserEvent): void {
  const channel = ev.channel.toLowerCase()
  const login = ev.login.toLowerCase()
  try {
    if (ev.kind === 'gift') {
      const existing = db.query(
        `SELECT id FROM user_events WHERE channel = ? AND login = ? AND kind = 'gift'
         AND created_at >= datetime('now', '-10 minutes') ORDER BY created_at DESC LIMIT 1`,
      ).get(channel, login) as { id: number } | null
      if (existing) {
        db.query(`UPDATE user_events SET detail = ?, count = ? WHERE id = ?`)
          .run(ev.detail, ev.count ?? null, existing.id)
        return
      }
    }
    db.query(
      `INSERT INTO user_events (channel, login, kind, detail, months, count) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(channel, login, ev.kind, ev.detail, ev.months ?? null, ev.count ?? null)
  } catch (e) {
    log(`user event log error: ${e}`)
  }
}

export function getUserEvents(login: string, limit = 8): UserEventRow[] {
  try {
    return db.query(
      `SELECT channel, kind, detail, months, count, created_at FROM user_events
       WHERE login = ? ORDER BY created_at DESC LIMIT ?`,
    ).all(login.toLowerCase(), limit) as UserEventRow[]
  } catch {
    return []
  }
}

// "what happened this stream" reader — sinceExpr is a sqlite datetime() modifier, e.g. '-6 hours'
export function getChannelEvents(channel: string, sinceExpr: string, limit = 50): UserEventRow[] {
  try {
    return db.query(
      `SELECT channel, login, kind, detail, months, count, created_at FROM user_events
       WHERE channel = ? AND created_at >= datetime('now', ?) ORDER BY created_at DESC LIMIT ?`,
    ).all(channel.toLowerCase(), sinceExpr, limit) as UserEventRow[]
  } catch {
    return []
  }
}

export function pruneOldUserEvents(days = 90): void {
  try {
    const result = db.run(`DELETE FROM user_events WHERE created_at < datetime('now', ?)`, [`-${days} days`])
    if (result.changes > 0) log(`pruned ${result.changes} user events older than ${days}d`)
  } catch (e) {
    log(`user event prune error: ${e}`)
  }
}

// --- badge snapshots (badges.ts parses; index.ts writes on change) ---

// deferred like every other per-message write — rides the 100ms batch, never its own commit.
// an empty snapshot deletes the row: no badges is nothing to store, and a stale row would
// keep calling an ex-sub a sub.
export function upsertUserBadges(username: string, channel: string, snapshotJson: string): void {
  const u = username.toLowerCase(), c = channel.toLowerCase()
  if (snapshotJson === '{}') writeQueue.push({ type: 'badges_clear', username: u, channel: c })
  else writeQueue.push({ type: 'badges', username: u, channel: c, snapshot: snapshotJson })
  scheduleFlush()
}

export function getUserBadges(username: string, channel: string): Record<string, unknown> | null {
  try {
    const row = db.query(`SELECT snapshot FROM user_badges WHERE username = ? AND channel = ?`)
      .get(username.toLowerCase(), channel.toLowerCase()) as { snapshot: string } | null
    return row ? JSON.parse(row.snapshot) : null
  } catch {
    return null
  }
}

// --- chat profile: how much, since when, at what hour — from the messages we already log ---

export interface UserChatProfile {
  messages: number
  firstSeen: string
  lastSeen: string
  peakHourUtc: number | null
}

export function getUserChatProfile(username: string, channel: string): UserChatProfile | null {
  try {
    const row = db.query(
      `SELECT COUNT(*) AS messages, MIN(created_at) AS firstSeen, MAX(created_at) AS lastSeen
       FROM chat_messages WHERE channel = ? AND LOWER(username) = ?`,
    ).get(channel.toLowerCase(), username.toLowerCase()) as { messages: number; firstSeen: string | null; lastSeen: string | null } | null
    if (!row || !row.messages || !row.firstSeen || !row.lastSeen) return null
    const peak = db.query(
      `SELECT CAST(strftime('%H', created_at) AS INTEGER) AS h, COUNT(*) AS n FROM chat_messages
       WHERE channel = ? AND LOWER(username) = ? GROUP BY h ORDER BY n DESC LIMIT 1`,
    ).get(channel.toLowerCase(), username.toLowerCase()) as { h: number } | null
    return { messages: row.messages, firstSeen: row.firstSeen, lastSeen: row.lastSeen, peakHourUtc: peak?.h ?? null }
  } catch {
    return null
  }
}

// --- control panel ---

export type PanelAuditSource = 'panel' | 'chat'
export interface PanelAuditRow { ts: number; login: string; action: string; detail: string; source: PanelAuditSource }

export function logPanelAction(login: string, channel: string, action: string, detail = '', source: PanelAuditSource = 'panel'): void {
  db.query(`INSERT INTO panel_audit (ts, login, channel, action, detail, source) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(Date.now(), login, channel.toLowerCase(), action, detail.slice(0, 200), source)
}

export function recentPanelActions(channel: string, n = 15): PanelAuditRow[] {
  return db.query(`SELECT ts, login, action, detail, source FROM panel_audit WHERE channel = ? ORDER BY ts DESC LIMIT ?`)
    .all(channel.toLowerCase(), n) as PanelAuditRow[]
}

export interface RecentAsk { id: number; user: string; query: string; response: string; at: string; latencyMs: number | null }

export function recentAsks(channel: string, n = 20): RecentAsk[] {
  return db.query(
    `SELECT aq.id, u.username AS user, aq.query, aq.response, aq.created_at AS at, aq.latency_ms AS latencyMs FROM ask_queries aq
     JOIN users u ON u.id = aq.user_id WHERE aq.channel = ? ORDER BY aq.id DESC LIMIT ?`,
  ).all(channel.toLowerCase(), n) as RecentAsk[]
}

/**
 * Delete one ask_queries row for the panel's "remove this reply" action, scoped to the
 * channel that asked for it (never another channel's row by guessed id). The FTS delete
 * trigger keeps ask_fts in sync. Also drops the row's response text from
 * channel_recent_responses so a purged bad reply can't echo back as a voice example.
 * Returns the deleted row's response text (for the caller to also evict from the
 * in-memory recent-responses cache), or null when the id doesn't exist in this channel.
 */
export function purgeAsk(id: number, channel: string): string | null {
  const ch = channel.toLowerCase()
  const row = db.query(`SELECT response FROM ask_queries WHERE id = ? AND channel = ?`).get(id, ch) as { response: string | null } | null
  if (!row) return null
  db.run(`DELETE FROM ask_queries WHERE id = ?`, [id])
  if (row.response) db.run(`DELETE FROM channel_recent_responses WHERE channel = ? AND response = ?`, [ch, row.response])
  return row.response
}

export interface RecentMiss { user: string; query: string; reason: string; at: string }

export function recentMisses(channel: string, n = 15): RecentMiss[] {
  return db.query(
    `SELECT COALESCE(u.username, '?') AS user, am.query, am.reason, am.created_at AS at FROM ask_misses am
     LEFT JOIN users u ON u.id = am.user_id WHERE am.channel = ? ORDER BY am.id DESC LIMIT ?`,
  ).all(channel.toLowerCase(), n) as RecentMiss[]
}

// asks per minute for the last 60 minutes, oldest first — the panel's activity sparkline.
// one grouped query on ask_queries.created_at (UTC, 'YYYY-MM-DD HH:MM:SS'), served by
// idx_ask_channel_time.
export function getAskSpark(channel: string): number[] {
  const rows = db.query(
    `SELECT CAST((strftime('%s','now') - strftime('%s', created_at)) / 60 AS INTEGER) AS bucket, COUNT(*) AS n
     FROM ask_queries WHERE channel = ? AND created_at >= datetime('now', '-60 minutes')
     GROUP BY bucket`,
  ).all(channel.toLowerCase()) as { bucket: number; n: number }[]
  const out = new Array(60).fill(0) as number[]
  for (const r of rows) if (r.bucket >= 0 && r.bucket < 60) out[59 - r.bucket] = r.n
  return out
}

export interface TopAiUser { user: string; units: number }

/**
 * Top askers for the panel's people box: everyone who asked in THIS channel in the last
 * 24h, with their real daily budget use (user_ai_budget — the ledger the cap and a reset
 * act on; it is per user, not per channel, because the cap is). an ask count stood in for
 * units before, so a reset never moved the number and a quiet channel showed other
 * channels' askers (panel test 2026-09-27).
 */
export function getTopAskersToday(channel: string, n = 8): TopAiUser[] {
  try {
    return db.query(
      `SELECT u.username AS user, COALESCE(b.units, 0) AS units
       FROM (SELECT DISTINCT user_id FROM ask_queries
             WHERE channel = ? AND created_at >= datetime('now', '-24 hours')) a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN user_ai_budget b ON b.user = lower(u.username) AND b.day = ?
       ORDER BY units DESC, u.username LIMIT ?`,
    ).all(channel.toLowerCase(), ptDay(), n) as TopAiUser[]
  } catch {
    return []
  }
}

export function clearUserAiUnitsToday(user: string): void {
  try {
    db.run(`DELETE FROM user_ai_budget WHERE user = ? AND day = ?`, [user.toLowerCase(), ptDay()])
  } catch (e) {
    log(`user_ai_budget clear failed: ${e}`)
  }
}

export interface IgnoreRow { channel: string; login: string; by: string; created_at: number; expires_at: number | null; forever: number }

export function loadIgnores(): IgnoreRow[] {
  return db.query(`SELECT channel, login, by, created_at, expires_at, forever FROM ignored_users`).all() as IgnoreRow[]
}

export function saveIgnore(r: IgnoreRow): void {
  db.query(`INSERT OR REPLACE INTO ignored_users (channel, login, by, created_at, expires_at, forever) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(r.channel, r.login, r.by, r.created_at, r.expires_at, r.forever)
}

export function deleteIgnore(channel: string, login: string): void {
  db.query(`DELETE FROM ignored_users WHERE channel = ? AND login = ?`).run(channel, login)
}

// --- channel_controls: write-through store behind every panel toggle that used to be
// "until restart" (see migration 38). channel '*' is the one global row (ai-trivia).

export interface ControlRow { channel: string; key: string; value: string; by: string; expires_at: number | null }

export function loadControls(): ControlRow[] {
  return db.query(`SELECT channel, key, value, by, expires_at FROM channel_controls`).all() as ControlRow[]
}

export function saveControl(r: ControlRow): void {
  db.query(`INSERT OR REPLACE INTO channel_controls (channel, key, value, by, expires_at) VALUES (?, ?, ?, ?, ?)`)
    .run(r.channel, r.key, r.value, r.by, r.expires_at)
}

export function deleteControl(channel: string, key: string): void {
  db.query(`DELETE FROM channel_controls WHERE channel = ? AND key = ?`).run(channel, key)
}
