// the l4d2 chat of 2026-12-24, word for word, through the same call chat uses, with a stubbed
// model and Steam: whatever the model says, the price that ships is Steam's, once.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'

process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
delete process.env.WEB_SEARCH_DAILY_CAP

const { initDb, getWebSearchesToday } = await import('./db')
const { loadStore } = await import('./store')
const { enableAiForChannel } = await import('./ai-cache')
const { resetHardStopForTests } = await import('./ai-http')
const { resetMtgCache } = await import('./mtg-api')
const { resetSteamCache } = await import('./steam-price')
const { fakeSteam } = await import('./steam-fake')
const { tryAiRespond } = await import('./commands-reply')
const chatbuf = await import('./chatbuf')

const CH = 'steame2e'
const REPORTED = 'Based on what I know: Left 4 Dead 2 is $9.99 on Steam. l4d2 is $9.99 on Steam ;'
const realFetch = globalThis.fetch
let sent: { tools: boolean; user: string }[] = []

/** the model says these in turn; steam is the fake one and may be down */
function world(says: string[], down = false) {
  const steam = fakeSteam(down)
  sent = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('steampowered.com')) return steam.f(url as any, init)
    const body = String(url).includes('anthropic.com') ? JSON.parse(String(init?.body)) : null
    if (!body || !JSON.stringify(body.messages).includes('[USER]')) return new Response('{}', { status: 404 })
    sent.push({ tools: !!body.tools, user: String(body.messages[0].content) })
    return new Response(JSON.stringify({ content: [{ type: 'text', text: says[Math.min(sent.length, says.length) - 1] }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200 })
  }) as unknown as typeof fetch
}
let asker = 0 // the same person asking the same thing three times running is ignored on purpose
const say = async (q: string) => {
  const user = `mellen${asker++}`
  chatbuf.record(CH, user, `!b ${q}`)
  return tryAiRespond(q, { user, channel: CH, isMod: true } as any)
}

beforeAll(async () => {
  initDb(':memory:')
  await loadStore()
  resetHardStopForTests()
  resetMtgCache([{ code: 'all', name: 'Alliances' }])
  enableAiForChannel(CH, false)
})
beforeEach(() => { chatbuf.cleanupChannel(CH); resetSteamCache() })
afterAll(() => { globalThis.fetch = realFetch })

describe('!b how much is l4d2 on steam', () => {
  it('the exact reply that shipped is replaced by the sale price, said once, ending clean', async () => {
    world([REPORTED])
    const before = getWebSearchesToday()
    expect(await say('how much is l4d2 on steam')).toBe('Left 4 Dead 2 is $1.99 on Steam right now, 80% off the usual $9.99')
    // one plain model call: no paid search, no paid retry
    expect(sent).toHaveLength(1)
    expect(sent[0].tools).toBe(false)
    expect(getWebSearchesToday()).toBe(before)
    // the model had the live price in front of it, and no Magic card note to trip over
    expect(sent[0].user).toContain('Left 4 Dead 2 is $1.99 on Steam right now, 80% off the usual $9.99')
    expect(sent[0].user).not.toContain('Scryfall')
  })

  it('a right answer ships in the model\'s own words, with a repeat cut', async () => {
    world(['Left 4 Dead 2 is $1.99 on Steam, 80% off. l4d2 is $1.99 on Steam ;'])
    expect(await say('how much is l4d2 on steam')).toBe('Left 4 Dead 2 is $1.99 on Steam, 80% off.')
  })

  it('Steam down: no price, and no guess', async () => {
    world([REPORTED], true)
    expect(await say('how much is l4d2 on steam')).toBe("couldn't check Steam just now, so no price from me. ask again in a minute")
    expect(sent[0].tools).toBe(false)
  })

  it('a game at full price is not called a sale', async () => {
    world(['Factorio is on sale for $24.50 on Steam'])
    expect(await say('how much is factorio on steam')).toBe('Factorio is $35.00 on Steam, not on sale right now')
  })
})
