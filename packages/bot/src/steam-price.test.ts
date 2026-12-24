// live 2026-12-24, #nl_kripp: "!b how much is l4d2 on steam" got "$9.99", twice, while Steam
// was selling it for $1.99. every price here now comes from Steam's store and nowhere else.
import { beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { dropRestated } from './ai-repeat'
import { fakeSteam } from './steam-fake'
import { titleFit } from './steam-match'
import { isSteamAsk, prefetchSteam, resetSteamCache, steamLine, steamTarget } from './steam-price'
import { findSteamFaults } from './steam-verify'
import { loadStore } from './store'

beforeAll(async () => { await loadStore() })
beforeEach(() => resetSteamCache())
const ask = async (q: string, lines: string[] = [], down = false) => prefetchSteam(q, lines, fakeSteam(down).f)
const line = async (q: string, lines: string[] = []) => { const r = (await ask(q, lines)).result; return r ? steamLine(r) : null }

describe('steam price lookup', () => {
  it('the reported ask gets the sale price', async () => {
    expect(await line('how much is l4d2 on steam')).toBe('Left 4 Dead 2 is $1.99 on Steam right now, 80% off the usual $9.99')
  })

  it.each([
    ['is stardew valley on sale on steam', 'Stardew Valley is $8.99 on Steam right now, 40% off the usual $14.99'],
    ['how much is elden ring', 'ELDEN RING is $38.99 on Steam right now, 35% off the usual $59.99'],
    ['whats the steam price of among us', 'Among Us is $2.99 on Steam right now, 40% off the usual $4.99'],
    ['how much is gta 5 on steam', 'Grand Theft Auto V Enhanced is $14.99 on Steam right now, 50% off the usual $29.99'],
    ['how much is rdr2', 'Red Dead Redemption 2 is $14.99 on Steam right now, 75% off the usual $59.99'],
    ['how much is civ 6 on steam', "Sid Meier's Civilization VI is $5.99 on Steam right now, 90% off the usual $59.99"],
    ['how much is cyberpunk', 'Cyberpunk 2077 is $17.99 on Steam right now, 70% off the usual $59.99'],
    ['is the witcher 3 on sale', 'The Witcher 3: Wild Hunt — Remastered is $19.99 on Steam right now, 60% off the usual $49.99'],
    // not on sale
    ['price of factorio on steam', 'Factorio is $35.00 on Steam, not on sale right now'],
    ['how much is dark souls 3 deluxe edition on steam', 'DARK SOULS III Deluxe Edition is $84.98 on Steam, not on sale right now'],
    // no price to give
    ['how much is cs2 on steam', 'Counter-Strike 2 is free on Steam'],
    ['how much is deadlock on steam', "Deadlock isn't out yet, Steam has no price for it"],
  ])('%s', async (q, want) => { expect(await line(q)).toBe(want) })

  it('an edition Steam search does not list is the base game, said out loud (live, the ask after)', async () => {
    expect(await line('how much is tboi rebirth complete edition right now?'))
      .toBe("The Binding of Isaac: Rebirth is $4.94 on Steam right now, 67% off the usual $14.99. that's the base game, i couldn't find a price for the complete edition")
  })

  it('a lookalike title is a miss, never another game', async () => {
    expect(await line('how much is half life 3 on steam')).toContain('couldn\'t find "half life 3" on Steam')
    expect(await line('how much is minecraft on steam')).toContain('couldn\'t find "minecraft"')
    expect(titleFit('left 4 dead 3', 'Left 4 Dead 2', true)).toBe(0)
    expect(titleFit('divine orb', 'Divine Orbit', false)).toBe(0)
  })

  it('"that" is the game chat just named; with nothing named it asks which', async () => {
    expect(await line('how much is that on steam', ['stardew valley'])).toContain('$8.99')
    expect(await line('how much is that on steam')).toContain('which game?')
  })

  it('Steam down: it says it could not check, with no price', async () => {
    const r = await ask('how much is l4d2 on steam', [], true)
    expect(r.result!.unavailable).toBe(true)
    expect(steamLine(r.result!)).toContain("couldn't check Steam")
    expect(r.section).not.toMatch(/\$\d/)
    // a failure is not remembered
    expect(await line('how much is l4d2 on steam')).toContain('$1.99')
  })

  it('an answer that is not US dollars is not a price', async () => {
    const f = (async () => new Response(JSON.stringify({ items: [{ type: 'app', id: 550, name: 'Left 4 Dead 2', price: { currency: 'EUR', initial: 975, final: 195 } }] }))) as unknown as typeof fetch
    expect(steamLine((await prefetchSteam('how much is l4d2 on steam', [], f)).result!)).not.toContain('195')
  })

  it('asks that are not about a game price never reach Steam', async () => {
    for (const q of ['how much is a big mac', 'how much is steam vents', 'how much is a divine orb in path of exile 2', 'whats on steam', 'how do i open steam']) {
      expect([q, (await ask(q)).result]).toEqual([q, null])
    }
    for (const q of ['how much is a 5090', 'cheap casio watch with keyboard', 'how much damage does vanessa do', 'who is kripp']) expect([q, steamTarget(q)]).toEqual([q, null])
    expect(isSteamAsk('how much is steam vents')).toBe(false)
    expect(isSteamAsk('how much is l4d2 on steam')).toBe(true)
  })

  it('one request for a priced game, kept for a few minutes only', async () => {
    const { f, calls } = fakeSteam()
    await prefetchSteam('how much is l4d2 on steam', [], f)
    await prefetchSteam('how much is l4d2 on steam', [], f)
    expect(calls).toHaveLength(1)
  })
})

describe('a reply is held to what Steam said', () => {
  const Q = 'how much is l4d2 on steam'
  const faults = async (reply: string, q = Q) => findSteamFaults(reply, q, (await ask(q)).result)

  it('passes true replies', async () => {
    for (const t of ['Left 4 Dead 2 is $1.99 on Steam right now, 80% off the usual $9.99', "l4d2's $1.99, 80% off, you save $8", '$1.99, down from $9.99', 'two bucks basically, $1.99 on sale']) {
      expect([t, await faults(t)]).toEqual([t, []])
    }
    expect(await faults('Factorio is $35, never on sale', 'price of factorio on steam')).toEqual([])
    expect(await faults("Factorio's $35.00, not on sale", 'price of factorio on steam')).toEqual([])
    expect(await faults('Counter-Strike 2 is free', 'how much is cs2 on steam')).toEqual([])
  })

  it('catches the reported reply and the other wrong answers the old bot gave in replays', async () => {
    for (const t of [
      'Based on what I know: Left 4 Dead 2 is $9.99 on Steam. l4d2 is $9.99 on Steam ;', "l4d2's $9.99 on steam.",
      "it's free to play now, has been since 2022", '$1.99 on Steam, 75% off', '$1.99 on Steam until January 4', '$1.99, not on sale', '1,93 euros', 'around $5', 'cheap, go get it',
    ]) expect([t, (await faults(t)).length > 0]).toEqual([t, true])
    expect(await faults('Factorio is $35.00, on sale now', 'price of factorio on steam')).toEqual(['that it is on sale'])
  })

  it('no lookup answer means no price at all', async () => {
    const down = (await ask(Q, [], true)).result
    expect(findSteamFaults('probably $9.99', Q, down)).toEqual(['$9.99'])
    expect(findSteamFaults("couldn't check Steam just now", Q, down)).toEqual([])
    expect(findSteamFaults('anything, $5', 'hi', null)).toEqual([])
  })
})

describe('one fact, once', () => {
  it('the reported reply says it once and ends clean', () => {
    expect(dropRestated('Based on what I know: Left 4 Dead 2 is $9.99 on Steam. l4d2 is $9.99 on Steam ;')).toBe('Based on what I know: Left 4 Dead 2 is $9.99 on Steam.')
    expect(dropRestated('l4d2 is $1.99 on Steam ; Left 4 Dead 2 is $1.99 on Steam right now, 80% off')).toBe('Left 4 Dead 2 is $1.99 on Steam right now, 80% off')
  })

  it('leaves replies that say something new, and chat bits, alone', () => {
    for (const t of [
      'Left 4 Dead 2 is $1.99 on Steam. l4d1 is $9.99 on Steam', 'Left 4 Dead 2 is $1.99. it was $9.99 last month', 'no. no no. no',
      'LICK wollip. LICK wollip. LICK wollip', 'Hades is $5. Hades 2 is $18', 'it deals 40 burn. it deals 40 poison', 'one sentence only',
    ]) expect([t, dropRestated(t)]).toEqual([t, null])
  })
})
