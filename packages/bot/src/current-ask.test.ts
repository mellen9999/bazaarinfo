import { describe, expect, it } from 'bun:test'
import { currentKind, isCurrentAsk, namesSomethingElse } from './current-ask'

describe('currentKind — an answer that can change is looked up, never remembered', () => {
  it.each([
    ['price', ['how much is a 5090', 'price of a switch 2', 'is poe2 free', 'is hollow knight silksong on sale', 'how much is that', 'how much is spotify premium']],
    ['event', ['when does gta 6 come out', 'any news on clint eastwood', 'who won game of the year', 'when does the next avengers movie come out', 'is there a new claude model', 'whats new with the iphone', 'when is the next spacex launch', 'whats the biggest news today', 'is the ps6 out yet', 'why did pokemon get delayed']],
    ['holder', ['who is the current pope', 'did tom hanks die', 'is chatgpt down', 'how many people live in japan']],
    ['patch', ['whats the latest patch in deadlock', 'whats the current meta in hearthstone']],
    ['now', ['whats the latest iphone', 'latest episode of one piece', 'does pepsi mango still exist', 'how long has deadlock been in beta']],
    ['when', ['when is the next world cup', 'what time does the super bowl start']],
  ] as const)('%s', (kind, asks) => {
    for (const q of asks) expect([q, currentKind(q)]).toEqual([q, kind])
  })

  it('a promo, a tie-in or a limited menu item is only on for a while', () => {
    for (const q of ['does mcdonalds have a spy x family promo going on in america?', 'is there a happy meal with pokemon toys', 'any good deals on ssds right now', 'does burger king have a one piece meal', 'does taco bell still sell the mexican pizza',
      'is the mcrib back at mcdonalds', 'whats the new starbucks collab', 'any promo codes for mtg arena', 'does target have black friday sales on tvs', 'is the grimace shake on the menu']) expect([q, isCurrentAsk(q)]).toEqual([q, true])
    for (const q of ['whats the big deal', 'what does this deal damage to', 'does pyg have a good toy build', 'is he back', 'do you have a meal plan', 'big promo', 'promote deadlock in one sentence', 'does mak sell potions', 'whats a good deal of damage',
      'did you get the promo', 'is there a giveaway in chat', 'does the toy ray deal damage', 'what toys does dooley have', 'does dooley have good toys']) expect([q, isCurrentAsk(q)]).toEqual([q, false])
  })

  it('leaves banter, opinions, this chat and the asker alone', () => {
    for (const q of ['gm', 'what a play', 'whats 9+10', 'who is frieren', 'what is persimmon fruit', 'whats your favorite song right now', 'are you free tonight', 'is kripp live today',
      'whats my score', 'write a haiku about the latest patch', 'what if gta 6 gets delayed', 'is whammy still good?', 'where is wollip', 'that cost me a run', 'should i swallow my pride']) {
      expect([q, isCurrentAsk(q)]).toEqual([q, false])
    }
  })
})

describe('namesSomethingElse — whose news is it', () => {
  it('a subject of its own', () => {
    for (const q of ['any news on clint eastwood', 'whats new with the iphone', 'who is winning the election', 'when is the next world cup']) expect([q, namesSomethingElse(q)]).toEqual([q, true])
  })
  it('the bazaar, or nobody', () => {
    for (const q of ['any news', 'whats new', 'is there an event rn', 'when does the patch drop for bazaar', 'current patch notes', 'whos winning trivia']) expect([q, namesSomethingElse(q)]).toEqual([q, false])
  })
})
