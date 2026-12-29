// "you were supposed to tell him ..." through the same call chat uses, with a stubbed model that
// keeps making the claim: what ships is what relay.ts really holds, never the claim.
import { afterAll, beforeAll, beforeEach, expect, it } from 'bun:test'

process.env.ANTHROPIC_API_KEY = 'sk-ant-test'

const db = await import('./db')
const { loadStore } = await import('./store')
const { enableAiForChannel, cbRecordSuccess } = await import('./ai-cache')
const { resetHardStopForTests } = await import('./ai-http')
const { handleCommand } = await import('./commands')
const { takeRelays, NOT_SAVED } = await import('./relay')
const chatbuf = await import('./chatbuf')

const CH = 'relaye2e'
const realFetch = globalThis.fetch
let prompts: string[] = []
let reader = '{"to":[]}'
let reads = 0
function model(replies: string[], notes = '') {
  prompts = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = String(url).includes('anthropic.com') ? JSON.parse(String(init?.body)) : null
    if (!body) return new Response('{}', { status: 404 })
    const all = JSON.stringify(body.messages)
    const chat = all.includes('[USER]')
    if (chat) prompts.push(all)
    if (JSON.stringify(body.system ?? '').includes('A chatter typed a line')) { reads++; return new Response(JSON.stringify({ content: [{ type: 'text', text: reader }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })) }
    const text = chat ? replies[Math.min(prompts.length, replies.length) - 1] : notes
    return new Response(JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }))
  }) as unknown as typeof fetch
}
let n = 0
const say = (q: string, user = `asker${n++}`) => {
  chatbuf.record(CH, user, `!b ${q}`)
  return handleCommand(`!b ${q}`, { user, channel: CH, isMod: true })
}

beforeAll(async () => {
  db.initDb(':memory:')
  await loadStore()
  resetHardStopForTests()
  enableAiForChannel(CH, false)
  db.logChat(CH, 'wollip', 'hi')
  await new Promise((r) => setTimeout(r, 130))
})
beforeEach(() => { chatbuf.cleanupChannel(CH); cbRecordSuccess() })
afterAll(() => { globalThis.fetch = realFetch })

const FAKE = "l4d2 request is logged, delivered, and timestamped. the system worked, you just weren't looking at it"

it('a claim with nothing behind it is retried, then replaced by the truth', async () => {
  model([FAKE, FAKE])
  expect(await say('you were supposed to tell him that i want to play left 4 dead 2 !')).toContain("i haven't saved or passed on any message for you")
  expect(prompts).toHaveLength(2)
  expect(prompts[0]).toContain('you hold no message from or for [USER]')
})

it('with a real message held, the reply can only say where it really is', async () => {
  model([FAKE, FAKE])
  expect(await say('next time you see wollip tell him i want to play', 'dongblob')).toContain("saved. i'll tell wollip")
  expect(prompts).toHaveLength(0)
  expect(await say('did you tell wollip yet', 'dongblob')).toContain("message to wollip: still waiting, wollip hasn't chatted here since")
  expect(takeRelays(CH, 'wollip')).toContain('i want to play')
  model(['yep, i told him just now'])
  expect(await say('so did you tell wollip', 'dongblob')).toContain('told him')
})

it('"noted" on a remember ask ships only when a note was stored', async () => {
  model(['noted, logged permanently'], '')
  expect(await say('commit to your memory that nut juice = almond milk')).toBe(NOT_SAVED)
  model(['noted, saved'], 'mains vanessa')
  expect(await say('please remember that i main vanessa', 'pondkeeper')).toBe('noted, saved')
  await new Promise((r) => setTimeout(r, 130)) // notes go through the write queue
  expect(db.getUserNotes('pondkeeper').map((x) => x.fact)).toEqual(['mains vanessa'])
})

it('an odd wording is read by the small model, saved, and posted; an ordinary ask is not', async () => {
  model(['a fine deck'])
  reads = 0
  reader = '{"to":["wollip"],"kind":"tell","text":"a big fat gg"}'
  expect(await say('im heading out, wollip gets a big fat gg from me once he wakes up', 'galeru')).toBe("saved. i'll tell wollip when they next chat here")
  expect(takeRelays(CH, 'wollip')).toContain('galeru asked me to tell you: "a big fat gg"')
  reader = '{"to":[]}'
  expect(await say('if wollip wins this one i owe chat a pizza', 'galeru')).toBe('a fine deck')
  expect(reads).toBe(2)
  expect(await say('rate this deck for me', 'galeru')).toBe('a fine deck')
  expect(reads).toBe(2)
})
