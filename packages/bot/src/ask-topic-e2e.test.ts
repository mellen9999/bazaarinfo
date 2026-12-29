// "any use for that card?" while chat rips Magic packs, through aiRespond with a stubbed api
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'

process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
delete process.env.WEB_SEARCH_DAILY_CAP

const { initDb } = await import('./db')
const { loadStore } = await import('./store')
const { enableAiForChannel } = await import('./ai-cache')
const { resetHardStopForTests } = await import('./ai-http')
const { resetMtgCache } = await import('./mtg-api')
const { forgetMtgCards } = await import('./mtg-price')
const { fakeScryfall } = await import('./mtg-fake')
const chatbuf = await import('./chatbuf')
const { aiRespond } = await import('./ai')

const CH = 'topice2e'
const realFetch = globalThis.fetch
type Call = { tools: boolean; forced: boolean; user: string; last: string }
let calls: Call[] = []
let cards: string[] = []

/** the model says these in turn; an entry of { found } is a searched answer */
function model(...says: (string | { found: string })[]) {
  const fake = fakeScryfall()
  calls = []
  cards = fake.calls
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('scryfall.com')) return fake.f(url as any, init)
    if (!String(url).includes('anthropic.com')) return new Response('{}', { status: 500 })
    const body = JSON.parse(String(init?.body))
    if (!JSON.stringify(body.messages).includes('[USER]')) return new Response('{}', { status: 500 })
    calls.push({ tools: !!body.tools, forced: !!body.tool_choice, user: String(body.messages[0].content), last: String(body.messages.at(-1).content) })
    const say = says[Math.min(calls.length, says.length) - 1]
    const content = typeof say === 'string' ? [{ type: 'text', text: say }] : [
      { type: 'server_tool_use', id: 's', name: 'web_search', input: { query: 'q' } },
      { type: 'web_search_tool_result', tool_use_id: 's', content: [] }, { type: 'text', text: say.found }]
    return new Response(JSON.stringify({ content, stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10, server_tool_use: { web_search_requests: typeof say === 'string' ? 0 : 1 } } }), { status: 200 })
  }) as unknown as typeof fetch
}

// a new chatter per test: the repeat limit is per person
let me = ''
let n = 0
const ask = (q: string) => { chatbuf.record(CH, me, `!b ${q}`); return aiRespond(q, { user: me, channel: CH, direct: true } as any) }

beforeAll(async () => { initDb(':memory:'); await loadStore(); resetHardStopForTests(); enableAiForChannel(CH, false) })
beforeEach(() => { chatbuf.cleanupChannel(CH); resetMtgCache(); forgetMtgCards(); me = `viewer_${++n}` })
afterAll(() => { globalThis.fetch = realFetch })

describe('asks about another game', () => {
  it('reads the card chat just pulled from scryfall, free, and gives the model no Bazaar data', async () => {
    chatbuf.record(CH, me, 'time to rip another star trek pack')
    chatbuf.record(CH, me, 'Peace in Our Time pogE')
    model('Peace in Our Time is a Magic stall card, a group hug deck in Commander wants it')
    const r = await ask('any use for that card?')
    expect(r?.text).toContain('stall card')
    expect(calls).toHaveLength(1)
    expect(calls[0].user).toContain('name="Peace in Our Time" game=Magic: The Gathering set="Star Trek"')
    expect(calls[0].user).toContain('what kind of deck wants it')
    expect(calls[0].user).toContain('Topic: another game')
    expect(calls[0].user).not.toContain('Game data:')
    expect(calls[0].user).not.toContain('NO GAME DATA')
    expect(calls[0].tools).toBe(false)
  })

  it('a card scryfall does not have is searched for', async () => {
    chatbuf.record(CH, me, 'opened two lorcana packs')
    chatbuf.record(CH, me, 'Zorbo the Unfindable')
    model({ found: 'Zorbo is a Lorcana card that draws two, fine in amber decks' })
    const r = await ask('any use for that card?')
    expect(r?.text).toContain('Lorcana')
    expect(calls[0]).toMatchObject({ tools: true, forced: true })
  })

  it('"not a Bazaar card" never ships: one retry, and only the answer goes out', async () => {
    chatbuf.record(CH, me, 'time to rip another star trek pack')
    chatbuf.record(CH, me, 'Peace in Our Time')
    const bad = "that's not a Bazaar card, that's TCG pulls. no Stelle synergy for it, sorry"
    model(bad, 'it stalls combat and can win you the game, good in a slow Magic deck')
    expect((await ask('any use for that card?'))?.text).toContain('stalls combat')
    expect(calls).toHaveLength(2)
    expect(calls[1].last).toContain('not about The Bazaar')
  })

  it('a non-answer about anything else is looked up instead', async () => {
    model('no bazaar data on that one', { found: 'they do, a Spy x Family toy runs through January' })
    expect((await ask('is the spy x family toy a family thing in america'))?.text).toContain('toy runs')
    expect(calls.at(-1)!.tools).toBe(true)
  })

  it('an answer with a Bazaar aside keeps the answer and costs no second call', async () => {
    model("grocery store has almond, oat and cashew, health shops have the odd ones. bazaardb.gg won't help you there")
    expect((await ask('where can I get different nut juices?'))?.text).toBe('grocery store has almond, oat and cashew, health shops have the odd ones.')
    expect(calls).toHaveLength(1)
  })
})

describe('asks about the Bazaar are as before', () => {
  it('keeps its card data, no search, no scryfall', async () => {
    model('Boomerang is a solid weapon, bazaardb.gg has the rest')
    const r = await ask('is boomerang good on vanessa')
    expect(r?.text).toContain('bazaardb.gg')
    expect(calls[0].user).toContain('Game data:')
    expect(calls[0].user).not.toContain('Topic:')
    expect(calls[0].tools).toBe(false)
    expect(cards).toHaveLength(0)
  })

  it('"that card" after a Bazaar card stays with the Bazaar, packs or not', async () => {
    chatbuf.record(CH, 'viewer_b', 'time to rip another star trek pack')
    chatbuf.record(CH, me, 'Double Whammy')
    model('hits twice, good early')
    await ask('any use for that card?')
    expect(cards).toHaveLength(0)
    expect(calls[0].user).not.toContain('Topic:')
  })
})
