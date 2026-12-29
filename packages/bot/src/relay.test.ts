import { beforeEach, describe, expect, it } from 'bun:test'
import * as db from './db'
import { checkRead, claimsSaved, dropRelaysFrom, falseRelayClaim, handleRelay, maybeRelay, parseRelay, pruneRelays, relayDropped, relayState, relayTruth, takeRelays, toYou } from './relay'
import { handleCommand } from './commands'

const CH = 'nl_someone'
// what chat typed on 2026-12-29, and what the bot made up
const ASK = 'the next time you see mellen and wollip. can you tell them that i want to play Left 4 Dead 2 with them? Please remember'
const WANT = 'i want to play Left 4 Dead 2 with them'

const rows = () => db.getDb().query('SELECT recipient, message, delivered_at FROM relays ORDER BY id').all() as { recipient: string; message: string; delivered_at: string | null }[]
const ask = (text: string, user = 'dongblob', messageId?: string) => handleRelay(text, { user, channel: CH, messageId })

beforeEach(async () => {
  db.initDb(':memory:')
  for (const u of ['mellen', 'wollip', 'dongblob', 'galeru', 'quietone']) db.logChat(CH, u, 'hi')
  await new Promise((r) => setTimeout(r, 130)) // the chat log flushes every 100ms
})

describe('parseRelay', () => {
  it.each([
    [ASK, ['mellen', 'wollip'], WANT],
    ['next time you see @wollip tell him to eat a gyro', ['wollip'], 'eat a gyro'],
    ['when u see wollip, tell him gg pls', ['wollip'], 'gg'],
    ['hey can you tell wollip that i said hi when you see him?', ['wollip'], 'i said hi'],
    ['tell wollip his deck is bad next time he chats', ['wollip'], 'his deck is bad'],
    ['when wollip comes back tell him the raid is at 8', ['wollip'], 'the raid is at 8'],
    ['when wollip is online again let him know that i won', ['wollip'], 'i won'],
    ['let wollip know the stream is starting', ['wollip'], 'the stream is starting'],
    ['remind mellen to fix the bot', ['mellen'], 'fix the bot'],
    ['leave a message for wollip: call me', ['wollip'], 'call me'],
    ['pass on to wollip that i am out', ['wollip'], 'i am out'],
    ['when you see mellen, wollip and galeru tell them gn', ['mellen', 'wollip', 'galeru'], 'gn'],
    ['next time you see wollip can you ask him if he wants to duo?', ['wollip'], 'if he wants to duo?'],
    ['if you see wollip and then tell him hi', ['wollip'], 'hi'],
  ])('%s', (q, names, text) => expect(parseRelay(q)).toEqual({ names, text, kind: 'tell' }))

  it.each([
    'tell mellen to get good and play deadlock', 'tell me a joke', 'tell us about diablo 5', 'let me know when kripp is live', 'remind me to drink water',
    'you were supposed to tell him that i want to play left 4 dead 2 !', 'when you see it tell me', 'tell everyone LICK wollip', 'let chat know im here',
    'next time you see me say hi', 'something?', 'remember that i main vanessa', 'did you tell mellen?', 'if wollip say something just LICK wollip',
  ])('not one: %s', (q) => expect(parseRelay(q)).toBeNull())
})

describe('any wording', () => {
  const known = (n: string) => ['dongblob', 'wollip', 'mellen'].includes(n)
  it.each([
    ['next time u see dongblob give him a hug for me gachiHug', ['dongblob'], 'give you a hug gachiHug'],
    ['next time you see wollip say hi', ['wollip'], 'say hi'],
    ['the moment you see wollip hug him', ['wollip'], 'hug you'],
    ['when dongblob shows up, wish him a happy birthday from me', ['dongblob'], 'wish you a happy birthday'],
    ['nxt time u see wollip congratulate them on their win', ['wollip'], 'congratulate you on your win'],
    ['say hello to dongblob for me when you see him', ['dongblob'], 'say hello to you'],
    ['give wollip and dongblob a high five next time you see them pls', ['wollip', 'dongblob'], 'give you a high five'],
    ["LICK wollip when he's back", ['wollip'], 'LICK you'],
    ['once wollip is back thank her for the raid', ['wollip'], 'thank you for the raid'],
    ['next time you see wollip praise her deck', ['wollip'], 'praise your deck'],
    ['next time you see wollip give her my regards', ['wollip'], "give you mellen's regards"],
    ['when wollip joins the chat give him a LICK', ['wollip'], 'give you a LICK'],
  ])('%s', (q, names, said) => {
    const p = parseRelay(q, known)!
    expect([p.names, p.kind, toYou(p.text, 'mellen', p.names)]).toEqual([names, 'do', said])
  })
  it('a wording that cannot be turned round is left to quote', () => expect(toYou('hug him because he won', 'mellen', ['wollip'])).toBeNull())

  it.each(['what would wollip do if kripp quit?', 'when is wollip back', 'hug wollip', 'rate my deck later', 'next time you see wollip ban him', 'when was the last time wollip played arena?'])
  ('never read as one: %s', (q) => { expect(parseRelay(q, known)).toBeNull(); expect(maybeRelay(q, known)).toBe(false) })
  it('an odd one goes to the reader', () => expect(maybeRelay('im heading out, wollip gets a big fat gg from me once he wakes up', known)).toBe(true))

  it('the reader is held to the line', () => {
    const line = 'im heading out, wollip gets a big fat gg from me once he wakes up'
    expect(checkRead('{"to":["wollip"],"kind":"tell","text":"a big fat gg"}', line, known)).toEqual({ names: ['wollip'], text: 'a big fat gg', kind: 'tell' })
    for (const bad of ['{"to":["mellen"],"kind":"tell","text":"a big fat gg"}', '{"to":["wollip"],"kind":"tell","text":"you are the best"}', '{"to":[]}', 'sure!', '{"to":"wollip"}', '{"to":["wollip"]}']) expect(checkRead(bad, line, known)).toBeNull()
  })

  it('posted as an act, once', async () => {
    expect(await ask('next time u see dongblob give him a hug for me gachiHug', 'mellen')).toBe("saved. i'll pass that on to dongblob when they next chat here")
    expect(takeRelays(CH, 'dongblob')).toBe('@dongblob mellen asked me to give you a hug gachiHug')
    expect(takeRelays(CH, 'dongblob')).toBeNull()
  })
  it('refused by twitch, it waits again', async () => {
    await ask('next time you see wollip hug him')
    relayDropped(CH, takeRelays(CH, 'wollip')!)
    expect(takeRelays(CH, 'wollip')).toContain('to hug you')
  })
  it('kept word for word when nothing can read it', async () => {
    await ask('next time you see wollip big wave from the whole gang')
    expect(takeRelays(CH, 'wollip')).toBe('@wollip dongblob asked me, for when you showed up: "big wave from the whole gang"')
  })
  it('someone who opted out of emote bits stays out', async () => {
    db.setEmoteOptOut('wollip', true)
    expect(await ask('next time you see wollip LICK him')).toContain('nothing saved for them')
    expect(rows()).toHaveLength(0)
    expect(await ask('next time you see wollip tell him gg')).toContain('saved')
  })
})

describe('saved once, passed on once', () => {
  it('the ask from chat reaches both people, each one time', async () => {
    expect(await handleCommand(`!b ${ASK}`, { user: 'dongblob', channel: CH })).toBe("saved. i'll tell mellen and wollip when they next chat here")
    expect(takeRelays(CH, 'galeru')).toBeNull()
    expect(takeRelays('otherchannel', 'mellen')).toBeNull()
    expect(takeRelays(CH, 'Mellen')).toBe(`@Mellen dongblob asked me to tell you: "${WANT}"`)
    expect(takeRelays(CH, 'mellen')).toBeNull()
    expect(rows().map((r) => [r.recipient, !!r.delivered_at])).toEqual([['mellen', true], ['wollip', false]])
    expect(takeRelays(CH, 'wollip')).toContain(WANT)
    expect(takeRelays(CH, 'wollip')).toBeNull()
  })
  it('asked twice is still one message', async () => {
    await ask(ASK); await ask(ASK)
    expect(rows()).toHaveLength(2)
  })
  it('several messages share a line, and what does not fit waits for the next', async () => {
    for (const u of ['mellen', 'galeru', 'quietone']) await ask(`next time you see wollip tell him ${u} ${'x'.repeat(170)}`, u)
    const first = takeRelays(CH, 'wollip')!
    expect(first.length).toBeLessThanOrEqual(440)
    expect(first).toContain('mellen asked me')
    expect(takeRelays(CH, 'wollip')).toContain('quietone asked me')
    expect(takeRelays(CH, 'wollip')).toBeNull()
  })
  it('says how old an old one is, and drops it after 30 days', async () => {
    await ask('next time you see wollip tell him hi')
    db.getDb().run("UPDATE relays SET created_at = datetime('now', '-3 days', '-1 minute')")
    expect(takeRelays(CH, 'wollip')).toBe('@wollip dongblob asked me 3 days ago to tell you: "hi"')
    db.getDb().run("UPDATE relays SET delivered_at = NULL, created_at = datetime('now', '-31 days')")
    expect(takeRelays(CH, 'wollip')).toBeNull()
    pruneRelays(30)
    expect(rows()).toHaveLength(0)
  })
  it('the streamer by the name chat uses', async () => {
    expect(await ask('next time you see someone tell him hi')).toBeNull()
    expect(await handleRelay('next time you see kripp tell him hi', { user: 'dongblob', channel: 'nl_kripp' })).toContain("i'll tell nl_kripp")
  })
  it('a line twitch refuses goes back to waiting, three times at most', async () => {
    await ask('next time you see wollip tell him hi')
    for (let i = 0; i < 3; i++) {
      const line = takeRelays(CH, 'wollip')!
      expect(line).toContain('"hi"')
      relayDropped(CH, line.replace('@', ''))
      expect(rows()[0].delivered_at).toBeNull()
    }
    expect(takeRelays(CH, 'wollip')).toBeNull()
    expect(relayTruth(relayState('did you tell wollip', 'dongblob', CH))).toContain('NOT passed on')
  })
  it('a mod taking the ask down takes the message with it', async () => {
    await ask('next time you see wollip tell him hi', 'dongblob', 'id1')
    await ask('next time you see mellen tell him hi', 'galeru', 'id2')
    expect(dropRelaysFrom(CH, { messageId: 'id1' })).toBe(1)
    expect(dropRelaysFrom(CH, { sender: 'Galeru' })).toBe(1)
    expect(dropRelaysFrom(CH, {})).toBe(0)
    expect(rows()).toHaveLength(0)
  })
})

describe('never says saved when it was not', () => {
  it.each([
    ['next time you see wolip tell him hi', 'nobody called wolip has chatted here'],
    ['next time you see wollip tell him join www.scam.com', "don't pass on links"],
    ['next time you see wollip tell him kill yourself', 'not passing that on'],
    [`next time you see wollip tell him ${'a'.repeat(201)}`, 'too long'],
    ['next time you see mellen, wollip, galeru and quietone tell them hi', 'too many people'],
  ])('%s', async (q, why) => {
    const r = (await ask(q))!
    expect(r).toContain(why)
    expect(r).toContain('nothing saved')
    expect(rows()).toHaveLength(0)
  })
  it('one known and one unknown name', async () => {
    const r = (await ask('next time you see wollip and wolip tell them hi'))!
    expect(r).toContain("saved. i'll tell wollip")
    expect(r).toContain('nobody called wolip')
    expect(rows()).toHaveLength(1)
  })
  it('a full queue', async () => {
    for (let i = 0; i < 5; i++) await ask(`next time you see wollip tell him ${i}`)
    expect(await ask('next time you see wollip tell him six')).toContain('nothing saved for wollip')
    expect(rows()).toHaveLength(5)
  })
  it('a database that fails', async () => {
    db.getDb().run('DROP TABLE relays')
    expect(await ask('next time you see wollip tell him hi')).toBe("couldn't save that, so i won't be passing it on")
  })
})

describe('what the ai may claim', () => {
  const later = 'you were supposed to tell him that i want to play left 4 dead 2 !'
  const state = (q: string, user = 'dongblob') => relayState(q, user, CH)
  it.each([
    [ASK, 'noted - l4b2 request for mellen and wollip, logged. though wollip seems locked into pokemon mode lately'],
    [later, "mellen, gachiTip incoming - l4d2 request is logged, delivered, and timestamped. the system worked, you just weren't looking at it"],
    ['tell him its cube boy smh', "cube boy noted. relayed. mellen's still MIA though"],
    ['did you tell wollip', "yeah i told him"],
    ['did you tell wollip', "i'll let him know"],
    ['any messages for me', 'message delivered already'],
  ])('nothing held, %s -> blocked: %s', (q, reply) => expect(falseRelayClaim(reply, state(q))).toBe(true))
  it.each([
    ['tell mellen to get good', 'mellen, don blob says get good and go play deadlock'],
    ['did you tell wollip', "no, i haven't told him. nothing was saved"],
    ['tell wollip that everything will be ok', 'wollip, everything will be ok. take the W and log off'],
    ['can u LICK wollip 69 times', '69 licks logged, wollip filed the complaint this time.'],
    ['IDK ask sleepyshaman', 'sleepyshaman already told us that one'],
    ['tell me a joke', 'a proboscis walks into a run. logged.'],
  ])('fine: %s -> %s', (q, reply) => expect(falseRelayClaim(reply, state(q))).toBe(false))
  it('follows what is really held', async () => {
    await ask('next time you see wollip tell him hi')
    expect(state(later).section).toContain('dongblob to wollip: "hi" (still waiting')
    expect(falseRelayClaim("it's saved, i'll tell him when he's back", state(later))).toBe(false)
    expect(falseRelayClaim('already delivered', state(later))).toBe(true)
    takeRelays(CH, 'wollip')
    expect(state(later).section).toContain('passed on 0m ago')
    expect(falseRelayClaim('already delivered', state(later))).toBe(false)
    expect(falseRelayClaim("i'll tell him later", state(later))).toBe(true)
    expect(state('something?', 'wollip').section).toContain('"hi"')
    expect(state('something?', 'galeru').section).toBe('')
  })
  it('"noted" on a remember ask needs a stored note', async () => {
    expect(claimsSaved('noted. nut juice is almond milk, logged permanently', 'commit to your memory that nut juice = almond milk')).toBe(true)
    expect(claimsSaved("noted, won't forget it", "don't forget it")).toBe(true)
    expect(claimsSaved('vanessa main, respect', 'remember that i main vanessa')).toBe(false)
    expect(claimsSaved('yeah, logged that one', 'do you remember that raid')).toBe(false)
  })
})
