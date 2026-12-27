import { beforeEach, describe, expect, it } from 'bun:test'
import * as db from './db'
import { cacheExchange, getHotExchanges } from './ai-cache'
import { disputeKind, disputeLine, settleDispute } from './dispute'
import { buildUserContext } from './ai-build-user'

const CH = 'disputechan'
const say = (user: string, message: string, ago = '-2 days') => db.getDb().run(`INSERT INTO chat_messages (channel, username, message, created_at) VALUES (?, ?, ?, datetime('now', ?))`, [CH, user, message, ago])
const answered = (user: string, query: string, response: string) => {
  db.logAsk({ user, channel: CH }, query, response, 1, 1)
  db.flushWrites()
  cacheExchange(user, query, response, CH)
}
const disputed = () => (db.getDb().query('SELECT response, disputed FROM ask_queries ORDER BY id').all() as { response: string; disputed: number }[]).map((r) => r.disputed)
let n = 0
let who = ''
beforeEach(() => { db.initDb(':memory:'); who = `pond${++n}` })

describe('they say the bot got them wrong', () => {
  it('knows a denial, a demand for proof, and ordinary talk', () => {
    for (const q of ['i never said that', "i didn't ask that", 'thats not what i said', "that's a lie", 'stop calling me don', 'i dont remember saying that', 'stop putting words in my mouth', 'you misquoted me']) expect(disputeKind(q)).toBe('self')
    for (const q of ['give me the literal log', 'show me the logs', 'when did i say that', 'who says i like cats', 'check the logs', 'prove it']) expect(disputeKind(q)).toBe('proof')
    for (const q of ['i never play vanessa', "i didn't do well today", 'best build for pyg', 'i dont like cats', 'who said that']) expect(disputeKind(q)).toBeNull()
  })

  it('strikes the note, the memo clause and the reply, and only theirs', () => {
    db.insertUserFact(who, 'loves purple flamingos', 'purple flamingos are great')
    db.insertUserFact(who, 'mains vanessa', 'i main vanessa')
    db.insertUserFact('someoneelse', 'loves purple flamingos', 'purple flamingos rule')
    db.flushWrites()
    db.upsertUserMemo(who, 'asks about purple flamingos, mains vanessa', 5)
    answered(who, 'what do i like', 'purple flamingos, you said it yourself')
    const d = settleDispute('i never said that', who, CH, false)!
    expect(d).toMatchObject({ kind: 'self', who })
    expect(db.getUserNotes(who).map((f) => f.fact)).toEqual(['mains vanessa'])
    expect(db.getUserNotes('someoneelse')).toHaveLength(1)
    expect(db.getUserMemo(who)!.memo).toBe('mains vanessa')
    expect(db.getDeniedNotes(who).sort()).toEqual(['asks about purple flamingos', 'loves purple flamingos'])
    expect(getHotExchanges(who, CH)).toEqual([])
    expect(disputed()).toEqual([1])
    expect(db.getRecentAsks(who, 3)).toEqual([])
    expect(buildUserContext(who, CH)).not.toContain('flamingos')
  })

  it('"that\'s wrong" about a card takes no notes away, but the reply stops coming back', () => {
    db.insertUserFact(who, 'mains vanessa', 'i main vanessa')
    db.flushWrites()
    answered(who, 'is boomerang good', 'boomerang is a gold item')
    expect(settleDispute("that's wrong", who, CH, true)).toBeNull()
    expect(db.getUserNotes(who)).toHaveLength(1)
    expect(disputed()).toEqual([1])
  })

  it('nothing to dispute when the bot has not just answered them', () => {
    expect(settleDispute('i never said that', who, CH, false)).toBeNull()
  })
})

describe('what the next answer is held to', () => {
  it('their real line with its date, or a plain "you were wrong"', () => {
    say(who, 'my sore throat is killing me')
    answered(who, 'who am i', 'sore throat enjoyer, you say it all the time')
    const real = settleDispute('give me the literal log', who, CH, false)!
    const line = disputeLine(real, 'give me the literal log', CH)
    expect(line).toMatch(/2d ago, \d{4}-\d\d-\d\d\] \w+: my sore throat is killing me/)
    expect(line).toContain('never say there are no logs')
    answered(who, 'who am i', 'you said "wizard hats rule"')
    const fake = settleDispute('i never said that', who, CH, false)!
    expect(disputeLine(fake, 'i never said that', CH)).toContain('nothing in the chat logs. you were wrong')
    expect(disputeLine(fake, 'i never said that', CH, { unread: true })).toContain("couldn't be read right now")
  })
})
