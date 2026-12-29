// plain questions reach the AI; names, half names and typos still get their card. real card data
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'

process.env.ANTHROPIC_API_KEY = 'sk-ant-test'
delete process.env.WEB_SEARCH_DAILY_CAP

const db = await import('./db')
const { loadStore } = await import('./store')
const { enableAiForChannel } = await import('./ai-cache')
const { resetHardStopForTests } = await import('./ai-http')
const chatbuf = await import('./chatbuf')
const { handleCommand } = await import('./commands')
const { asksAbout, asksWhatItIs, couldMean, namesTitle } = await import('./lookup-shape')

const CH = 'shape'
const SAID = 'small programs that work out light and shadow in a game'
const realFetch = globalThis.fetch
let asked = 0
let n = 0
const ask = (q: string) => handleCommand(`!b ${q}`, { user: `viewer_${++n}`, channel: CH })

beforeAll(async () => { db.initDb(':memory:'); await loadStore(); resetHardStopForTests(); enableAiForChannel(CH, false) })
beforeEach(() => {
  asked = 0
  chatbuf.cleanupChannel(CH)
  globalThis.fetch = (async (url: string) => {
    if (!String(url).includes('anthropic.com')) return new Response('{}', { status: 500 })
    asked++
    return new Response(JSON.stringify({ content: [{ type: 'text', text: SAID }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200 })
  }) as unknown as typeof fetch
})
afterAll(() => { globalThis.fetch = realFetch })

describe('general questions', () => {
  for (const q of ['what are shaders', 'shaders', 'what are speedruns', 'what is love', 'what is steam', 'what is mars', 'what is a server',
    'what is discord', 'what is golf', 'what is heavy metal', 'what is lord of the rings', 'is coffee a drug?', 'where is the moon', 'show me shaders', 'define shader']) {
    it(`"${q}" is answered, not looked up`, async () => {
      chatbuf.record(CH, 'someone', 'it runs very good and with shaders')
      const r = await ask(q)
      expect(asked).toBeGreaterThan(0)
      expect(r).toContain('light and shadow')
    })
  }
})

describe('card lookups', () => {
  for (const [q, card] of [['what is boomerang', 'Boomerang ['], ["what's a boomerang", 'Boomerang ['], ['what is gold boomerang', 'Boomerang ['], ['what is fiery boomerang', '[Boomerang - Fiery]'],
    ['what is runic axe', 'Runic Great Axe'], ['what is dream pearl', 'Dreampearl'], ['what is coffee', 'Coffee ['], ['moose', 'Staff of the Moose'], ['steam', 'Steam Ladle'],
    ['vanessa flying fish medium item', 'Flying Fish'], ["what is dooley's crane", 'Crane ['], ['where is athanor', 'Athanor'], ['boomrang', 'did you mean: Boomerang'], ['what is iceburg', 'did you mean: Iceberg'],
    ['refridgerator', 'did you mean: Refrigerator'], ['karacal', 'did you mean: Caracal'], ['bulb', 'did you mean: Lightbulb'], ['reagent', 'did you mean: ']]) {
    it(`"${q}" still finds it`, async () => {
      expect(await ask(q)).toContain(card)
      expect(asked).toBe(0)
    })
  }

  it('a word chat uses is not read as a slip of a card name', async () => {
    expect(await ask('what is an iceburg')).toContain('Iceberg')
    for (const u of ['a1', 'b2', 'c3']) db.logChat(CH, u, 'the iceburg place downtown')
    db.flushWrites()
    expect(await ask('what is an iceburg')).toContain('light and shadow')
  })
})

describe('the shapes', () => {
  it('reads a question however it opens', () => {
    for (const q of ['what are shaders', 'whats a shader', 'wat r shaders', "what're shaders", 'so what exactly are shaders', 'define irony', 'meaning of irony', 'shaders meaning']) expect(asksWhatItIs(q)).toBe(true)
    for (const q of ['is coffee a drug', 'do sharks sleep', 'why do cats purr']) expect(asksAbout(q)).toBe(true)
    for (const q of ['boomerang', 'what is the item moose', 'shark claws', 'is boomerang']) expect(asksWhatItIs(q) || asksAbout(q)).toBe(false)
  })
  it('a name is the whole name, not letters inside it', () => {
    expect(namesTitle('steam', 'Steam Ladle')).toBe(false)
    expect(namesTitle('crow nest', "Crow's Nest")).toBe(true)
    expect(namesTitle('banana', 'Bandana', false)).toBe(false)
    expect(couldMean('shaders', "Knightshade's Package")).toBe(false)
    expect(couldMean('love', 'Fingerless Gloves')).toBe(false)
    expect(couldMean('boat', 'Rowboat')).toBe(true)
  })
})

describe('no paid search for an ask a card used to answer', () => {
  const bodies = async (q: string) => {
    const seen: any[] = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (!String(url).includes('anthropic.com')) return new Response('{}', { status: 500 })
      seen.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ content: [{ type: 'text', text: SAID }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200 })
    }) as unknown as typeof fetch
    await ask(q)
    return seen
  }
  it('turned away from a card or a guess: answered with no search tool', async () => {
    for (const q of ['what are shaders', 'what is steam', 'what is discord']) {
      const b = await bodies(q)
      expect(b.length).toBeGreaterThan(0)
      expect(b.some((x) => x.tools)).toBe(false)
    }
  })
  it('one that always went to the AI keeps its search', async () => {
    for (const q of ['what is linux', 'what is a podcast']) expect((await bodies(q)).some((x) => x.tools)).toBe(true)
  })
})
