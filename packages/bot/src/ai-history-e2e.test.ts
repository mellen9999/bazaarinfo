// what the bot says about people, end to end through aiRespond with a stubbed api: a claim with no
// logged line behind it never ships, never costs a second call, and a denial sticks.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'

process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
delete process.env.HEATSYNC_LOGS_KEY

const db = await import('./db')
const { loadStore } = await import('./store')
const { enableAiForChannel } = await import('./ai-cache')
const { resetHardStopForTests } = await import('./ai-http')
const chatbuf = await import('./chatbuf')
const { aiRespond } = await import('./ai')
const { maybeExtractFacts, maybeUpdateMemo } = await import('./ai-background')

const CH = 'historye2e'
const realFetch = globalThis.fetch
let prompts: string[] = []
let background: string[] = []
const answer = (text: string) => new Response(JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200 })
/** the chat model says these in turn; the note writers say `note` */
const model = (says: string[], note = '') => {
  prompts = []
  background = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!String(url).includes('anthropic.com')) return new Response('{}', { status: 500 })
    const user = String(JSON.parse(String(init?.body)).messages[0].content)
    if (!user.includes('[USER]')) { background.push(user); return answer(note) }
    prompts.push(user)
    return answer(says[Math.min(prompts.length, says.length) - 1])
  }) as unknown as typeof fetch
}
let n = 0
let asker = ''
const ask = (q: string) => {
  chatbuf.record(CH, asker, `!b ${q}`)
  return aiRespond(q, { user: asker, channel: CH, direct: true, isMod: true } as any)
}

beforeAll(async () => {
  await loadStore()
  resetHardStopForTests()
})
beforeEach(() => {
  db.initDb(':memory:')
  enableAiForChannel(CH, false)
  chatbuf.cleanupChannel(CH)
  asker = `pondkeeper${++n}`
  db.getOrCreateUser(asker)
})
afterAll(() => { globalThis.fetch = realFetch })

describe('claims about people', () => {
  it('a made-up "you said" is cut in code, with one model call', async () => {
    model(['vanessa is the pick. you said you hate wizard hats and purple capes.'])
    const r = await ask('who should i play with a long memory')
    expect(r?.text).toContain('vanessa is the pick')
    expect(r?.text).not.toContain('wizard')
    expect(prompts).toHaveLength(1)
  })

  it('"i never said that" gets their real lines or a plain miss, and the old reply is gone', async () => {
    db.insertUserFact(asker, 'loves purple flamingos', 'purple flamingos are great')
    db.flushWrites()
    model(['purple flamingo fan, easy read', "my bad, can't find that in the logs"])
    await ask('describe me in a few words')
    expect(prompts[0]).toContain('loves purple flamingos (said ')
    const r = await ask('i never said that')
    expect(r?.text).toContain('my bad')
    expect(prompts[1]).toContain('Claim check:')
    expect(prompts[1]).toContain('you were wrong')
    expect(prompts[1]).not.toContain('Facts: loves')
    expect(prompts[1]).not.toContain('Your recent convo with')
    expect(db.getDeniedNotes(asker)).toEqual(['loves purple flamingos'])
  })
})

describe('what gets written down', () => {
  it("a fact needs the chatter's own words; the bot's reply is never shown to the note writer", async () => {
    model([], 'mains vanessa\npreferred nickname: toaster king\nThe conversation only contains:')
    await maybeExtractFacts(asker, 'i main vanessa now', true)
    db.flushWrites()
    expect(db.getUserNotes(asker).map((f) => [f.fact, f.source])).toEqual([['mains vanessa', 'i main vanessa now']])
    expect(background[0]).not.toContain('Bot responded')
  })
  it('a note they denied is not learned again', async () => {
    db.addDeniedNote(asker, 'mains vanessa', 'i never said that')
    for (let i = 0; i < 3; i++) db.logAsk({ user: asker, channel: CH }, 'i main vanessa', 'ok', 1, 1)
    db.flushWrites()
    model([], 'mains vanessa')
    await maybeExtractFacts(asker, 'i main vanessa', false)
    db.flushWrites()
    expect(background).toHaveLength(1)
    expect(db.getUserNotes(asker)).toEqual([])
  })
  it('a memo keeps only the parts their lines back, and an empty one is not retried at once', async () => {
    for (let i = 0; i < 5; i++) db.logAsk({ user: asker, channel: CH }, `how do rat mechanics work ${i}`, 'toaster king strikes again', 1, 1)
    db.flushWrites()
    model([], 'asks about rat mechanics, calls themselves toaster king')
    await maybeUpdateMemo(asker, false, CH)
    expect(db.getUserMemo(asker)!.memo).toBe('asks about rat mechanics')
    expect(background[0]).not.toContain('toaster')
    db.setUserMemoText(asker, '')
    await maybeUpdateMemo(asker, false, CH)
    expect(background).toHaveLength(1)
  })
})

describe('old notes', () => {
  it('a memo written before proof was kept is not read', () => {
    db.getDb().run('INSERT INTO user_memos (username, memo, ask_count_at) VALUES (?, ?, 5)', [asker, 'toaster king'])
    expect(db.getUserMemo(asker)).toBeNull()
    db.insertUserFact(asker, 'toaster king')
    db.flushWrites()
    expect(db.getUserFacts(asker)).toEqual([])
  })
})
