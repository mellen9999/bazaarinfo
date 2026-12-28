import { beforeEach, describe, expect, it } from 'bun:test'
import * as db from './db'
import { NOT_FOUND, verifyHistory } from './history-verify'

// every case is a real miss from chat, with made-up names
const CH = 'testchan'
const NOW = Date.parse('2026-12-20T20:00:00Z')
const say = (user: string, message: string, at: string) => db.getDb().run('INSERT INTO chat_messages (channel, username, message, created_at) VALUES (?, ?, ?, ?)', [CH, user, message, at])
const check = (text: string, query: string, o: { asker?: string; context?: string } = {}) =>
  verifyHistory({ text, query, asker: o.asker ?? 'pondkeeper', channel: CH, context: o.context ?? '', now: NOW })

beforeEach(() => {
  db.initDb(':memory:')
  say('pondkeeper', 'my throat is sore today', '2026-12-01 18:00:00')
  say('pondkeeper', 'who has the best aquatic build', '2026-12-20 19:45:00')
  say('mossy_oak', 'i found the lost dragon quest in the swamp', '2026-12-20 19:58:00')
  say('mossy_oak', 'flamingos are the best bird', '2026-12-13 20:00:00')
})

describe('what a chatter said', () => {
  it('leaves a claim their own line backs', () => {
    expect(check('you asked about the best aquatic build, so go with that', 'what did i ask')).toBeNull()
    expect(check('mossy_oak said flamingos are the best bird', 'what did mossy_oak say')).toBeNull()
    expect(check('mossy_oak said "flamingos are the best bird"', 'quote mossy_oak')).toBeNull()
  })
  it('cuts a line nobody typed', () => {
    expect(check('you said you hate wizard hats and purple capes.', 'what do you know about me')!.text).toBe(NOT_FOUND)
    expect(check('kripp is live. mossy_oak said "pyg is trash and always was".', 'what did mossy_oak say')!.text).toBe('kripp is live.')
  })
  it("never credits one chatter with another's line", () => {
    expect(check('pondkeeper found it. you said the lost dragon quest was in the swamp.', 'who found the quest')!.faults[0]).toContain('pondkeeper never typed')
  })
  it("the bot's own old reply is not proof", () => {
    const context = 'Your recent responses (never repeat):\n- "you said wizard hats and purple capes"\n> you: you said wizard hats and purple capes\njust now: "hi" → you: "you said wizard hats and purple capes"'
    expect(check('you said wizard hats and purple capes', 'what did i say', { context })).not.toBeNull()
  })
  it('a line shown in the context backs its own author only', () => {
    const context = 'Chat history (mossy_oak):\n[60d ago, 2026-10-21] mossy_oak: wizard hats look great with purple capes'
    expect(check('mossy_oak said wizard hats go with purple capes', 'mossy_oak hats?', { context })).toBeNull()
    expect(check('you said wizard hats go with purple capes', 'hats?', { context })).not.toBeNull()
  })
  it('questions, what-ifs and the streamer are left alone', () => {
    for (const t of ['did you say wizard hats and purple capes?', 'if you said wizard hats and purple capes i would laugh', 'the movie said wizard hats and purple capes', 'what you said about wizard hats and purple capes is fair']) expect(check(t, 'hm')).toBeNull()
    expect(check('mossy_oak said wizard hats and purple capes', 'what would mossy_oak say about hats')).toBeNull()
  })
  it('keeps the good front half of a sentence', () => {
    expect(check('go aquatic with a lifesteal weapon, you said wizard hats and purple capes', 'build?')!.text).toBe('go aquatic with a lifesteal weapon')
  })
})

describe('a quote pinned on someone', () => {
  it('is cut when nobody typed it', () => {
    expect(check(`born in 1996, so 30 right now - a decade past "peak pond era" and you're still fine with it.`, 'how old is that actor')!.text).toBe('born in 1996, so 30 right now')
    expect(check('go aquatic for now, so is your "wizard hat phase"', 'build?')!.faults[0]).toContain('wizard hat phase')
    expect(check('"purple capes forever" - your line', 'quote?')!.text).toBe(NOT_FOUND)
  })
  it('an old line typed to the bot is proof too', () => {
    db.getOrCreateUser('pondkeeper')
    db.logAsk({ user: 'pondkeeper', channel: CH }, 'whos the wettest?', 'you', 1, 1)
    db.flushWrites()
    expect(check(`"whos the wettest" - that's your line, i just borrowed it`, 'hm')).toBeNull()
    expect(check('you said whos the wettest once', 'hm')).toBeNull()
  })
  it('stays when they did, and titles and turns of phrase are left alone', () => {
    expect(check('fair, your "best aquatic build" is a classic', 'hi')).toBeNull()
    for (const t of ['you want "Gimme Shelter" by the stones', '"digital suicide" if you\'re not feeling generous', 'the general\'s "enhanced immersion" pitch, probably', 'call it "plant-based plus regret"']) expect(check(t, 'hm')).toBeNull()
  })
})

describe('how often', () => {
  it('a count nobody counted is cut', () => {
    expect(check("aquatic is fine. you've mentioned your sore throat 12 times.", 'hi')!.text).toBe('aquatic is fine.')
    expect(check("one for every time you've said sore throat", 'why three?')!.text).toBe(NOT_FOUND)
  })
  it('a count from the logs stays', () => {
    const context = 'pondkeeper stats (All-time, counted by code): 900 total messages, "throat" appears in 12 messages'
    expect(check("you've said throat 12 times", 'how many times did i say throat', { context })).toBeNull()
  })
  it('counts that are not about what someone said are untouched', () => {
    expect(check('it triggers 3 times per fight', 'how does it work')).toBeNull()
  })
})

describe('how long ago', () => {
  it('a real age stays, a made-up one is cut', () => {
    expect(check('mossy_oak mentioned flamingos 7 days ago', 'when did mossy_oak mention flamingos')).toBeNull()
    expect(check('mossy_oak mentioned flamingos 77 days ago', 'when did mossy_oak mention flamingos')!.faults[0]).toContain('77 days ago')
    expect(check('you asked that 15 minutes ago', 'did i ask that')).toBeNull()
  })
  it('nobody is gone for months two minutes after typing', () => {
    const r = check('mossy_oak has been absent for 112 days', 'where is mossy_oak')!
    expect(r.text).toBe(NOT_FOUND)
    expect(r.faults[0]).toContain('2m ago')
  })
})

describe('names, logs and known people', () => {
  it('"say my name" is never answered with someone else', () => {
    expect(check('mossy_oak, obviously', 'say my name', { context: '> mossy_oak: hello' })!.text).toBe('pondkeeper')
    expect(check('pondkeeper', 'say my name', { context: '> mossy_oak: hello' })).toBeNull()
  })
  it('chat logs are never denied', () => {
    for (const t of ["there's no literal log, it's a memo.", "i don't keep per-user logs", "i can't access chat logs"]) expect(check(t, 'show the log')).not.toBeNull()
    expect(check("can't find that in the logs", 'show the log')).toBeNull()
    expect(check('no logs for that day', 'show the log')).toBeNull()
  })
  it('a chatter with lines here is never a stranger', () => {
    expect(check('never heard of mossy_oak', 'who is mossy_oak')!.text).toBe('mossy_oak chats here, last typed 2m ago, 14:58 ET')
  })
})
