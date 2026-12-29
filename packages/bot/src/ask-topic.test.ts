import { beforeAll, describe, expect, it } from 'bun:test'

const { loadStore } = await import('./store')
const { askTopic, isCardGame, offBazaar, stillAnswers, topicLine, withoutBazaar } = await import('./ask-topic')

beforeAll(async () => { await loadStore() })

describe('askTopic', () => {
  // real asks from #nl_kripp that were answered as Bazaar questions, or refused as "not a Bazaar" one
  it.each([
    'does mcdonalds have a spy x family promo going on in america?',
    'is it wrong to drink 4 liters of water each day?',
    'is fight club actually a movie about mellen?',
    'where can I get different nut juices?',
    'what if i want to die?',
    'hey wtf did kripp play yesterday',
    'who are the rest of the apostles in this offline chat?',
    'why does weed cause anxiety and panic attacks to some people?',
    'how much you think an entry level M6 Mac would cost?',
  ])('something else: %s', (q) => expect(offBazaar(askTopic(q))).toBe(true))

  it.each([
    'What type has been most dominant in Gym Leader Challenge format in PTCG?',
    'M8 against VIT in rocket league - who will win?',
    'how many rares are in the standard booster pack for murders at karlov',
    'whats the hottest simic deck now',
    'is that enchantment any good in mtg',
    'which hero in deadlock is the best',
    'whats an interesting fact about minecraft we can share with our visiting friends',
  ])('another game: %s', (q) => expect(askTopic(q)).toBe('game'))

  it.each([
    'jules tips', 'what is the most broken dragons board', 'is double whammy still good?', 'whats the longest item name in bazaar?',
    'best enchantment on outlands terror?', 'what does new Sunlight Spear do', 'dooley with mak, karnok or the dragons?', 'is stelle good for Pogboscis builds?',
    'is the bazaar better than hearthstone',
  ])('the bazaar: %s', (q) => expect(askTopic(q)).toBe('bazaar'))

  // no name in it, but a Bazaar reading: these keep the card data and the rules that go with it
  it.each([
    'what do you think of torch and calcinator being in the same build?', 'refractor winrate after day 10', 'what rage skill do?',
    'which of the cards got nerfed the most in the new patch, which got buffed the most.', 'what is the item that increase catalist value ?',
    'no shield or regen just burn and briefcase', 'runic glaive',
  ])('still open to the bazaar: %s', (q) => expect(offBazaar(askTopic(q))).toBe(false))

  it('"that card" is about what chat just said', () => {
    const q = 'any use for that card?'
    expect(askTopic(q, ['time to rip another star trek pack', 'Peace in Our Time'])).toBe('game')
    expect(askTopic(q, ['just got Double Whammy'])).toBe('bazaar')
    expect(askTopic(q)).toBe('open')
    expect(topicLine('game', ['x'])).toContain('Referent')
    expect(topicLine('open', [])).toBe('')
  })

  it('on a Bazaar stream a shared word more likely means the game', () => {
    const q = 'does gizmo thing beat burst damage'
    expect(offBazaar(askTopic(q, [], true))).toBe(false)
  })

  it('knows card game talk', () => {
    for (const t of ['time to rip another star trek pack', 'opened 3 booster boxes', 'my commander precon is mtg']) expect(isCardGame(t)).toBe(true)
    for (const t of ['pack it up boys', 'open the door', 'he ripped that vape']) expect(isCardGame(t)).toBe(false)
  })
})

describe('withoutBazaar', () => {
  const cut = (reply: string, said = 'x', t: 'game' | 'world' | 'open' = 'world') => withoutBazaar(reply, t, said)

  it('the live reply has nothing left worth posting', () => {
    const r = "Star Trek pack, Peace in Our Time - that's not a Bazaar card, that's TCG pulls. no Stelle synergy for it, sorry"
    const kept = cut(r, 'any use for that card? Peace in Our Time', 'game')!
    expect(kept).not.toMatch(/bazaar|synergy/i)
    expect(stillAnswers(kept, r)).toBe(false)
  })

  it.each([
    ["114514 is internet numerology, slang from a Japanese goroawase reading, became an all-purpose troll number. not bazaar lore, just a meme you dropped", '114514 is internet numerology, slang from a Japanese goroawase reading, became an all-purpose troll number.'],
    ["that's not a bazaar question and i'm not brushing it off - if you want to die right now, please call or text 988 (US), it's free and it's people, not a bot", "if you want to die right now, please call or text 988 (US), it's free and it's people, not a bot"],
    ["window gives your eyes a horizon to match it. no bazaar data fixes motion sickness", 'window gives your eyes a horizon to match it.'],
  ])('keeps the answer, drops the aside: %s', (reply, want) => {
    const kept = cut(reply)!
    expect(kept).toBe(want)
    expect(stillAnswers(kept, reply)).toBe(true)
  })

  it('leaves replies alone when the ask is about the bazaar, the bot, or simply names what is on stream', () => {
    expect(cut("that's not a bazaar card", 'is this a bazaar card')).toBeNull()
    expect(cut('bazaardb.gg, all of it', 'where do you get your data')).toBeNull()
    expect(cut("he's on The Bazaar right now", 'what is he playing')).toBeNull()
    expect(cut("there's no Bazaar card by that name", 'runic glaive', 'open')).toBeNull()
    expect(cut('crit builds are fine', 'x')).toBeNull()
    expect(cut("not a bazaar question, please call or text 988", 'what if i want to die')).toBeNull()
  })
})
