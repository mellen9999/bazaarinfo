// an ask whose answer can change, through the same call chat uses, with a stubbed model and web:
// it is searched every time, and when the search can't be made the bot says so and guesses nothing.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'

process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
delete process.env.WEB_SEARCH_DAILY_CAP

const { initDb } = await import('./db')
const { loadStore } = await import('./store')
const { enableAiForChannel } = await import('./ai-cache')
const { cbRecordSuccess } = await import('./ai-cache')
const { resetHardStopForTests } = await import('./ai-http')
const { resetSteamCache } = await import('./steam-price')
const { resetMtgCache } = await import('./mtg-api')
const { resetSubjects } = await import('./ask-subject')
const { resetRates } = await import('./rates')
const { CANT_CHECK } = await import('./ai-search-gate')
const { fakeSteam } = await import('./steam-fake')
const { tryAiRespond } = await import('./commands-reply')
const chatbuf = await import('./chatbuf')

const CH = 'livee2e'
const realFetch = globalThis.fetch
type Sent = { forced: boolean; user: string }
let sent: Sent[] = []
type Turn = 'down' | 'errored' | string

const searchTurn = (t: Turn) => {
  if (t === 'down') return new Response('{}', { status: 500 })
  const failed = t === 'errored'
  return new Response(JSON.stringify({
    content: [{ type: 'server_tool_use', name: 'web_search', input: { query: 'q' } }, { type: 'web_search_tool_result', content: failed ? { type: 'web_search_tool_result_error', error_code: 'unavailable' } : [{ title: 'x' }] }, { type: 'text', text: failed ? 'gta 6 comes out may 26 2026' : t }],
    stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10, server_tool_use: { web_search_requests: 1 } },
  }))
}
/** the model answers these in turn; `memory` is what it says whenever it is asked without the tool */
function world(turns: Turn[], memory = 'gta 6 comes out may 26 2026') {
  const steam = fakeSteam()
  sent = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const u = String(url)
    if (u.includes('steampowered.com')) return steam.f(url as any, init)
    if (u.includes('coinbase')) return new Response(JSON.stringify({ data: { rates: { BTC: '0.00002', USD: '1' } } }))
    const body = u.includes('anthropic.com') ? JSON.parse(String(init?.body)) : null
    if (!body || !JSON.stringify(body.messages).includes('[USER]')) return new Response('{}', { status: 404 })
    sent.push({ forced: body.tool_choice?.name === 'web_search', user: String(body.messages[0].content) })
    if (body.tools) return searchTurn(turns[Math.min(sent.length, turns.length) - 1])
    return new Response(JSON.stringify({ content: [{ type: 'text', text: memory }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }))
  }) as unknown as typeof fetch
}
let asker = 0
const say = async (q: string) => {
  const user = `viewer${asker++}`
  chatbuf.record(CH, user, `!b ${q}`)
  const r = await tryAiRespond(q, { user, channel: CH, isMod: true } as any)
  if (r) chatbuf.record(CH, process.env.TWITCH_USERNAME ?? 'bazaarinfo', r)
  return r
}
beforeAll(async () => {
  initDb(':memory:')
  await loadStore()
  resetHardStopForTests()
  resetMtgCache([{ code: 'all', name: 'Alliances' }])
  enableAiForChannel(CH, false)
})
beforeEach(() => { chatbuf.cleanupChannel(CH); resetSteamCache(); resetSubjects(); resetRates(); cbRecordSuccess() })
afterAll(() => { globalThis.fetch = realFetch })

describe('an answer that can change is searched, not remembered', () => {
  it.each(['when does gta 6 come out', 'any news on clint eastwood', 'who is the current pope', 'whats the latest patch in deadlock', 'when does the next avengers movie come out', 'does mcdonalds have a spy x family promo going on in america?', 'is the mcrib back at mcdonalds'])('%s', async (q) => {
    world(['found it: november 19'])
    expect(await say(q)).toBe('found it: november 19')
    expect(sent.map((s) => s.forced)).toEqual([true])
    expect(sent[0].user).toContain('LIVE LOOKUP')
  })
})

describe('a lookup that fails is said, never filled in', () => {
  it('upstream down twice, or the search itself erroring', async () => {
    for (const turns of [['down', 'down'], ['errored', 'errored'], ['down', 'errored']] as Turn[][]) {
      world(turns)
      expect(await say('when does gta 6 come out')).toBe(CANT_CHECK)
      expect(sent.map((s) => s.forced)).toEqual([true, true]) // one more try, and no plain call to guess with
      cbRecordSuccess()
    }
  })
  it('one more try is enough when the first only stumbled', async () => {
    world(['down', 'it is out since november 19'])
    expect(await say('when does gta 6 come out')).toBe('it is out since november 19')
  })
})

describe('"how much is that"', () => {
  it('after a steam answer it is that game, read from steam again', async () => {
    world([], 'Stardew Valley is $8.99 on Steam, on sale from $14.99')
    await say('how much is stardew valley')
    expect(await say('how much is that')).toContain('$8.99')
    expect(sent[1].user).toContain('Stardew Valley is $8.99 on Steam right now')
    expect(sent[1].forced).toBe(false)
  })
  it('after a searched answer the search is told what "that" was', async () => {
    world(['gta 6 came out november 19', '$79.99 for the standard edition'])
    await say('when does gta 6 come out')
    expect(await say('how much is that')).toBe('$79.99 for the standard edition')
    expect(sent[1].forced).toBe(true)
    expect(sent[1].user).toContain('asked "when does gta 6 come out"')
  })
})

describe('a looked-up answer stands', () => {
  it('the next ask is told it was looked up, so the model does not take it back', async () => {
    world(['Claude Opus 9 came out this week'], 'gm')
    await say('when does claude opus 9 come out')
    await say('gm bot how are we')
    expect(sent.at(-1)!.user).toContain('You looked these up live minutes ago')
    expect(sent.at(-1)!.user).toContain('Claude Opus 9 came out this week')
  })
})

describe('free sources come before a paid search', () => {
  it('a coin: no search, and a number coinbase did not give never ships', async () => {
    world([], 'bitcoin is $97,000')
    expect(await say('bitcoin price')).toBe('1 Bitcoin is $50,000.00 right now')
    expect(sent.some((s) => s.forced)).toBe(false)
  })
})

describe('told to search, or met with a name it does not have', () => {
  it('"search the internet" searches what chat was just asking', async () => {
    world(["it's openai's computer-use mode"], 'searched. not a known bazaar item')
    chatbuf.record(CH, 'wollip', 'i have been replaced by Skydive')
    chatbuf.record(CH, `viewer${asker}`, 'what is skydive')
    expect(await say('fuck the bazaar search the internet')).toBe("it's openai's computer-use mode")
    expect(sent.map((s) => s.forced)).toEqual([true])
    expect(sent[0].user).toContain('look this up on the web: "what is skydive"')
  })
  it('"never heard of it" is looked up once, then answered', async () => {
    world(['unused', 'the nathan fielder documentary, 8.6 on imdb'], "not familiar with that one, it's outside what I actually know")
    expect(await say('i want your rating for You Can See Everything 2026')).toBe('the nathan fielder documentary, 8.6 on imdb')
    expect(sent.map((s) => s.forced)).toEqual([false, true])
  })
  it('a search it only claims never ships', async () => {
    world(['unused', 'a real answer'], 'searched. nothing on that one')
    expect(await say('tell me something about glorbo the third')).toBe('a real answer')
  })
  it('"what is X" is searched even when a guess was on offer', async () => {
    world(["openai's computer-use mode"], 'sounds like another streamer')
    chatbuf.record(CH, 'wollip', 'i have been replaced by Skydive')
    expect(await say('what is skydive')).toBe("openai's computer-use mode")
    expect(sent[0].user).toContain('i have been replaced by Skydive" (data')
  })
  it('nobody in chat is looked up', async () => {
    world(['a stranger'], 'never heard of them')
    chatbuf.record(CH, 'wollip', 'hi')
    await say('rate wollip for me')
    expect(sent.some((s) => s.forced)).toBe(false)
  })
})
