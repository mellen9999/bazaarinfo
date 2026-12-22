import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import { unlinkSync } from 'fs'
import { resolve } from 'path'
import { tmpdir } from 'os'

const db = await import('./db')
const { factsGameSubject, factsGameLine } = await import('./person-facts')

let dbPath: string
const ex = (query: string, response: string) => ({ query, response, ts: Date.now() })

beforeEach(() => {
  dbPath = resolve(tmpdir(), `.bazaarinfo-facts-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)
  db.initDb(dbPath)
})
afterEach(() => {
  try { db.closeDb() } catch {}
  for (const s of ['', '-wal', '-shm']) { try { unlinkSync(dbPath + s) } catch {} }
})

// the live thread, 2026-12-22: the game was pitched, started, and every "fact" was made up
describe('factsGameSubject', () => {
  const pitch = ex('any idea for another game?', "two-truths-and-a-lie but with mellen facts, we vote which one's made up")
  const round = ex('ok start', 'mellen fact #1: debugged bazaarinfo at 4am before a stream. fact #2: owns a cat named after a Bazaar item')
  it('"ok start" after the pitch is the game, about mellen', () => expect(factsGameSubject('ok start', 'c', [pitch])).toBe('mellen'))
  it('"stop making up things!" mid-game still is', () => expect(factsGameSubject('stop making up things!', 'c', [round])).toBe('mellen'))
  it('an unrelated ask is not', () => expect(factsGameSubject('what is repentance', 'c', [ex('hi', 'hey there')])).toBeNull())
})

describe('factsGameLine', () => {
  it('nothing real on them: says so, never invents', () => {
    const line = factsGameLine('ok start', 'c', [ex('x', 'two truths and a lie with mellen facts')])
    expect(line).toContain('Facts about mellen: you have nothing real on them')
    expect(line).toContain('never make facts up')
  })
})
