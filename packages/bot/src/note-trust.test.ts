import { beforeEach, describe, expect, it } from 'bun:test'
import * as db from './db'
import { addChannelEmote } from './emotes'
import { deniedFacts, dropRefusedNames, usableFacts, usableMemo, usableNotes } from './note-trust'

const CH = 'trustchan'
const U = 'pondkeeper'
const NOW = Date.parse('2026-12-20T20:00:00Z')
const note = (fact: string, source: string | null, at: string) => db.getDb().run('INSERT INTO user_facts (username, fact, source, created_at) VALUES (?, ?, ?, ?)', [U, fact, source, at])
const asked = (query: string, at: string) => {
  const id = (db.getDb().query('SELECT id FROM users WHERE username = ?').get(U) as { id: number }).id
  db.getDb().run('INSERT INTO ask_queries (user_id, channel, query, response, created_at) VALUES (?, ?, ?, ?, ?)', [id, CH, query, 'ok', at])
}
const rows = () => (db.getDb().query('SELECT COUNT(*) AS n FROM user_facts WHERE denied = 0').get() as { n: number }).n

beforeEach(() => {
  db.initDb(':memory:')
  db.getOrCreateUser(U)
  addChannelEmote(CH, 'SmadgeL')
})

describe('which notes a reply may use', () => {
  it('a note they objected to later is out, its row stays', () => {
    note('breeds herons', 'i breed herons', '2026-10-20 18:00:00')
    note('mains vanessa', 'i main vanessa', '2026-10-20 18:00:00')
    asked('who says i breed herons? wtf', '2026-12-07 15:00:00')
    expect(usableNotes(U, 10, NOW).map((n) => n.fact)).toEqual(['mains vanessa'])
    expect(deniedFacts(U)).toEqual(['breeds herons'])
    expect(rows()).toBe(2)
  })
  it('one they said again after objecting is back in', () => {
    asked('who says i main vanessa? wtf', '2026-12-07 15:00:00')
    note('mains vanessa', 'ok i main vanessa now', '2026-12-10 18:00:00')
    expect(usableFacts(U)).toEqual(['mains vanessa (said 2026-12-10: "ok i main vanessa now")'])
  })
  it('old moods, dice moves and emotes read as titles are out', () => {
    note('has a sore throat', 'my throat is sore', '2026-10-20 18:00:00')
    note('sleepy', 'im sleepy', '2026-12-20 10:00:00')
    note('chugs a tall beer', 'i chug a tall beer at the dragon. roll', '2026-12-19 18:00:00')
    note('mad at the movie SmadgeL', 'mad at the movie SmadgeL', '2026-12-19 18:00:00')
    expect(usableNotes(U, 10, NOW).map((n) => n.fact)).toEqual(['sleepy'])
  })
})

describe('memos', () => {
  const old = (memo: string) => db.getDb().run('INSERT INTO user_memos (username, memo, ask_count_at, grounded) VALUES (?, ?, 5, 1)', [U, memo])
  it('one from the looser rule is checked again when read, and the row is not touched', () => {
    asked('best heron spot', '2026-12-19 18:00:00')
    old('asks about herons, says "bro the pond is cold."')
    expect(usableMemo(U, CH)).toBe('asks about herons')
    expect(db.getUserMemo(U)!.memo).toContain('pond is cold')
  })
  it('one from the current rule is trusted, until they object', () => {
    db.upsertUserMemo(U, 'mains rat king, asks about herons', 5)
    expect(usableMemo(U, CH)).toBe('mains rat king, asks about herons')
    asked('stop saying i play rat king', '2026-12-20 18:00:00')
    db.getDb().run('UPDATE users SET ask_count = ask_count + 1 WHERE username = ?', [U])
    expect(usableMemo(U, CH)).toBe('asks about herons')
  })
})

describe('a refused nickname', () => {
  beforeEach(() => {
    note('preferred nickname is "don pond"', null, '2026-12-08 18:00:00')
  })
  it('is left alone until they object', () => expect(dropRefusedNames('sure, don pond.', U, 'hi')).toBeNull())
  it('comes out of the reply after that', () => {
    asked('are you trying to annoy me?! why are you saying don pond', '2026-12-09 20:00:00')
    expect(dropRefusedNames('she is 30, don pond.', U, 'how old')).toBe('she is 30.')
    expect(dropRefusedNames('Don Pond walks in', U, 'continue')).toBe('pondkeeper walks in')
    expect(dropRefusedNames('don pond it is', U, 'call me don pond')).toBeNull()
  })
  it('is fine again once they ask for it back', () => {
    asked('why are you saying don pond', '2026-12-09 20:00:00')
    note('goes by don pond', 'ok call me don pond', '2026-12-15 20:00:00')
    expect(dropRefusedNames('she is 30, don pond.', U, 'how old')).toBeNull()
  })
})
