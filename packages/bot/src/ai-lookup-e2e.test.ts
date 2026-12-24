// the incident, end to end through aiRespond with a stubbed api: the model first says it can't
// look the price up (tool offered, unused) — the reply must not ship; the retry gets the tool.
import { describe, expect, it, beforeAll, afterAll } from 'bun:test'

process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
delete process.env.WEB_SEARCH_DAILY_CAP

const { initDb } = await import('./db')
const { loadStore } = await import('./store')
const { enableAiForChannel } = await import('./ai-cache')
const { resetHardStopForTests } = await import('./ai-http')
const { resetMtgCache } = await import('./mtg-api')
const { fakeScryfall } = await import('./mtg-fake')
const { getWebSearchesToday } = await import('./db')
const chatbuf = await import('./chatbuf')
const { aiRespond } = await import('./ai')

const CH = 'lookupe2e'
const realFetch = globalThis.fetch
let anthropic: { tools: boolean; user: string }[] = []

const reply = (content: unknown[], searches = 0) =>
  new Response(JSON.stringify({ content, stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10, server_tool_use: { web_search_requests: searches } } }), { status: 200 })

beforeAll(async () => {
  initDb(':memory:')
  await loadStore()
  resetHardStopForTests()
  resetMtgCache([{ code: 'all', name: 'Alliances' }])
  enableAiForChannel(CH, false)
})
afterAll(() => { globalThis.fetch = realFetch })

describe('aiRespond — "how much is that worth" after a card was named', () => {
  it('a "can\'t look it up" reply with the tool on offer is retried with the tool, and the searched answer ships', async () => {
    chatbuf.cleanupChannel(CH)
    chatbuf.record(CH, 'viewer_a', 'Sela, Tal Shiar Paradox Hmmge')
    chatbuf.record(CH, 'viewer_a', 'Paradox? HMmm')
    chatbuf.record(CH, 'a_mod', '!b how much is that worth')
    anthropic = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes('scryfall.com')) return new Response('{"object":"error"}', { status: 404 })
      const body = JSON.parse(String(init?.body))
      const last = body.messages[body.messages.length - 1].content
      anthropic.push({ tools: !!body.tools, user: String(body.messages[0].content) })
      if (anthropic.length === 1) return reply([{ type: 'text', text: "truth is i just don't have a reliable price on Sela, Tal Shiar Paradox pulled from memory" }])
      expect(String(last)).toContain('use it now')
      return reply([
        { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'Sela, Tal Shiar Paradox price' } },
        { type: 'web_search_tool_result', tool_use_id: 's1', content: [] },
        { type: 'text', text: 'Sela, Tal Shiar Paradox is a Magic: The Gathering card from Star Trek Commander, roughly $1.25.' },
      ], 1)
    }) as unknown as typeof fetch

    const r = await aiRespond('how much is that worth', { user: 'a_mod', channel: CH, direct: true, isMod: true } as any)
    expect(r?.text).toContain('Magic: The Gathering')
    expect(r?.text).not.toContain("don't have a reliable price")
    expect(anthropic).toHaveLength(2)
    // first ask: tool on offer, referent resolved, scryfall's miss said out loud, the must-look-up hint
    expect(anthropic[0].tools).toBe(true)
    expect(anthropic[0].user).toContain('"Sela, Tal Shiar Paradox Hmmge"')
    expect(anthropic[0].user).toContain('has no card matching')
    expect(anthropic[0].user).toContain('LIVE LOOKUP')
    // the retry carries the tool
    expect(anthropic[1].tools).toBe(true)
  })

  it('a bare "what is that" has no price word, but its resolved referent still earns the firm search-first hint', async () => {
    chatbuf.cleanupChannel(CH)
    chatbuf.record(CH, 'viewer_a', 'anyone tried the Hollow Knight Silksong dlc')
    chatbuf.record(CH, 'a_mod', '!b what is that')
    anthropic = []
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      anthropic.push({ tools: !!body.tools, user: String(body.messages[0].content) })
      return reply([
        { type: 'server_tool_use', id: 's2', name: 'web_search', input: { query: 'silksong dlc' } },
        { type: 'web_search_tool_result', tool_use_id: 's2', content: [] },
        { type: 'text', text: 'Silksong is the sequel to Hollow Knight, out now.' },
      ], 1)
    }) as unknown as typeof fetch
    const r = await aiRespond('what is that', { user: 'a_mod', channel: CH, direct: true, isMod: true } as any)
    expect(r?.text).toContain('Silksong')
    expect(anthropic[0].user).toContain('Referent:')
    expect(anthropic[0].user).toContain('you DO have a search')
  })
})

// live 2026-12-24, word for word: the card was "not found" (it is Alliances #28), then "card #0".
describe('aiRespond — the alliances force of will chat', () => {
  const asker = { user: 'mellen', channel: CH, direct: true, isMod: true } as any
  const HINT = 'which the card lookup did not return'
  /** the model says these in turn; scryfall is the fake one */
  const model = (...says: string[]) => {
    const { f } = fakeScryfall()
    anthropic = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes('scryfall.com')) return f(url as any, init)
      const body = JSON.parse(String(init?.body))
      if (!String(url).includes('anthropic.com') || !JSON.stringify(body.messages).includes('[USER]')) return new Response('{}', { status: 500 })
      anthropic.push({ tools: !!body.tools, user: String(body.messages[0].content), last: String(body.messages.at(-1).content) } as any)
      return reply([{ type: 'text', text: says[Math.min(anthropic.length, says.length) - 1] }])
    }) as unknown as typeof fetch
  }

  it('gives the Alliances price, then the set, from the lookup, with no paid search', async () => {
    chatbuf.cleanupChannel(CH)
    resetMtgCache()
    const before = getWebSearchesToday()
    chatbuf.record(CH, 'mellen', '!b whats alliances force of will worth')
    model('Force of Will from Alliances, the Magic: The Gathering card, sits at $69.81')
    const first = await aiRespond('whats alliances force of will worth', asker)
    expect(first?.text).toContain('$69.81')
    expect(anthropic).toHaveLength(1)
    expect(anthropic[0].user).toContain('name="Force of Will" game=Magic: The Gathering set="Alliances" (ALL) collector number=28')
    expect(anthropic[0].user).toContain('usd $69.81')

    chatbuf.record(CH, 'bazaarinfo', first!.text)
    chatbuf.record(CH, 'mellen', '!b what set is it i forget')
    model('Force of Will is card #0 in the Alliances set', "that one's from Alliances, card #28")
    const second = await aiRespond('what set is it i forget', asker)
    expect(anthropic[0].user).toContain('set="Alliances" (ALL) collector number=28')
    expect((anthropic[1] as any).last).toContain(`card number 0, ${HINT}`)
    expect(second?.text).toContain('#28')
    // free lookup, so the paid search is never even offered
    expect(anthropic.some((a) => a.tools)).toBe(false)
    expect(getWebSearchesToday()).toBe(before)
  })

  it('a model that keeps denying the card costs one retry, then the lookup answers for it', async () => {
    chatbuf.cleanupChannel(CH)
    model('found nothing - Scryfall\'s got no Magic card named "Alliances Force of Will." Alliances set doesn\'t have it')
    const r = await aiRespond('whats alliances force of will worth', asker)
    expect(anthropic).toHaveLength(2)
    expect(r?.text).toBe('Force of Will, Alliances #28 (uncommon): $69.81')
  })
})
