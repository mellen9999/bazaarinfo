import { describe, expect, it, beforeEach } from 'bun:test'

import * as db from './db'

// the gate reads its cap at module load — bun auto-loads .env, so the test must exercise the
// default, not whatever prod's .env says (pattern: ai-user-budget.test.ts).
delete process.env.WEB_SEARCH_DAILY_CAP
db.initDb(':memory:')
const gate = await import('./ai-search-gate')
const verify = await import('./ai-verify')

const plain = { hasGameData: false, isPasta: false, isCreative: false, isContinuation: false, isRememberReq: false, contextSections: [{ name: 'recentChat', len: 400 }, { name: 'chatters', len: 200 }, { name: 'liveBoard', len: 300 }, { name: 'gameNow', len: 500 }] }
const eligible = (q: string, b: Partial<typeof plain> = {}) => gate.searchEligible(q, { ...plain, ...b }, 0, 0)

describe('mustLookUp — a promo out in the world', () => {
  const game = { ...plain, hasGameData: true, contextSections: [{ name: 'gameBlock', len: 419 }] }
  it('is searched even when a word of it hit a bazaar card', () => {
    for (const q of ['does mcdonalds have a spy x family promo going on in america?', 'does wendys have a new collab meal']) expect([q, gate.mustLookUp(q, game)]).toEqual([q, true])
  })
  it("is not when it is about the bazaar's own things", () => {
    for (const q of ['does jules have good meals', 'does jules have a meal that burns']) expect([q, gate.mustLookUp(q, game)]).toEqual([q, false])
  })
})

describe('search gate — which asks are offered the tool', () => {
  it('offers it on real knowledge asks chat actually typed', () => {
    for (const q of [
      'what are Germans general view of people from saxony anhalt',
      'does chocolate donuts actually make you go nuts',
      'which hero would you recomment in deadlock',
      'how many days till blizzcon?',
      'whats the drop rate on cham rune in diablo 2?',
      'is fun really subjective',
      'do you know the story behind the song Bonehead\'s Bank Holiday from oasis?',
      'tell me about the fall of constantinople',
    ]) expect(eligible(q)).toBe(true)
  })

  it('keeps chat, the streamer, the bot and the board off the web', () => {
    for (const q of [
      'would kripp marry me?',
      'what skills does kripp have?',
      'what did i miss?',
      'whats the shirt colour',
      'when is the next stream',
      'who is balding harder, kripp or moonmoon',
      'is mellen online',
      'how many points do i have',
      'what happened in chat',
    ]) expect(eligible(q)).toBe(false)
  })

  it('a named other game beats the subject exclusion, an incidental bazaar hit, and the stream schedule', () => {
    expect(eligible('whats the best build in deadlock right now?')).toBe(true)
    expect(eligible('what board should i run in tft')).toBe(true)
    // "rune" / "snap" / "familiar" match bazaar items — live, these closed the gate
    expect(eligible('whats the drop rate on cham rune in diablo 2?', { hasGameData: true, contextSections: [{ name: 'gameBlock', len: 400 }] })).toBe(true)
    expect(eligible('is there a familiar hero like mcginnis in overwatch?', { hasGameData: true, contextSections: [{ name: 'gameBlock', len: 400 }] })).toBe(true)
    // "when does … start" fires the stream-schedule section — about kripp, not the league
    expect(eligible('when does path of exile 2 next league start?', { contextSections: [{ name: 'schedule', len: 300 }] })).toBe(true)
    // but real data about THAT game still grounds it
    expect(eligible('what does jaraxxus do in hearthstone?', { hasGameData: true, contextSections: [{ name: 'hsCards', len: 300 }] })).toBe(false)
  })

  it('a fact ask that reads as "creative" to the pasta detector is still a fact ask', () => {
    expect(eligible("do you know the story behind the song Bonehead's Bank Holiday from oasis?", { isCreative: true })).toBe(true)
    expect(eligible('tell me a story about a dragon?', { isCreative: true })).toBe(false)
  })

  it('never on banter shapes, arithmetic, or non-questions', () => {
    for (const q of ['gm', 'lol', 'thanks', 'what 9+10', "what's 2+2?", 'krippFey', 'i love this chat', 'nice run']) {
      expect(eligible(q)).toBe(false)
    }
  })

  it('never when the ask already has data behind it', () => {
    expect(eligible('what does the toaster do?', { hasGameData: true })).toBe(false)
    expect(eligible('whats the weather in toronto?', { contextSections: [{ name: 'weather', len: 200 }] })).toBe(false)
    expect(eligible('what is jaraxxus rating?', { contextSections: [{ name: 'hs', len: 200 }] })).toBe(false)
    expect(eligible('was that trivia answer right?', { contextSections: [{ name: 'triviaRef', len: 200 }] })).toBe(false)
    expect(eligible('what model are you?', { contextSections: [{ name: 'self', len: 200 }] })).toBe(false)
  })

  it('never for creative, pasta, continuation or remember asks', () => {
    expect(eligible('write a poem about who won ww2?', { isCreative: true })).toBe(false)
    expect(eligible('what is the pasta?', { isPasta: true })).toBe(false)
    expect(eligible('what happened next?', { isContinuation: true })).toBe(false)
    expect(eligible('what is my name? remember it', { isRememberReq: true })).toBe(false)
  })

  it('no daily cap by default — a busy day never pushes legit asks back to memory; two in flight still closes', () => {
    const q = 'how many days till blizzcon?'
    expect(gate.searchEligible(q, plain, 0, 10_000)).toBe(true)
    expect(gate.searchEligible(q, plain, gate.MAX_INFLIGHT_SEARCHES - 1, 0)).toBe(true)
    expect(gate.searchEligible(q, plain, gate.MAX_INFLIGHT_SEARCHES, 0)).toBe(false)
  })

  it('is uncapped by default, and one direct search: a script between the model and the results lost them live', () => {
    expect(gate.WEB_SEARCH_DAILY_CAP).toBe(Infinity)
    expect(gate.WEB_SEARCH_TOOL).toEqual([{ type: 'web_search_20260209', name: 'web_search', max_uses: 1, allowed_callers: ['direct'], blocked_domains: gate.BLOCKED_DOMAINS }])
  })
})

describe('search gate — opinion asks and one-word reactions stay off the tool', () => {
  it('declines the asks that made the bot narrate "no need to search" live', () => {
    for (const q of [
      'why?',
      'what is your favorite song of all time?',
      'how would you rate the human centipede triology?',
      'what are these sus memos?',
      'do you think kripp hates mak?',
    ]) expect(eligible(q)).toBe(false)
  })

  it('a named other game still searches even when it asks for a take', () => {
    expect(eligible('which hero would you recommend in deadlock?')).toBe(true)
    expect(eligible('what is aion2?')).toBe(true)
    expect(eligible("who's faker?")).toBe(true)
  })
})

describe('SEARCH_TALK — the bot never narrates its search decision', () => {
  // real replies from ask_queries, 2026-09-12..10-02
  const leaks = [
    '"why?" is following their own "eww" - not responding to mellen\'s rough moment. no need to search, this is just chat banter.',
    'rusticatedcharm already mentioned a Castlevania demo, so there\'s clearly a new entry in the works - no need to force a second search.',
    'human centipede doesn\'t need a search, that\'s a personal take request.',
    'no need to search for an opinion. picking one: "Hurt" by Nine Inch Nails.',
    'no search needed here, just chat receipts.',
    'that\'s not something a web search fixes since it\'s personal to them.',
    'that episode\'s Cartman rolls a warlock, pretty sure - didn\'t lock that second search in, but the class matches.',
  ]
  it('flags every live leak', () => {
    for (const t of leaks) expect(gate.SEARCH_TALK.test(t)).toBe(true)
  })

  it('leaves ordinary answers alone', () => {
    for (const t of [
      'bazaardb.gg has the full item search, filter by type and it\'ll spit out every amulet',
      'i looked it up: blizzcon 2026 runs sept 12-13',
      'wooper just looks too honest to search.',
      'the CIA Stargate Project was 1970s-90s remote viewing research',
    ]) expect(gate.SEARCH_TALK.test(t)).toBe(false)
  })

  it('last-attempt strip keeps the answer and its punctuation', () => {
    expect(gate.stripSearchTalk('no need to search for an opinion. picking one: "Hurt" by Nine Inch Nails.')).toBe('picking one: "Hurt" by Nine Inch Nails.')
    expect(gate.stripSearchTalk('rusticatedcharm mentioned a Castlevania demo, so a new entry is coming - no need to force a second search.')).toBe('rusticatedcharm mentioned a Castlevania demo, so a new entry is coming')
    expect(gate.stripSearchTalk('no need to search.')).toBe('')
  })

  it('the hint no longer lists what not to search', () => {
    expect(gate.SEARCH_HINT).not.toMatch(/never for opinions|banter/i)
  })
})

describe('finalText — the answer is what comes after the tool blocks', () => {
  it('skips the preamble of a tool turn and keeps the answer', () => {
    const content = [
      { type: 'text', text: 'Let me check that.' },
      { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'blizzcon 2026 date' } },
      { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [{ type: 'web_search_result', url: 'https://example.com', title: 'x' }] },
      { type: 'text', text: 'blizzcon 2026 is sept 12-13 in anaheim,' },
      { type: 'text', text: 'looked it up.' },
    ]
    expect(gate.finalText(content)).toBe('blizzcon 2026 is sept 12-13 in anaheim, looked it up.')
  })

  it('joins an answer that citations cut into pieces exactly as written', () => {
    const say = (...t: string[]) => gate.finalText(t.map((text) => ({ type: 'text', text })))
    expect(say("found it, it's currently ", '$1.99 on Steam, 80% off', '.')).toBe("found it, it's currently $1.99 on Steam, 80% off.")
    expect(say('clint eastwood died at 96', ', at his ranch, ', 'natural causes')).toBe('clint eastwood died at 96, at his ranch, natural causes')
    expect(say('it costs $', '1.99')).toBe('it costs $1.99')
    expect(say('Left 4 Dead 2 is on Steam.', 'it is $1.99')).toBe('Left 4 Dead 2 is on Steam. it is $1.99')
  })

  it('a search that only errored is not a search', () => {
    const err = { type: 'web_search_tool_result', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } }
    const ok = { type: 'web_search_tool_result', content: [{ type: 'web_search_result', title: 'x' }] }
    expect(gate.searchErrored([err])).toBe(true)
    expect(gate.searchErrored([ok, err])).toBe(false)
    expect(gate.searchErrored([{ type: 'web_search_tool_result', content: [] }])).toBe(false)
    expect(gate.searchErrored([{ type: 'text' }])).toBe(false)
  })

  it('is empty when the turn paused mid-search — never ships "let me check"', () => {
    expect(gate.finalText([
      { type: 'text', text: 'Let me look that up.' },
      { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'x' } },
    ])).toBe('')
    expect(gate.finalText([])).toBe('')
    expect(gate.finalText(undefined)).toBe('')
  })

  it('is just the text of a plain turn', () => {
    expect(gate.finalText([{ type: 'text', text: 'with a heal build yes, otherwise filler' }])).toBe('with a heal build yes, otherwise filler')
  })
})

describe('hasFabricatedDataRef — a real search is the one honest "according to"', () => {
  it('still rejects an invented data source without game data', () => {
    expect(verify.hasFabricatedDataRef('the data shows toaster does 40 burn', false)).toBe(true)
    expect(verify.hasFabricatedDataRef('according to my search it does 40 burn', false)).toBe(true)
  })

  it('lets "according to my search" through only when a search ran, and only that', () => {
    expect(verify.hasFabricatedDataRef('according to my search, blizzcon is sept 12-13', false, true)).toBe(false)
    expect(verify.hasFabricatedDataRef('the data says blizzcon is sept 12-13', false, true)).toBe(true)
  })

  it('never fires with game data present', () => {
    expect(verify.hasFabricatedDataRef('the data shows toaster does 40 burn', true)).toBe(false)
  })
})

describe('web_search_spend — the cap survives a restart', () => {
  beforeEach(() => db.initDb(':memory:'))

  it('counts per PT day and reads back', () => {
    expect(db.getWebSearchesToday('2026-09-07')).toBe(0)
    expect(db.bumpWebSearches(1, '2026-09-07')).toBe(1)
    expect(db.bumpWebSearches(2, '2026-09-07')).toBe(3)
    expect(db.getWebSearchesToday('2026-09-07')).toBe(3)
    expect(db.getWebSearchesToday('2026-09-08')).toBe(0)
  })
})

describe('searchHint', () => {
  it('names stale memory and forbids unsearched denials on an other-game ask', () => {
    const h = gate.searchHint('explain nurse harrow in deadlock')
    expect(h.startsWith(gate.SEARCH_HINT)).toBe(true)
    expect(h).toMatch(/out of date/)
    expect(h).toMatch(/pick, recommendation/)
    expect(h).toMatch(/never say something in it does not exist without searching/)
  })
  it('treats poe2 as another game (live 2026-12-11: "poe2 already released" on 1.0 launch day)', () => {
    for (const q of ['how long till the poe2 release?', 'when poe 2 release?', 'when does path of exile 2 1.0 drop?'])
      expect(gate.searchHint(q)).toMatch(/out of date/)
  })
  it('tells the model to trust the newest dated result', () => {
    expect(gate.SEARCH_HINT).toMatch(/newest dated/)
  })
  it('keeps the plain hint for a real-world ask', () => {
    expect(gate.searchHint('when is blizzcon 2026')).toBe(gate.SEARCH_HINT)
  })
})

describe('searchQuery', () => {
  it('pulls the searched query for the log', () => {
    expect(gate.searchQuery([{ type: 'text' }, { type: 'server_tool_use', input: { query: 'poe2 1.0 release date' } }])).toBe('poe2 1.0 release date')
    expect(gate.searchQuery([{ type: 'text' }])).toBe('')
    expect(gate.searchQuery(undefined)).toBe('')
  })
})

// live 2026-12-11 (poe2 1.0 launch): on a Path of Exile 2 stream "how much is a divine" never
// names the game, so the model got the soft hint and answered from stale memory. the live
// category is the same signal as a named game.
describe('live other-game asks (the stream is the game)', () => {
  const live = (q: string, b: Partial<typeof plain> = {}) => gate.searchEligible(q, { ...plain, ...b }, 0, 0, true)

  it('isLiveOtherAsk: a live non-bazaar game + an ask that is not a bazaar term', () => {
    expect(gate.isLiveOtherAsk('Path of Exile 2', 'how much is a divine')).toBe(true)
    expect(gate.isLiveOtherAsk('Path of Exile 2', 'best ascendancy for spark')).toBe(true)
    expect(gate.isLiveOtherAsk('Diablo IV', 'what is the drop rate on the uber boss')).toBe(true)
  })

  it('isLiveOtherAsk: never for a bazaar term, a game with its own dump, or no game', () => {
    expect(gate.isLiveOtherAsk('Path of Exile 2', 'is vanessa strong')).toBe(false) // isGameTerm — bazaar vocabulary keeps its behavior
    expect(gate.isLiveOtherAsk('Path of Exile 2', 'what does burn do')).toBe(false)
    expect(gate.isLiveOtherAsk('The Bazaar', 'how much is a divine')).toBe(false)
    expect(gate.isLiveOtherAsk('Hearthstone', 'how much is a divine')).toBe(false)
    expect(gate.isLiveOtherAsk('Guildrun', 'how much is a divine')).toBe(false)
    expect(gate.isLiveOtherAsk('Just Chatting', 'how much is a divine')).toBe(false)
    expect(gate.isLiveOtherAsk(undefined, 'how much is a divine')).toBe(false)
  })

  it('the firm other-game hint rides a live ask, the plain one does not', () => {
    expect(gate.searchHint('how much is a divine', true)).toMatch(/out of date/)
    expect(gate.searchHint('how much is a divine')).not.toMatch(/out of date/)
    expect(gate.searchHint('when is blizzcon 2026', false)).toBe(gate.SEARCH_HINT)
  })

  it('an incidental bazaar data hit no longer closes the gate on a live other-game ask', () => {
    const hit = { hasGameData: true, contextSections: [{ name: 'gameBlock', len: 400 }] }
    expect(eligible('whats the best ascendancy for a minion build', hit)).toBe(false)
    expect(live('whats the best ascendancy for a minion build', hit)).toBe(true)
  })

  it('bazaar-ish subject words ("points", "board") stop excluding on another game\'s stream', () => {
    expect(eligible('how many passive points does the oracle get')).toBe(false)
    expect(live('how many passive points does the oracle get')).toBe(true)
  })

  it('chat / streamer subjects stay excluded even live — the stream is mostly banter', () => {
    for (const q of ['what did chat think of the new ascendancy', 'is kripp playing the new class', 'who is winning the trivia', 'how long has the stream been up'])
      expect(live(q)).toBe(false)
  })

  it('opinion asks stay excluded live — only a NAMED game earns that bypass', () => {
    expect(live('what is your favorite ascendancy')).toBe(false)
    expect(eligible('which ascendancy would you recommend in poe2')).toBe(true)
  })

  it('still needs a question, capacity, and the usual banter exclusions', () => {
    expect(live('divine orb lol')).toBe(false)
    expect(gate.searchEligible('how much is a divine', plain, 2, 0, true)).toBe(false)
  })
})

describe('poe2 sections as grounding', () => {
  const poe2 = { hasGameData: true, contextSections: [{ name: 'poe2', len: 600 }] }
  const prices = { hasGameData: true, contextSections: [{ name: 'poe2Prices', len: 200 }] }

  it('matched poe2 data grounds a named poe2 lookup — the search would only compete with it', () => {
    expect(eligible('what does headhunter do in poe2', poe2)).toBe(false)
    expect(eligible('how much is a divine in poe2', prices)).toBe(false)
  })

  it('…and a live-category lookup with the same sections', () => {
    expect(gate.searchEligible('what does headhunter do', { ...plain, ...poe2 }, 0, 0, true)).toBe(false)
    expect(gate.searchEligible('how much is an exalt', { ...plain, ...prices }, 0, 0, true)).toBe(false)
  })

  it('a poe2 ask with NO matched data is still offered the search', () => {
    expect(eligible('what does the new boss in poe2 drop')).toBe(true)
    expect(eligible('how do i unlock the new ascendancy in poe2', { contextSections: [{ name: 'gameNow', len: 500 }] })).toBe(true)
  })

  it('a meta ask is not answered by a card: is-it-good still searches', () => {
    expect(eligible('is headhunter good in poe2', poe2)).toBe(true)
    expect(eligible('whats the best build for stormweaver in poe2', poe2)).toBe(true)
    expect(eligible('what is the best currency to farm in poe2', prices)).toBe(true)
  })

  it('the stream schedule / stream dossier never close an other-game ask', () => {
    expect(eligible('when does the poe2 league start', { contextSections: [{ name: 'schedule', len: 300 }, { name: 'gameNow', len: 400 }] })).toBe(true)
  })
})

describe('searchTools', () => {
  it('scopes an owned poe2 ask to the poe2 sources', () => {
    const [tool] = gate.searchTools('poe2')
    expect(tool.allowed_domains).toEqual([...gate.SEARCH_DOMAINS.poe2])
    expect(tool.max_uses).toBe(2)
  })
  it('leaves every other ask on the open web', () => {
    expect(gate.searchTools(null)).toBe(gate.WEB_SEARCH_TOOL)
    expect(gate.searchTools('deadlock')).toBe(gate.WEB_SEARCH_TOOL)
  })
})

describe('SEARCH_TALK — search plumbing', () => {
  it('catches the model narrating its tool limits', () => {
    for (const t of ['The search tool call limit got hit on the retry', 'my search came back empty', 'ran out of searches', "I don't have fresh results",
      'search already used once (errored on parsing)', 'only had the one search in me', 'no more searches available']) expect(gate.SEARCH_TALK.test(t)).toBe(true)
  })
  it('keeps "looked it up" and ordinary search words', () => {
    for (const t of ['looked it up: spark got nerfed in 1.0', 'use the search bar on bazaardb', 'my search found the 1.0 notes']) expect(gate.SEARCH_TALK.test(t)).toBe(false)
  })
})

describe('poe2 patch-note section as grounding', () => {
  const patch = { hasGameData: true, contextSections: [{ name: 'poe2Patch', len: 900 }] }
  const live = (q: string) => gate.searchEligible(q, { ...plain, ...patch }, 0, 0, true)

  it('a matched patch line answers a change ask outright — nerf/buff words do not reopen the search', () => {
    expect(eligible('was spark nerfed in poe2 1.0', patch)).toBe(false)
    expect(eligible('did they buff stormweaver in poe2', patch)).toBe(false)
    expect(eligible('what changed for lich in poe2', patch)).toBe(false)
    expect(live('was spark nerfed in 1.0')).toBe(false)
  })

  it('…but an opinion ask still searches: the notes say what changed, not whether it is good now', () => {
    expect(eligible('is spark still good after the nerf in poe2', patch)).toBe(true)
    expect(eligible('whats the best spark build after the 1.0 patch in poe2', patch)).toBe(true)
    expect(live('should i play spark after the nerf')).toBe(true)
  })

  it('no patch section, no grounding: a change ask with no matched line is offered the search', () => {
    expect(eligible('was the new boss nerfed in poe2 1.0')).toBe(true)
    expect(eligible('was spark nerfed in poe2 1.0', { contextSections: [{ name: 'poe2', len: 600 }] })).toBe(true)
  })

  it('the card sections keep their meta rule: a balance word still reopens the search for them', () => {
    expect(eligible('is spark nerfed in poe2', { contextSections: [{ name: 'poe2', len: 600 }] })).toBe(true)
  })
})
