// path of exile 2 ownership in the prompt: when poe2 owns an ask (it names the game, or the
// channel is live on it) its data goes in at the never-evict tier and the Bazaar's does NOT
// ride along; when it doesn't, nothing changes for the home game.
import { describe, it, expect, beforeAll } from 'bun:test'
import { initDb } from './db'
import { loadStore } from './store'
import { buildUserMessage } from './ai-build'
import { setChannelGame } from './ai-cache'
import { __setPoe2Cards } from './poe2'
import { __setPoe2Prices } from './poe2-prices'
import { __setPoe2Patch } from './poe2-patch'

beforeAll(async () => {
  initDb(':memory:')
  await loadStore()
  __setPoe2Cards([
    { n: 'Headhunter', k: 'unique', b: 'Belt (Heavy Belt)', r: '50', x: '+(40-60) to maximum Life' },
    { n: 'Rage', k: 'gem', x: 'builds rage when you hit' },
    { n: 'Stormweaver', k: 'ascendancy', b: 'Sorceress', x: 'notables: Constant Gale' },
    { n: 'Spark', k: 'gem', b: 'intelligence', x: 'sparking projectiles' },
  ])
  __setPoe2Patch([{
    id: 683, v: '1.0.0', d: '2026-12-08', title: '1.0.0 Patch Notes',
    lines: [{ h: 'Skill Changes > Elemental Skill Changes', t: 'Spark: Projectiles fired at the same time can Hit the same target no more than once every 1 second (previously 0.66 seconds).' }],
  }])
  setChannelGame('poe2live', 'Path of Exile 2')
  setChannelGame('bazaarlive', 'The Bazaar')
  setChannelGame('poe1live', 'Path of Exile')
})

const ask = (q: string, channel: string) => buildUserMessage(q, { user: 'tester', channel })
const names = (r: ReturnType<typeof ask>) => r.contextSections.map((s) => s.name)

describe('poe2 ownership in the prompt', () => {
  it('live on poe2: an unnamed unique ask gets the poe2 section and counts as grounded', () => {
    const r = ask('what does headhunter do', 'poe2live')
    expect(names(r)).toContain('poe2')
    expect(r.text).toContain('Headhunter — poe2 unique')
    expect(r.hasGameData).toBe(true)
  })

  it('naming poe2 is enough from any channel, bazaar stream included', () => {
    const r = ask('what does headhunter do in poe2', 'bazaarlive')
    expect(names(r)).toContain('poe2')
  })

  it('an entity only poe2 has claims the ask with no game named', () => {
    expect(names(ask('is stormweaver any good', 'bazaarlive'))).toContain('poe2')
  })

  it('no poe2 signal, no poe2 section: a bazaar stream and a PoE1 stream are untouched', () => {
    expect(names(ask('what does headhunter do', 'bazaarlive'))).not.toContain('poe2')
    expect(names(ask('what does headhunter do', 'poe1live'))).not.toContain('poe2')
  })

  it('naming the bazaar opts out, even on a poe2 stream', () => {
    expect(names(ask('what does rage do in the bazaar', 'poe2live'))).not.toContain('poe2')
  })

  it('the Bazaar glossary / Karnok lines do not compete when poe2 owns "rage"', () => {
    const r = ask('what does rage do', 'poe2live')
    expect(names(r)).toContain('poe2')
    expect(r.text).toContain('Rage — poe2 skill gem')
    expect(r.text).not.toContain('Karnok')
    expect(r.text).not.toMatch(/Keyword rules/)
    // …and the same word on a bazaar stream is still the bazaar's
    const b = ask('what does rage do', 'bazaarlive')
    expect(names(b)).not.toContain('poe2')
    expect(b.text).toContain('Karnok')
  })

  it('a bazaar entity that poe2 cannot claim wins the collision on a live poe2 stream', () => {
    const r = ask('what does vanessa do', 'poe2live')
    expect(names(r)).not.toContain('poe2')
    expect(r.text).toContain('Vanessa')
  })

  it('a bazaar entity named alongside poe2 is dropped — poe2 named wins', () => {
    const r = ask('what does vanessa do in poe2', 'bazaarlive')
    expect(r.text).not.toContain('Vanessa: base hero')
  })

  it('a poe2 ask with no matched data adds NO section and does not claim to be grounded', () => {
    const r = ask('what does the new act 5 boss drop in poe2', 'bazaarlive')
    expect(names(r)).not.toContain('poe2')
    expect(names(r)).not.toContain('poe2Prices')
    expect(r.hasGameData).toBe(false)
  })

  it('never-evict tier: the poe2 section survives a crowded prompt', () => {
    const r = ask('what does headhunter do in poe2', 'poe2live')
    expect(r.contextSections.find((s) => s.name === 'poe2')?.len).toBeGreaterThan(50)
  })

  it('an econ ask on a live stream adds the prices section only when the market has data', () => {
    __setPoe2Prices(null)
    expect(names(ask('how much is a divine', 'poe2live'))).not.toContain('poe2Prices')
    __setPoe2Prices({
      fetchedAt: Date.now(), league: 'Conquerors of Wraeclast', primary: 'divine', rates: { exalted: 1056, chaos: 35.44 },
      items: [{ id: 'divine', n: 'Divine Orb', v: 1 }],
    })
    const r = ask('how much is a divine', 'poe2live')
    expect(names(r)).toContain('poe2Prices')
    expect(r.text).toContain('1 divine = 35.4 chaos = 1056 exalted')
    expect(r.hasGameData).toBe(true)
    __setPoe2Prices(null)
  })

  it('a change ask gets the patch-note section at the never-evict tier, ahead of the card', () => {
    const r = ask('was spark nerfed in 1.0', 'poe2live')
    expect(names(r)).toContain('poe2Patch')
    expect(names(r).indexOf('poe2Patch')).toBeLessThan(names(r).indexOf('poe2'))
    expect(r.text).toContain('PoE2 patch notes (GGG; 1.0.0 posted 2026-12-08)')
    expect(r.text).toContain('Spark: Projectiles fired at the same time')
    expect(r.hasGameData).toBe(true)
    expect(r.contextSections.find((s) => s.name === 'poe2Patch')?.len).toBeGreaterThan(100)
  })

  it('naming poe2 is enough for the patch section from any channel', () => {
    expect(names(ask('was spark nerfed in poe2 1.0', 'bazaarlive'))).toContain('poe2Patch')
  })

  it('no change intent, no patch section; no match, no patch section', () => {
    expect(names(ask('what does spark do', 'poe2live'))).not.toContain('poe2Patch')
    expect(names(ask('was the zebra boss nerfed in poe2 1.0', 'poe2live'))).not.toContain('poe2Patch')
  })

  it('the home game is untouched: no poe2 signal, no patch section', () => {
    expect(names(ask('was spark nerfed in 1.0', 'bazaarlive'))).not.toContain('poe2Patch')
  })

  it('the verified PoE2 KNOWLEDGE line rides a poe2 ask', () => {
    const r = ask('when did poe2 1.0 come out', 'bazaarlive')
    expect(r.text).toContain('PoE2: Grinding Gear Games')
    expect(r.text).toContain('2026-12-11')
  })
})
