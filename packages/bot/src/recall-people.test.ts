import { beforeEach, describe, expect, it } from 'bun:test'
import * as db from './db'
import { buildChatRecall } from './ai-build-recall'
import { buildChatStr } from './ai-build-chat'
import { etAt, rowTs } from './chat-span'

const CH = 'recallchan'
const say = (user: string, message: string, at: string) => db.getDb().run('INSERT INTO chat_messages (channel, username, message, created_at) VALUES (?, ?, ?, ?)', [CH, user, message, at])
const ago = (min: number) => rowTs(Date.now() - min * 60_000)
const DAY = 1440

beforeEach(() => {
  db.initDb(':memory:')
  say('filler', 'the oldest line held here', ago(29 * DAY))
  for (let i = 0; i < 25; i++) say('mossy_oak', `swamp thought number ${i} about frogs`, ago(20 * DAY - i))
  say('mossy_oak', 'the frog king is my favourite', rowTs(etAt(Date.now(), 1, 12)))
  say('pondkeeper', 'i said pogfrog once', ago(3 * DAY))
})

describe('questions about a person or the past always search', () => {
  it('last seen / quote / logs / who said now trigger, with a date on every line', () => {
    for (const q of ['when was mossy_oak last seen', 'quote mossy_oak', 'logs of mossy_oak frogs', 'thoughts on mossy_oak?']) {
      const out = buildChatRecall(q, CH, 'pondkeeper')
      expect(out).toContain('mossy_oak')
      expect(out).toMatch(/last typed here .*(?:\d{4}-\d\d-\d\d|ET)/)
      expect(out).toMatch(/\[\d+[dhm] ago, (?:\d{4}-\d\d-\d\d|\d\d:\d\d ET)\] mossy_oak:/)
    }
  })
  it('yesterday means yesterday only', () => {
    const out = buildChatRecall('what did mossy_oak say yesterday', CH, 'pondkeeper')
    expect(out).toContain('the frog king is my favourite')
    expect(out).not.toContain('swamp thought')
  })
  it('"what did i miss" and "tell me" are not about the asker', () => {
    const out = buildChatRecall('what did i miss yesterday', CH, 'pondkeeper')
    expect(out).toContain('mossy_oak: the frog king')
    expect(buildChatRecall('tell me what chat said yesterday', CH, 'pondkeeper')).toContain('the frog king')
  })
  it('nothing found is said, never left blank', () => {
    expect(buildChatRecall('what did mossy_oak say 5 days ago', CH, 'pondkeeper')).toContain('nothing logged from mossy_oak')
    expect(buildChatRecall('what did mossy_oak say 3 months ago', CH, 'pondkeeper')).toContain("couldn't read that far back")
    expect(buildChatRecall('who said the zebra thing', CH, 'pondkeeper')).toContain("say you can't find it")
    expect(buildChatRecall('what did @ghost_user say', CH, 'pondkeeper')).toContain('nobody by that name')
    expect(buildChatRecall('what did @ghost_user say', CH, 'pondkeeper', { unread: true })).toContain("couldn't be read right now")
  })
  it('the topic asked for comes first, and its absence is said', () => {
    expect(buildChatRecall('what did mossy_oak say about zebras yesterday', CH, 'pondkeeper')).toContain('none of them mentions what was asked (zebra)')
  })
  it('code counts, leaves the ask itself out, and says what the count covers', () => {
    say('pondkeeper', '!b how many times did i say pogfrog', ago(0))
    const out = buildChatRecall('how many times did i say pogfrog', CH, 'pondkeeper')
    expect(out).toContain('"pogfrog" appears in 1 messages')
    expect(out).toContain('ONLY the last 30 days')
    expect(buildChatRecall('how many times did mossy_oak say frog yesterday', CH, 'pondkeeper')).toContain('"frog" is in 1 message')
  })
})

describe('the same line from two people', () => {
  it('names both', () => {
    const e = (user: string, text: string) => ({ user, text, ts: Date.now() })
    expect(buildChatStr([e('ann', 'i finished the quest'), e('ben', 'i finished the quest')])).toContain('> ann: i finished the quest ×2 (also ben)')
  })
})
