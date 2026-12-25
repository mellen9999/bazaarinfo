import { describe, expect, it } from 'bun:test'
import { CLAIMED_SEARCH_RE, defineHint, isSearchOrder, orderHint, searchOrder, UNKNOWN_RE } from './search-order'
import { bareQuestion, wrapBareQuestion } from './bare-question'

const now = 1_700_000_000_000
const line = (user: string, text: string, ago = 60_000) => ({ user, text, ts: now - ago })
// the chat of 2026-12-25, 17:38
const SKYDIVE = [line('wollip', ':3 I have been replaced by Skydive.', 70_000), line('mellen', 'what is skydive', 58_000), line('mellen', '!b', 53_000)]
const order = (q: string, recent = [] as ReturnType<typeof line>[], chatter: string[] = []) => searchOrder(q, 'mellen', recent, 'bazaarinfo', (w) => chatter.includes(w), now)

describe('told to search', () => {
  it('"fuck the bazaar search the internet" looks up what was just asked', () => {
    const o = order('fuck the bazaar search the internet', SKYDIVE)!
    expect(o.subject).toBe('what is skydive')
    expect(o.near).toEqual([':3 I have been replaced by Skydive.'])
    expect(orderHint(o)).toContain('"what is skydive"')
  })
  it.each([
    ['search the web for vampire crawlers', 'vampire crawlers'],
    ['can you google the raid 2 imdb score', 'the raid 2 imdb score'],
    ['look up nathan fielder', 'nathan fielder'],
    ['what is skydive, search the internet', 'what is skydive'],
    ['bro just google it', null],
    ['look it up', null],
  ])('%s', (q, subject) => { expect(order(q)).toEqual({ subject, near: [] }) })
  it('the asker\'s own question wins over a newer one', () => {
    expect(order('google it', [line('mellen', '!b when is easter'), line('bob', 'who is that?', 5000)])!.subject).toBe('when is easter')
  })
  it('an old question is not what they mean', () => {
    expect(order('google it', [line('mellen', 'what is skydive', 20 * 60_000)])!.subject).toBeNull()
  })
  it.each(['i searched the internet for this', 'do you search the web', 'people use google too much', 'google is evil', 'how do i search on bazaardb', 'nice search bar', 'dont search the web'])('not an order: %s', (q) => { expect(isSearchOrder(q)).toBe(false) })
  it('chat, its people and private details are never looked up', () => {
    for (const q of ['look up mellen', 'google kripps address', 'look up wollip', "google john smith's address", 'fact check his text', 'search the web for where does bob live']) expect(order(q, [], ['wollip'])).toBeNull()
  })
})

describe('replies that need a lookup', () => {
  it.each([
    "not familiar with that one - new enough it's outside what I actually know",
    "directing a 2026 release isn't ringing a bell for me, could be past my cutoff",
    "skydive's not showing up in the item/hero data i've got, so either it's brand new",
    "skydive's not something i've got confirmed anywhere",
    "couldn't tell ya who Her is in this context",
    'no data on it here, could be a tool, a stream overlay, or a bit',
  ])('%s', (r) => { expect(UNKNOWN_RE.test(r)).toBe(true) })
  it('a normal answer is left alone', () => {
    for (const r of ['madonna is the queen, britney is the princess', 'i know that one, shawshank', 'you can ring the bell twice', 'no idea is a bad idea']) expect(UNKNOWN_RE.test(r)).toBe(false)
  })
  it('claiming a search', () => {
    for (const r of ['searched. skydive is not a known item', "fine, searched - Skydive isn't ringing bells", 'ok i looked it up, nothing']) expect(CLAIMED_SEARCH_RE.test(r)).toBe(true)
    for (const r of ['kripp searched the stash for an hour', 'the most searched item is yo-yo', 'you should have looked it up']) expect(CLAIMED_SEARCH_RE.test(r)).toBe(false)
  })
})

it('the question inside a bare !b comes back out', () => {
  expect(bareQuestion(wrapBareQuestion('answer bluntly and accurately', 'mellen', 'what is "skydive"'))).toBe('what is "skydive"')
  expect(bareQuestion('two-word reaction to the vibe in chat. dont react to "!b" itself.')).toBe('')
  expect(bareQuestion('what is skydive')).toBeNull()
})

it('"what is X" carries the chat that tells which X', () => {
  const h = defineHint('what is skydive', SKYDIVE, 'bazaarinfo', now)
  expect(h).toContain('"what is skydive"')
  expect(h).toContain('"' + ':3 I have been replaced by Skydive.' + '"')
  expect(h).not.toContain('wollip')
})
