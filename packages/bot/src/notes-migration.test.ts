// migration 45 on a database that already holds notes: proof is found where it still exists, and
// nothing is deleted
import { afterAll, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import * as db from './db'

const dir = mkdtempSync(join(tmpdir(), 'bzi-notes-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('links old notes to the line they came from and keeps the rest', () => {
  const file = join(dir, 'old.db')
  db.initDb(file)
  const d = db.getDb()
  const id = db.getOrCreateUser('pondkeeper')
  d.run(`INSERT INTO ask_queries (user_id, channel, query, response, created_at) VALUES (?, 'c', 'i main vanessa btw', 'noted', '2026-12-01 10:00:00')`, [id])
  const note = (fact: string, at: string) => d.run('INSERT INTO user_facts (username, fact, created_at) VALUES (?, ?, ?)', ['pondkeeper', fact, at])
  note('mains vanessa', '2026-12-01 10:00:04')
  note('preferred nickname: toaster king', '2026-12-01 10:00:04')
  note('from ohio', '2026-08-01 10:00:00')
  d.run(`INSERT INTO user_memos (username, memo, ask_count_at) VALUES ('pondkeeper', 'toaster king', 5)`)
  for (const [t, c] of [['user_facts', 'source'], ['user_facts', 'denied'], ['user_memos', 'grounded'], ['ask_queries', 'disputed']]) d.run(`ALTER TABLE ${t} DROP COLUMN ${c}`)
  d.run('UPDATE schema_version SET version = 44')
  d.close()

  db.initDb(file)
  expect(db.getUserNotes('pondkeeper').map((n) => [n.fact, n.source])).toEqual([['mains vanessa', 'i main vanessa btw']])
  expect(db.getUserMemo('pondkeeper')).toBeNull()
  expect((db.getDb().query('SELECT count(*) n FROM user_facts').get() as { n: number }).n).toBe(3)
  expect((db.getDb().query('SELECT count(*) n FROM user_memos').get() as { n: number }).n).toBe(1)
})
