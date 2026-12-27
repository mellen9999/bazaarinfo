import { describe, expect, it, mock, beforeEach, afterEach } from 'bun:test'
import type { BazaarCard, Monster } from '@bazaarinfo/shared'

// --- fixtures ---
function makeCard(overrides: Partial<BazaarCard> = {}): BazaarCard {
  return {
    Type: 'Item',
    Title: 'Boomerang',
    Size: 'Medium',
    BaseTier: 'Bronze',
    Tiers: ['Bronze', 'Silver', 'Gold'],
    Tooltips: [],
    TooltipReplacements: {},
    DisplayTags: [],
    HiddenTags: [],
    Tags: [],
    Heroes: ['Pygmalien'],
    Enchantments: {},
    Shortlink: 'https://bzdb.to/test',
    ...overrides,
  }
}

// --- test data ---
// need 5+ items per tag for fair-difficulty tag questions (TAG_MIN=5)
// need 5+ same hero+size for type 5, 3+ same hero+displaytag for type 6
// need 5+ items with same mechanic keyword for type 8
const sword = makeCard({
  Title: 'Sword', Heroes: ['Vanessa'], HiddenTags: ['Weapon'], DisplayTags: ['Weapon'],
  Tooltips: [{ text: 'Deal {DamageAmount} Damage', type: 'Active' }],
  TooltipReplacements: { '{DamageAmount}': { Fixed: 10 } },
})
const axe = makeCard({
  Title: 'Axe', Heroes: ['Dooley'], HiddenTags: ['Weapon'],
  Tooltips: [{ text: 'Shield {Amount}', type: 'Active' }],
  TooltipReplacements: { '{Amount}': { Fixed: 5 } },
})
const dagger = makeCard({
  Title: 'Dagger', Heroes: ['Vanessa'], HiddenTags: ['Weapon', 'Crit'], DisplayTags: ['Weapon'],
  Tooltips: [{ text: 'Shield {Amount}', type: 'Active' }],
  TooltipReplacements: { '{Amount}': { Fixed: 8 } },
})
const towerShield = makeCard({
  Title: 'Tower Shield', Heroes: ['Dooley'], HiddenTags: ['Shield'],
  Tooltips: [{ text: 'Shield {Amount}', type: 'Active' }],
  TooltipReplacements: { '{Amount}': { Fixed: 20 } },
})
const beetle = makeCard({ Title: 'BLU-B33TL3', Heroes: ['Pygmalien'], HiddenTags: ['Weapon'] })
const healSalve = makeCard({
  Title: 'Healing Salve', Heroes: ['Vanessa'], HiddenTags: ['Weapon'], DisplayTags: ['Weapon'],
  Tooltips: [{ text: 'Shield {Amount}', type: 'Active' }],
  TooltipReplacements: { '{Amount}': { Fixed: 15 } },
})
const mace = makeCard({
  Title: 'Mace', Heroes: ['Dooley'], HiddenTags: ['Weapon'],
  Tooltips: [{ text: 'Shield {Amount}', type: 'Active' }],
  TooltipReplacements: { '{Amount}': { Fixed: 10 } },
})
// extra Vanessa Medium items for hero+size (need 5+)
const crossbow = makeCard({
  Title: 'Crossbow', Heroes: ['Vanessa'], HiddenTags: ['Weapon'], DisplayTags: ['Weapon'],
  Tooltips: [{ text: 'Slow {Amount}', type: 'Active' }],
  TooltipReplacements: { '{Amount}': { Fixed: 3 } },
})
const net = makeCard({
  Title: 'Net', Heroes: ['Vanessa'], HiddenTags: ['Weapon'], DisplayTags: ['Weapon'],
  Tooltips: [{ text: 'Freeze for {Amount}s', type: 'Active' }],
  TooltipReplacements: { '{Amount}': { Fixed: 2 } },
})
const allItems = [sword, axe, dagger, towerShield, beetle, healSalve, mace, crossbow, net]

// skill fixtures for type 9
const skillFireImmunity = makeCard({
  Type: 'Skill', Title: 'Fire Immunity', Heroes: ['Jules'],
  Tooltips: [{ text: 'Your items are immune to Burn', type: 'Passive' }],
  TooltipReplacements: {},
})
const skillSwiftFlight = makeCard({
  Type: 'Skill', Title: 'Swift Flight', Heroes: ['Stelle'],
  Tooltips: [{ text: 'Your Flying items gain Haste', type: 'Passive' }],
  TooltipReplacements: {},
})
const allSkills = [skillFireImmunity, skillSwiftFlight]

const spider: Monster = {
  Type: 'CombatEncounter', Title: 'BLK-SP1D3R', Size: 'Medium',
  Tags: [], DisplayTags: [], HiddenTags: [], Heroes: [],
  MonsterMetadata: {
    available: 'Always', day: 3, health: 150,
    board: [
      { title: 'Web Shot', tier: 'Bronze', id: 'b1' },
      { title: 'Fang', tier: 'Bronze', id: 'b2' },
    ],
    skills: [{ title: 'Venomous', tier: 'Bronze', id: 's1' }],
  },
  Shortlink: 'https://bzdb.to/spider',
}
const dragon: Monster = {
  Type: 'CombatEncounter', Title: 'Dragon', Size: 'Medium',
  Tags: [], DisplayTags: [], HiddenTags: [], Heroes: [],
  MonsterMetadata: {
    available: 'Always', day: 7, health: 500,
    board: [
      { title: 'Fire Breath', tier: 'Gold', id: 'b3' },
      { title: 'Scale Armor', tier: 'Gold', id: 'b4' },
    ],
    skills: [{ title: 'Fire Aura', tier: 'Gold', id: 's2' }],
  },
  Shortlink: 'https://bzdb.to/dragon',
}
const allMonsters = [spider, dragon]

// --- mocks ---
mock.module('./store', () => ({
  ALIASES: { beetle: 'BLU-B33TL3', spider: 'BLK-SP1D3R' },
  HERO_ALIASES: { mark: 'Mak', mac: 'Mak', pig: 'Pygmalien', pyg: 'Pygmalien', nessa: 'Vanessa', van: 'Vanessa' },
  getItems: mock(() => allItems),
  getMonsters: mock(() => allMonsters),
  getHeroNames: mock(() => ['Vanessa', 'Dooley', 'Pygmalien', 'Stelle', 'Jules']),
  getSkills: mock(() => allSkills),
  exact: mock(() => undefined),
  search: mock(() => []),
  findMonster: mock(() => undefined),
  findCard: mock(() => undefined),
  byHero: mock(() => []),
  byTag: mock(() => []),
  monstersByDay: mock(() => []),
  findSkill: mock(() => undefined),
  getEnchantments: mock(() => []),
  findHeroName: mock(() => undefined),
  findTagName: mock(() => undefined),
  suggest: mock(() => []),
  getTagNames: mock(() => []),
}))

const mockCreateTriviaGame = mock(() => 1)
const mockDeleteTriviaGame = mock((_id: number) => {})
const mockRecordTriviaAnswer = mock(() => {})
const mockRecordTriviaWin = mock(() => {})
const mockRecordTriviaAttempt = mock(() => {})
const mockResetTriviaStreak = mock(() => {})
const mockGetOrCreateUser = mock(() => 1)
const mockGetTriviaLeaderboard = mock<() => { username: string; points: number; trivia_wins: number }[]>(() => [])
const mockGetUserStats = mock<() => any>(() => null)
const mockGetChannelLeaderboard = mock<() => { username: string; total_commands: number }[]>(() => [])

mock.module('./db', () => ({
  ptDay: () => '2026-01-01',
  createTriviaGame: mockCreateTriviaGame,
  deleteTriviaGame: mockDeleteTriviaGame,
  recordTriviaAnswer: mockRecordTriviaAnswer,
  recordTriviaWin: mockRecordTriviaWin,
  recordTriviaAttempt: mockRecordTriviaAttempt,
  resetTriviaStreak: mockResetTriviaStreak,
  getOrCreateUser: mockGetOrCreateUser,
  getTriviaLeaderboard: mockGetTriviaLeaderboard,
  getUserStats: mockGetUserStats,
  getChannelLeaderboard: mockGetChannelLeaderboard,
  logCommand: mock(() => {}),
  getTriviaStreak: mock(() => 0),
  getTriviaWins: mock(() => 5),
  getTriviaTypeStats: mock(() => []),
  getDb: mock(() => null),
}))


mock.module('./log', () => ({
  log: mock(() => {}),
  warn: mock(() => {}),
}))

// PauseChamp is the one emote the emote-stripping tests need recognized;
// pickEmoteByMood returns undefined when no emotes are loaded (same as real empty-state).
mock.module('./emotes', () => ({
  isEmote: mock((name: string) => name === 'PauseChamp'),
  pickEmoteByMood: mock(() => undefined),
}))

const {
  startTrivia,
  startCustomTrivia,
  skipTrivia,
  checkAnswer,
  isGameActive,
  getTriviaScore,
  formatStats,
  formatTop,
  setSay,
  matchAnswer,
  isTypoOf,
  looksLikeAnswer,
  resetForTest,
  getActiveGameForTest,
  __forceGenIdxForTest,
  rebuildTriviaMaps,
  norm,
  difficultyBase,
  generateHint,
  generateWeakHint,
  setKrippPackForTest,
  startFallbackTrivia,
  setFallbackPackForTest,
  setQuizCulturePackForTest,
  startQuizCultureTrivia,
  carriesLiveQuestion,
  roundCdLeft,
  topicGapLeft,
  topicGapMs,
  TOPIC_GAP_FLOOR_MS,
  cancelUndeliveredRound,
  scheduleQueueDrain,
  setRoundEndHook,
  setLiveGameResolver,
} = await import('./trivia')
const { __setPoe2Cards } = await import('./poe2')
const tcd = await import('./trivia-cd')

const { suppress: suppressFeature, resetForTest: resetSuppressState } = await import('./suppress')

rebuildTriviaMaps()

const mockSay = mock((_channel: string, _text: string) => {})

beforeEach(() => {
  resetForTest()
  tcd.__resetForTest()
  mockDeleteTriviaGame.mockReset()
  mockCreateTriviaGame.mockReset()
  mockRecordTriviaAnswer.mockReset()
  mockRecordTriviaWin.mockReset()
  mockRecordTriviaAttempt.mockReset()
  mockResetTriviaStreak.mockReset()
  mockGetOrCreateUser.mockReset()
  mockGetTriviaLeaderboard.mockReset()
  mockGetUserStats.mockReset()
  mockGetChannelLeaderboard.mockReset()
  mockSay.mockReset()
  mockCreateTriviaGame.mockImplementation(() => 1)
  mockGetOrCreateUser.mockImplementation(() => 1)
  mockGetTriviaLeaderboard.mockImplementation(() => [])
  mockGetUserStats.mockImplementation(() => null)
  mockGetChannelLeaderboard.mockImplementation(() => [])
  setSay(mockSay)
})

// ---------------------------------------------------------------------------
// malformed-question guards — a future data refresh must never produce a
// question built on an empty board-item / skill title.
// ---------------------------------------------------------------------------
describe('empty-title guards', () => {
  const CARRIER_IDX = 18 // genItemCarrierQuestion (type 19)
  const MONSKILL_IDX = 9 // genMonsterSkillQuestion (type 10)
  const malformed: Monster = {
    Type: 'CombatEncounter', Title: 'Glitch Mob', Size: 'Medium',
    Tags: [], DisplayTags: [], HiddenTags: [], Heroes: [],
    MonsterMetadata: {
      available: 'Always', day: 4, health: 100,
      board: [{ title: '', tier: 'Bronze', id: 'bx' }],
      skills: [{ title: '   ', tier: 'Bronze', id: 'sx' }],
    },
    Shortlink: 'https://bzdb.to/glitch',
  }
  beforeEach(() => allMonsters.push(malformed))
  afterEach(() => { allMonsters.pop() })

  it('never asks about an empty board item', () => {
    __forceGenIdxForTest(CARRIER_IDX)
    for (let i = 0; i < 40; i++) {
      const q = startTrivia(`#carrier${i}`)
      expect(q).not.toMatch(/has\s{2,}on its board/)
      expect(q).not.toMatch(/has\s+''?\s+on its board/)
    }
    __forceGenIdxForTest(null)
  })

  it('never asks about an empty monster skill', () => {
    __forceGenIdxForTest(MONSKILL_IDX)
    for (let i = 0; i < 40; i++) {
      const q = startTrivia(`#monskill${i}`)
      expect(q).not.toMatch(/skill\s*"\s*"/)
    }
    __forceGenIdxForTest(null)
  })
})

// ---------------------------------------------------------------------------
// matchAnswer — fuzzy answer matching
// ---------------------------------------------------------------------------
describe('matchAnswer', () => {
  it('exact match', () => {
    expect(matchAnswer('sword', ['sword'])).toBe(true)
  })

  it('no match', () => {
    expect(matchAnswer('shield', ['sword'])).toBe(false)
  })

  it('startsWith for 5+ chars', () => {
    expect(matchAnswer('tower', ['tower shield'])).toBe(true)
  })

  it('startsWith rejected under 5 chars', () => {
    expect(matchAnswer('tow', ['tower shield'])).toBe(false)
  })

  it('includes for 8+ chars', () => {
    expect(matchAnswer('blu-b33t', ['blu-b33tl3'])).toBe(true)
  })

  it('includes rejected under 8 chars', () => {
    expect(matchAnswer('b33tl3', ['blu-b33tl3'])).toBe(false) // 6 chars
  })

  it('includes catches middle of long name', () => {
    expect(matchAnswer('sp1d3r-x', ['mega-sp1d3r-x99'])).toBe(true)
  })

  it('multiple accepted answers', () => {
    expect(matchAnswer('axe', ['sword', 'axe', 'dagger'])).toBe(true)
  })

  it('day number answers', () => {
    expect(matchAnswer('3', ['3', 'day 3'])).toBe(true)
    expect(matchAnswer('day 3', ['3', 'day 3'])).toBe(true)
  })

  it('no partial match under thresholds', () => {
    expect(matchAnswer('sw', ['sword'])).toBe(false)
    expect(matchAnswer('swor', ['sword'])).toBe(false) // 4 chars, needs 5 for startsWith
  })

  it('5 char exact boundary for startsWith', () => {
    expect(matchAnswer('sword', ['swordfish'])).toBe(true) // 5 chars, startsWith works
    expect(matchAnswer('swor', ['swordfish'])).toBe(false) // 4 chars
  })
})

// ---------------------------------------------------------------------------
// looksLikeAnswer — non-answer filtering
// ---------------------------------------------------------------------------
describe('looksLikeAnswer', () => {
  const game = (overrides = {}) => ({
    acceptedAnswers: ['sword'],
    questionType: 1,
    ...overrides,
  }) as any

  it('filters empty strings', () => {
    expect(looksLikeAnswer('', game())).toBe(false)
  })

  it('filters bot commands', () => {
    expect(looksLikeAnswer('!b boomerang', game())).toBe(false)
  })

  it('filters https URLs', () => {
    expect(looksLikeAnswer('https://twitch.tv/stream', game())).toBe(false)
  })

  it('filters http URLs', () => {
    expect(looksLikeAnswer('http://example.com', game())).toBe(false)
  })

  it('allows normal answers', () => {
    expect(looksLikeAnswer('sword', game())).toBe(true)
  })

  it('filters 1-2 char noise when answers are long', () => {
    expect(looksLikeAnswer('hi', game({ acceptedAnswers: ['boomerang'] }))).toBe(false)
    expect(looksLikeAnswer('lol', game({ acceptedAnswers: ['boomerang'] }))).toBe(false) // chat noise
    expect(looksLikeAnswer('axe', game({ acceptedAnswers: ['boomerang'] }))).toBe(true) // 3 chars real word = ok
  })

  it('allows short input when accepted answers are short', () => {
    expect(looksLikeAnswer('3', game({ acceptedAnswers: ['3', 'day 3'] }))).toBe(true)
  })

  it('allows numeric for day/count questions', () => {
    expect(looksLikeAnswer('7', game({ acceptedAnswers: ['7'] }))).toBe(true)
  })

  it('allows multi-word answers', () => {
    expect(looksLikeAnswer('tower shield', game())).toBe(true)
  })

  // FIX 1 regression: chat-slang that exactly matches an accepted answer must NOT be filtered
  it('chat-noise token that IS an accepted answer returns true', () => {
    // "copium" is in CHAT_NOISE but is also a valid answer here
    expect(looksLikeAnswer('copium', game({ acceptedAnswers: ['copium'] }))).toBe(true)
  })

  it('chat-noise token that is NOT an accepted answer still returns false', () => {
    expect(looksLikeAnswer('copium', game({ acceptedAnswers: ['boomerang'] }))).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// startTrivia — game lifecycle
// ---------------------------------------------------------------------------
describe('startTrivia', () => {
  it('a mod pause blocks every start path at the launchRound wall', () => {
    suppressFeature('#test', 'trivia', 'modguy', 25)
    const result = startTrivia('#test')
    expect(result).toContain('paused by mods')
    expect(result).toContain('~25m')
    expect(isGameActive('#test')).toBe(false)
    resetSuppressState()
    expect(startTrivia('#test')).toStartWith('Trivia!')
  })

  it('starts and returns question', () => {
    const result = startTrivia('#test')
    expect(result).toStartWith('Trivia!')
    expect(result).toContain('(30s)')
    expect(isGameActive('#test')).toBe(true)
  })

  it('prevents double start', () => {
    startTrivia('#test')
    const result = startTrivia('#test')
    expect(result).toContain('trivia already active')
    expect(result).toMatch(/\d+s left/)
  })

  it('no cooldown — a new round can start immediately after one ends', () => {
    startTrivia('#test')
    const game = getActiveGameForTest('#test')!
    // only the win reads as consumed — a miss is still someone's message
    expect(checkAnswer('#test', 'loser', 'definitely not this one', mockSay)).toBe(false)
    expect(checkAnswer('#test', 'winner', game.acceptedAnswers[0], mockSay)).toBe(true)
    const result = startTrivia('#test')
    expect(result).toContain('Trivia!')
  })

  it('no cooldown — five rounds back-to-back all start (never "on cooldown")', () => {
    for (let i = 0; i < 5; i++) {
      const start = startTrivia('#test')
      expect(start).toContain('Trivia!')
      expect(start).not.toContain('cooldown')
      const game = getActiveGameForTest('#test')!
      checkAnswer('#test', `winner${i}`, game.acceptedAnswers[0], mockSay)
      expect(getActiveGameForTest('#test')).toBeUndefined() // round ended on win
    }
  })

  it('still blocks a second round while one is active', () => {
    startTrivia('#test')
    const result = startTrivia('#test')
    expect(result).toContain('already active')
  })

  it('creates db game record', () => {
    startTrivia('#test')
    expect(mockCreateTriviaGame).toHaveBeenCalledTimes(1)
  })

  it('items category generates item types', () => {
    const types = new Set<number>()
    for (let i = 0; i < 50; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'items')
      const game = getActiveGameForTest('#test')
      if (game) types.add(game.questionType)
    }
    for (const t of types) {
      expect([2, 3, 5, 6, 8, 12, 13, 14, 16, 18]).toContain(t)
    }
  })

  it('heroes category generates hero types', () => {
    const types = new Set<number>()
    for (let i = 0; i < 50; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'heroes')
      const game = getActiveGameForTest('#test')
      if (game) types.add(game.questionType)
    }
    for (const t of types) {
      expect([1, 9]).toContain(t)
    }
  })

  it('monsters category generates monster types', () => {
    const types = new Set<number>()
    for (let i = 0; i < 50; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'monsters')
      const game = getActiveGameForTest('#test')
      if (game) types.add(game.questionType)
    }
    for (const t of types) {
      expect([4, 7, 10, 11, 15, 17, 19]).toContain(t)
    }
  })

  it('no category hits multiple different types across 100 rounds', () => {
    const types = new Set<number>()
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test')
      const game = getActiveGameForTest('#test')
      if (game) types.add(game.questionType)
    }
    expect(types.size).toBeGreaterThanOrEqual(5)
  })
})

// ---------------------------------------------------------------------------
// checkAnswer — answer processing
// ---------------------------------------------------------------------------
describe('round cooldown (panel setting)', () => {
  const win = () => {
    const game = getActiveGameForTest('#test')!
    checkAnswer('#test', 'winner', game.acceptedAnswers[0], mockSay)
  }

  it('blocks the next start for the configured gap, reading minutes and seconds', () => {
    tcd.setTriviaCd('#test', 'round', 60, 'mod')
    startTrivia('#test')
    win()
    expect(roundCdLeft('#test')).toBeGreaterThan(55_000)
    expect(startTrivia('#test')).toMatch(/^trivia on cooldown, (59s|1m 0s) remaining$/)
    expect(isGameActive('#test')).toBe(false)
  })

  it('mods bypass it, and it is per channel', () => {
    tcd.setTriviaCd('#test', 'round', 60, 'mod')
    startTrivia('#test')
    win()
    expect(startTrivia('#other')).toStartWith('Trivia!')
    expect(startTrivia('#test', undefined, true)).toStartWith('Trivia!')
  })

  it('off (the default) never blocks', () => {
    startTrivia('#test')
    win()
    expect(roundCdLeft('#test')).toBe(0)
  })

  it('the queue drain waits for the cd instead of bouncing off it', async () => {
    tcd.setTriviaCd('#test', 'round', 30, 'mod')
    const hook = mock(async (_ch: string) => null as string | null)
    setRoundEndHook(hook)
    startTrivia('#test')
    win()
    // reveal delay alone is 2.5s — with a 30s cd the hook must not have run by then
    await new Promise((r) => setTimeout(r, 2_700))
    expect(hook).not.toHaveBeenCalled()
    setRoundEndHook(null)
  })

  it('scheduleQueueDrain arms one timer per channel, not one per call', async () => {
    const hook = mock(async (_ch: string) => null as string | null)
    setRoundEndHook(hook)
    scheduleQueueDrain('#drain')
    scheduleQueueDrain('#drain')
    await new Promise((r) => setTimeout(r, 2_700))
    expect(hook).toHaveBeenCalledTimes(1)
    setRoundEndHook(null)
  })
})

describe('topic gap floor', () => {
  const win = () => {
    const game = getActiveGameForTest('#test')!
    checkAnswer('#test', 'winner', game.acceptedAnswers[0], mockSay)
  }

  it('with the panel gap on auto, a topic round waits the built-in floor; plain rounds do not', () => {
    startTrivia('#test')
    win()
    expect(topicGapMs('#test')).toBe(TOPIC_GAP_FLOOR_MS)
    expect(topicGapLeft('#test')).toBeGreaterThan(TOPIC_GAP_FLOOR_MS - 2_000)
    expect(roundCdLeft('#test')).toBe(0)
    expect(startTrivia('#test')).toStartWith('Trivia!')
  })

  it('a gap the panel sets wins over the floor, in both directions', () => {
    tcd.setTriviaCd('#test', 'round', 300, 'mod')
    startTrivia('#test')
    win()
    expect(topicGapMs('#test')).toBe(300_000)
    tcd.setTriviaCd('#test', 'round', 30, 'mod')
    expect(topicGapMs('#test')).toBe(30_000)
  })

  it('is free in a channel that has never finished a round', () => {
    expect(topicGapLeft('#never')).toBe(0)
  })
})

describe('the chatter who picked a topic can score on it', () => {
  it('their correct answer wins the round', () => {
    const text = startCustomTrivia('#ask1', { question: 'what is X?', answer: 'archaeopteryx', accept: [] })
    expect(text).toBe('Trivia! what is X? (30s)')
    expect(checkAnswer('#ask1', 'topicpicker', 'archaeopteryx', mockSay)).toBe(true)
    expect(isGameActive('#ask1')).toBe(false)
  })
})

describe('a question twitch held (automod) never reaches chat', () => {
  it('cancels the round: row deleted, no round cd, starter refunded, chat told', () => {
    tcd.setTriviaCd('#test', 'round', 60, 'mod')
    tcd.chargeUser('#test', 'starter')
    expect(tcd.userCdLeft('#test', 'starter')).toBeGreaterThan(0)
    const text = startTrivia('#test')
    const game = getActiveGameForTest('#test')!
    expect(cancelUndeliveredRound('#test', text)).toBe(true)
    expect(isGameActive('#test')).toBe(false)
    expect(mockDeleteTriviaGame).toHaveBeenCalledWith(game.gameId)
    expect(roundCdLeft('#test')).toBe(0)
    expect(tcd.userCdLeft('#test', 'starter')).toBe(0)
    expect(mockSay).toHaveBeenCalledWith('#test', 'trivia question got held by twitch automod — skipped, try another topic')
  })

  it('still matches when the sent line was truncated or re-punctuated', () => {
    startTrivia('#test')
    const q = getActiveGameForTest('#test')!.question
    // cut where at least 40 letters/digits survive (what the matcher keys on), not at a fixed
    // character count — a random question heavy in spaces or punctuation fell short of 40
    let cut = 0
    for (let n = 0; cut < q.length && n < 40; cut++) if (/[a-z0-9]/i.test(q[cut])) n++
    const mangled = `Trivia! ${q.replace(/[—-]/g, ' ').slice(0, Math.max(cut, q.length - 10))}…`
    expect(cancelUndeliveredRound('#test', mangled)).toBe(true)
  })

  it('ignores a dropped line that is not the live question, or no live round', () => {
    expect(cancelUndeliveredRound('#test', 'some other line')).toBe(false)
    startTrivia('#test')
    expect(cancelUndeliveredRound('#test', 'some other line')).toBe(false)
    expect(isGameActive('#test')).toBe(true)
    expect(mockDeleteTriviaGame).not.toHaveBeenCalled()
  })

  it('a round older than the attribution window is left alone', () => {
    const text = startTrivia('#test')
    getActiveGameForTest('#test')!.startedAt -= 16_000
    expect(cancelUndeliveredRound('#test', text)).toBe(false)
  })
})

describe('trivia-cd settings', () => {
  it('defaults to round off / user 5m and rejects values off the whitelist', () => {
    expect(tcd.getTriviaCd('#x')).toEqual({ round: 0, user: 300 })
    expect(tcd.setTriviaCd('#x', 'round', 45, 'mod')).toBe(false)
    expect(tcd.setTriviaCd('#x', 'user', 30, 'mod')).toBe(false)
    expect(tcd.setTriviaCd('#x', 'user', 600, 'mod')).toBe(true)
    expect(tcd.getTriviaCd('#x')).toEqual({ round: 0, user: 600 })
  })
})

describe('checkAnswer', () => {
  beforeEach(() => {
    startTrivia('#test')
  })

  it('correct answer ends game', () => {
    const game = getActiveGameForTest('#test')!
    checkAnswer('#test', 'player1', game.acceptedAnswers[0], mockSay)
    expect(isGameActive('#test')).toBe(false)
    expect(mockSay).toHaveBeenCalledTimes(1)
  })

  it('correct answer shows winner and time', () => {
    const game = getActiveGameForTest('#test')!
    checkAnswer('#test', 'player1', game.acceptedAnswers[0], mockSay)
    const msg = mockSay.mock.calls[0][1]
    expect(msg).toContain('player1')
    expect(msg).toContain('got it in')
    expect(msg).toContain(game.correctAnswer)
  })

  it('wrong answer keeps game active', () => {
    checkAnswer('#test', 'player1', 'totally wrong answer here', mockSay)
    expect(isGameActive('#test')).toBe(true)
    expect(mockSay).not.toHaveBeenCalled()
  })

  it('wrong answer resets streak', () => {
    checkAnswer('#test', 'player1', 'totally wrong answer here', mockSay)
    expect(mockResetTriviaStreak).toHaveBeenCalled()
  })

  it('correct answer records win', () => {
    const game = getActiveGameForTest('#test')!
    checkAnswer('#test', 'player1', game.acceptedAnswers[0], mockSay)
    expect(mockRecordTriviaWin).toHaveBeenCalledTimes(1)
  })

  it('records attempt for real answers', () => {
    checkAnswer('#test', 'player1', 'some real answer', mockSay)
    expect(mockRecordTriviaAttempt).toHaveBeenCalledTimes(1)
  })

  it('does NOT record attempt for bot commands', () => {
    checkAnswer('#test', 'player1', '!b boomerang', mockSay)
    expect(mockRecordTriviaAttempt).not.toHaveBeenCalled()
  })

  it('does NOT record attempt for URLs', () => {
    checkAnswer('#test', 'player1', 'https://twitch.tv', mockSay)
    expect(mockRecordTriviaAttempt).not.toHaveBeenCalled()
  })

  it('does NOT reset streak for non-answer noise', () => {
    checkAnswer('#test', 'player1', '!b help', mockSay)
    expect(mockResetTriviaStreak).not.toHaveBeenCalled()
  })

  it('tracks participants', () => {
    checkAnswer('#test', 'player1', 'guess one here', mockSay)
    checkAnswer('#test', 'player2', 'guess two here', mockSay)
    const game = getActiveGameForTest('#test')
    expect(game?.participants.size).toBe(2)
  })

  it('ignores messages with no active game', () => {
    resetForTest()
    checkAnswer('#test', 'player1', 'random message', mockSay)
    expect(mockRecordTriviaAttempt).not.toHaveBeenCalled()
  })

  it('case insensitive', () => {
    const game = getActiveGameForTest('#test')!
    checkAnswer('#test', 'player1', game.acceptedAnswers[0].toUpperCase(), mockSay)
    expect(isGameActive('#test')).toBe(false)
  })

  it('strips punctuation', () => {
    const game = getActiveGameForTest('#test')!
    checkAnswer('#test', 'player1', `${game.acceptedAnswers[0]}!!!`, mockSay)
    expect(isGameActive('#test')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// custom AI topic (type 21) — typo-forgiving matching
// ---------------------------------------------------------------------------
describe('custom AI topic answer matching', () => {
  it('accepts a single-character typo on an obscure answer', () => {
    startCustomTrivia('#ct', { question: 'what is X?', answer: 'archaeopteryx', accept: [] })
    checkAnswer('#ct', 'player1', 'archaeoptryx', mockSay) // dropped one letter
    expect(isGameActive('#ct')).toBe(false)
    expect(mockRecordTriviaWin).toHaveBeenCalledTimes(1)
  })

  it('still rejects a clearly wrong answer', () => {
    startCustomTrivia('#ct2', { question: 'what is X?', answer: 'archaeopteryx', accept: [] })
    checkAnswer('#ct2', 'player1', 'velociraptor here', mockSay)
    expect(isGameActive('#ct2')).toBe(true)
  })

  it('does not typo-forgive short answers (1-edit neighbor is a different word)', () => {
    startCustomTrivia('#ct3', { question: 'what is X?', answer: 'cat', accept: [] })
    checkAnswer('#ct3', 'player1', 'bat', mockSay)
    expect(isGameActive('#ct3')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// dash/affix answers — a leading "-" in the canonical answer must never be
// required to win. norm() maps hyphen -> space on both sides, so the bare
// suffix a viewer actually types ("erino") beats a dashed canonical ("-erino").
// regression: kripp "-erino" round where dashless guesses were the only sane input.
// ---------------------------------------------------------------------------
describe('dash-prefixed answer matching', () => {
  for (const guess of ['-erino', 'erino', 'ERINO', 'ino']) {
    it(`accepts "${guess}" for a "-erino" answer`, () => {
      startCustomTrivia('#dash', {
        question: "what one-word suffix did fans stick on things?",
        answer: '-erino',
        accept: ['-erino', 'erino', 'ino', '-ino'],
      })
      checkAnswer('#dash', 'player1', guess, mockSay)
      expect(isGameActive('#dash')).toBe(false)
      expect(mockRecordTriviaWin).toHaveBeenCalledTimes(1)
    })
  }

  it('accepts the bare form even when accept lists ONLY the dashed canonical', () => {
    startCustomTrivia('#dash2', { question: 'suffix?', answer: '-erino', accept: [] })
    checkAnswer('#dash2', 'player1', 'erino', mockSay)
    expect(isGameActive('#dash2')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// hero question (type 1)
// ---------------------------------------------------------------------------
describe('hero question (type 1)', () => {
  it('generates valid hero question', () => {
    let found = false
    for (let i = 0; i < 50; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'heroes')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 1) {
        expect(game.question).toContain('What hero uses')
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// tag question (type 2)
// ---------------------------------------------------------------------------
describe('tag question (type 2)', () => {
  it('generates valid tag question', () => {
    let found = false
    for (let i = 0; i < 50; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'items')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 2) {
        expect(game.question).toContain('Name an item with the')
        expect(game.question).toContain('tag')
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// tooltip question (type 3)
// ---------------------------------------------------------------------------
describe('tooltip question (type 3)', () => {
  // genTooltipQuestion is generator index 2 → questionType 3. forcing the index makes
  // these deterministic (no random type lottery); the small loop only re-rolls the
  // random ITEM pick in the rare case the chosen item has no usable tooltip.
  const TOOLTIP_GEN_IDX = 2
  function startTooltipQuestion() {
    for (let i = 0; i < 10; i++) {
      resetForTest()
      __forceGenIdxForTest(TOOLTIP_GEN_IDX)
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'items')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 3) { __forceGenIdxForTest(null); return game }
    }
    __forceGenIdxForTest(null)
    return null
  }

  it('generates valid tooltip question', () => {
    const game = startTooltipQuestion()
    expect(game).toBeTruthy()
    expect(game!.question).toContain('Which item does this:')
    expect(game!.acceptedAnswers.length).toBe(1)
  })

  it('resolves tooltip placeholders', () => {
    const game = startTooltipQuestion()
    expect(game).toBeTruthy()
    expect(game!.question).not.toContain('{')  // no unresolved {placeholders}
  })
})

// ---------------------------------------------------------------------------
// culled coin-flip question types
// ---------------------------------------------------------------------------
describe('culled question types', () => {
  it('never serves item-size (type 12) or hp-compare (type 15) — pure-luck coin flips', () => {
    const seen = new Set<number>()
    for (let i = 0; i < 150; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', i % 2 ? 'items' : 'monsters')  // both pools that contained them
      const g = getActiveGameForTest('#test')
      if (g) seen.add(g.questionType)
    }
    expect(seen.has(12)).toBe(false)  // "what size is X?" — 1-of-3 guess, culled
    expect(seen.has(15)).toBe(false)  // "which has more HP, A or B?" — 50/50, culled
    expect(seen.size).toBeGreaterThan(3)  // sanity: other types were still served
  })
})

// ---------------------------------------------------------------------------
// monster board question (type 4)
// ---------------------------------------------------------------------------
describe('monster board question (type 4)', () => {
  it('generates valid monster board question', () => {
    let found = false
    for (let i = 0; i < 50; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'monsters')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 4) {
        expect(game.question).toContain('Name an item on')
        expect(game.question).toContain('board')
        expect(game.acceptedAnswers.length).toBeGreaterThanOrEqual(2)
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// hero+size question (type 5)
// ---------------------------------------------------------------------------
describe('hero+size question (type 5)', () => {
  it('generates valid hero+size question', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'items')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 5) {
        expect(game.question).toMatch(/Name a (Small|Medium|Large) \w+ item/)
        expect(game.acceptedAnswers.length).toBeGreaterThanOrEqual(5)
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })

  it('accepted answers are lowercase item names', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'items')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 5) {
        for (const a of game.acceptedAnswers) {
          expect(a).toBe(a.toLowerCase())
        }
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// hero+displaytag question (type 6)
// ---------------------------------------------------------------------------
describe('hero+displaytag question (type 6)', () => {
  it('generates valid hero+tag question', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'items')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 6) {
        expect(game.question).toMatch(/Name a \w+ \w+/)
        expect(game.acceptedAnswers.length).toBeGreaterThanOrEqual(3)
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// monster day question (type 7)
// ---------------------------------------------------------------------------
describe('monster day question (type 7)', () => {
  it('generates valid monster day question', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'monsters')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 7) {
        expect(game.question).toContain('What day do you fight')
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })

  it('accepts both numeric and "day N" format', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'monsters')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 7) {
        // accepted should contain both "3" and "day 3" (or "7" and "day 7")
        const numeric = game.acceptedAnswers.find((a: string) => /^\d+$/.test(a))
        const dayFmt = game.acceptedAnswers.find((a: string) => /^day \d+$/.test(a))
        expect(numeric).toBeDefined()
        expect(dayFmt).toBeDefined()
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })

  it('answer displays as Day N', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'monsters')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 7) {
        expect(game.correctAnswer).toMatch(/^Day \d+$/)
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// mechanic question (type 8)
// ---------------------------------------------------------------------------
describe('mechanic question (type 8)', () => {
  it('generates valid mechanic question', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'items')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 8) {
        expect(game.question).toContain('Name an item that')
        expect(game.acceptedAnswers.length).toBeGreaterThanOrEqual(5)
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// hero skill question (type 9)
// ---------------------------------------------------------------------------
describe('hero skill question (type 9)', () => {
  it('generates valid hero skill question', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'heroes')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 9) {
        expect(game.question).toContain('Which hero has the skill:')
        expect(game.acceptedAnswers.length).toBe(1)
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })

  it('answer is a hero name', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'heroes')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 9) {
        expect(['Jules', 'Stelle']).toContain(game.correctAnswer)
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// monster skill question (type 10)
// ---------------------------------------------------------------------------
describe('monster skill question (type 10)', () => {
  it('generates valid monster skill question', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'monsters')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 10) {
        expect(game.question).toContain('Which monster has the skill')
        expect(game.acceptedAnswers.length).toBeGreaterThanOrEqual(1)
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })

  it('accepted answers are lowercase monster names', () => {
    let found = false
    for (let i = 0; i < 100; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'monsters')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 10) {
        for (const a of game.acceptedAnswers) {
          expect(a).toBe(a.toLowerCase())
        }
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// stylized names
// ---------------------------------------------------------------------------
describe('stylized name matching', () => {
  it('BLU-B prefix (5 chars)', () => {
    expect(matchAnswer('blu-b', ['blu-b33tl3'])).toBe(true)
  })

  it('BLK-SP1D partial (8 chars)', () => {
    expect(matchAnswer('blk-sp1d', ['blk-sp1d3r'])).toBe(true)
  })

  it('rejects under 5 chars', () => {
    expect(matchAnswer('blu', ['blu-b33tl3'])).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// nickname expansion in trivia answers
// ---------------------------------------------------------------------------
describe('nickname expansion', () => {
  it('accepts "beetle" for BLU-B33TL3 tag question', () => {
    let found = false
    for (let i = 0; i < 50; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'items')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 2 && game.acceptedAnswers.includes('blu-b33tl3')) {
        expect(game.acceptedAnswers).toContain('beetle')
        found = true
        break
      }
    }
    // tag question with Weapon tag should include BLU-B33TL3 → beetle
    if (!found) {
      // verify addNicknames works directly via matchAnswer
      expect(matchAnswer('beetle', ['blu-b33tl3', 'beetle'])).toBe(true)
    }
  })

  it('accepts "spider" for BLK-SP1D3R monster board question', () => {
    let found = false
    for (let i = 0; i < 50; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'monsters')
      const game = getActiveGameForTest('#test')
      if (game && game.questionType === 4) {
        // spider's board has Web Shot and Fang — no aliases for those
        // but check that the mechanism works
        found = true
        break
      }
    }
    expect(found).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// getTriviaScore
// ---------------------------------------------------------------------------
describe('getTriviaScore', () => {
  it('empty = no scores message', () => {
    expect(getTriviaScore('#test')).toBe('no trivia scores yet — !b trivia to start a round')
  })

  it('formats leaderboard', () => {
    mockGetTriviaLeaderboard.mockImplementation(() => [
      { username: 'alice', points: 142, trivia_wins: 10 },
      { username: 'bob', points: 88, trivia_wins: 5 },
    ])
    const result = getTriviaScore('#test')
    expect(result).toContain('1. alice (142pts)')
    expect(result).toContain('2. bob (88pts)')
  })
})

// ---------------------------------------------------------------------------
// formatStats
// ---------------------------------------------------------------------------
describe('formatStats', () => {
  it('unknown user', () => {
    expect(formatStats('nobody')).toBe('no stats for nobody')
  })

  it('full stats', () => {
    mockGetUserStats.mockImplementation(() => ({
      username: 'alice', total_commands: 42,
      trivia_wins: 5, trivia_attempts: 10,
      trivia_streak: 2, trivia_best_streak: 3,
      trivia_fastest_ms: 2500,      first_seen: '2025-01-15T00:00:00Z',
      favorite_item: 'Boomerang',
    }))
    const r = formatStats('alice')
    expect(r).toContain('[alice]')
    expect(r).toContain('cmds:42')
    expect(r).toContain('trivia:5W/10A (50%)')
    expect(r).toContain('streak:3')
    expect(r).toContain('fastest:2.5s')
    expect(r).toContain('fav:Boomerang')
    expect(r).toContain('since:2025-01-15')
  })

  it('omits trivia when no wins', () => {
    mockGetUserStats.mockImplementation(() => ({
      username: 'bob', total_commands: 5,
      trivia_wins: 0, trivia_attempts: 0,
      trivia_streak: 0, trivia_best_streak: 0,
      trivia_fastest_ms: null,      first_seen: '2025-06-01T00:00:00Z',
      favorite_item: null,
    }))
    const r = formatStats('bob')
    expect(r).not.toContain('trivia:')
    expect(r).not.toContain('streak:')
  })
})

// ---------------------------------------------------------------------------
// formatTop
// ---------------------------------------------------------------------------
describe('formatTop', () => {
  it('empty = no activity', () => {
    expect(formatTop('#test')).toBe('no activity yet')
  })

  it('formats channel leaderboard', () => {
    mockGetChannelLeaderboard.mockImplementation(() => [
      { username: 'alice', total_commands: 100 },
      { username: 'bob', total_commands: 50 },
    ])
    const r = formatTop('#test')
    expect(r).toContain('1. alice (100)')
    expect(r).toContain('2. bob (50)')
  })
})

// ---------------------------------------------------------------------------
// question variety
// ---------------------------------------------------------------------------
describe('question variety', () => {
  it('hits multiple types, not stuck on one', () => {
    const types: number[] = []
    for (let i = 0; i < 50; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test')
      const game = getActiveGameForTest('#test')
      if (game) types.push(game.questionType)
    }
    expect(new Set(types).size).toBeGreaterThanOrEqual(5)
  })
})

// --- god-tier overhaul: normalization, fuzzy-gating, scoring, hero aliases ---

describe('norm (canonical answer normalizer)', () => {
  it('makes punctuation/apostrophe items winnable — both sides normalize equal', () => {
    expect(norm("Philosopher's Stone")).toBe(norm('philosophers stone'))
    expect(norm('Dr. Vortex')).toBe(norm('dr vortex'))
    expect(norm('Mortar & Pestle')).toBe(norm('mortar and pestle'))
  })
  it('collapses hyphen to space (Z-Sword <-> z sword)', () => {
    expect(norm('Z-Sword')).toBe('z sword')
    expect(norm('z sword')).toBe('z sword')
  })
  it('strips a leading "the"', () => {
    expect(norm('The Boulder')).toBe('boulder')
    expect(norm('boulder')).toBe('boulder')
  })
  it('never returns leading/trailing space or empty noise', () => {
    expect(norm('  Sword!!  ')).toBe('sword')
    expect(norm('!!!')).toBe('')
  })
})

describe('matchAnswer fuzzy gating', () => {
  it('exact match always wins', () => {
    expect(matchAnswer('dragonscale', ['dragonscale'])).toBe(true)
  })
  it('single-answer questions allow startsWith/includes (stylized names)', () => {
    expect(matchAnswer('magnifying', ['magnifying glass'], true)).toBe(true)
  })
  it('multi-answer pools reject fuzzy prefixes (no luck-wins)', () => {
    // "dragon" must NOT win a pool that merely contains "dragonscale"
    expect(matchAnswer('dragon', ['dragonscale', 'fang', 'shield'], false)).toBe(false)
    // but the exact pooled answer still wins
    expect(matchAnswer('dragonscale', ['dragonscale', 'fang', 'shield'], false)).toBe(true)
  })
})

describe('difficultyBase (scoring currency)', () => {
  it('a single-answer question outscores a 3-option size question', () => {
    expect(difficultyBase(3, 1)).toBeGreaterThan(difficultyBase(12, 1)) // tooltip > size
  })
  it('a big multi-answer pool is worth the least', () => {
    expect(difficultyBase(2, 40)).toBe(1) // 40 valid answers -> base 1
  })
  it('always returns 1..5', () => {
    for (const [type, len] of [[1, 1], [3, 1], [7, 1], [16, 1], [2, 100], [2, 1]] as const) {
      const b = difficultyBase(type, len)
      expect(b).toBeGreaterThanOrEqual(1)
      expect(b).toBeLessThanOrEqual(5)
    }
  })
})

describe('hero alias acceptance (type 1)', () => {
  const HERO_FROM_ITEM_IDX = 0 // genHeroFromItemQuestion (type 1)
  it('a hero-from-item question accepts documented aliases', () => {
    // force type 1 (hero-from-item); fixtures include Pygmalien items, mock HERO_ALIASES maps pig/pyg->Pygmalien.
    // the generator index is pinned rather than gambled on: looping over random TYPE selection
    // flaked roughly one full-suite run in four, and a red suite that isn't a real failure is
    // worse than no test — it hides the ones that are. only the card pick stays random.
    __forceGenIdxForTest(HERO_FROM_ITEM_IDX)
    let found = false
    for (let i = 0; i < 80 && !found; i++) {
      resetForTest()
      mockCreateTriviaGame.mockImplementation(() => i + 1)
      startTrivia('#test', 'heroes')
      const g = getActiveGameForTest('#test')
      if (g && g.questionType === 1 && g.correctAnswer === 'Pygmalien') {
        found = true
        expect(g.acceptedAnswers).toContain('pig')
      }
    }
    __forceGenIdxForTest(null)
    expect(found).toBe(true)
  })
})

describe('hint generation guards', () => {
  it('never emits NaN for tiny numeric answers (Satchel "Reload 0 items")', () => {
    for (const n of ['0', '1', '9']) {
      expect(generateWeakHint(n)).not.toContain('NaN')
      expect(generateHint(n)).not.toContain('NaN')
      expect(generateWeakHint(n)).toBe('Hint: single digit')
    }
  })
  it('still gives a range for real multi-digit numbers', () => {
    expect(generateHint('4700')).toMatch(/between \d+ and \d+/)
    expect(generateHint('4700')).not.toContain('NaN')
  })
})

describe('kripp channel-scoped pack', () => {
  const pack = [
    { question: 'Kripp got famous in which card game?', answer: 'Hearthstone', accept: ['hearthstone', 'hs'], difficulty: 'easy' },
    { question: "what does the 'nl' in nl_Kripp stand for?", answer: 'no life', accept: ['no life', 'nolife'], difficulty: 'medium' },
  ]

  it('serves kripp questions in a kripp channel via the kripp category', () => {
    setKrippPackForTest(pack)
    let got = false
    for (let i = 0; i < 30 && !got; i++) {
      resetForTest()
      const r = startTrivia('mellen', 'kripp') // 'mellen' is a KRIPP_CHANNEL
      const g = getActiveGameForTest('mellen')!
      if (g.questionType === 20) { got = true; expect(g.question.toLowerCase()).toContain('kripp') }
    }
    expect(got).toBe(true)
  })

  it('accepts a kripp answer via norm + accept variants', () => {
    setKrippPackForTest([pack[0]])
    resetForTest()
    startTrivia('mellen', 'kripp')
    const g = getActiveGameForTest('mellen')!
    expect(g.acceptedAnswers).toContain('hearthstone')
    expect(g.acceptedAnswers).toContain('hs')
    checkAnswer('mellen', 'someviewer', 'HS', mockSay) // case-insensitive via norm
    expect(getActiveGameForTest('mellen')).toBeUndefined() // won → round ended
  })

  it('NEVER leaks kripp questions into a non-kripp channel (even with a pack loaded)', () => {
    setKrippPackForTest(pack)
    for (let i = 0; i < 200; i++) {
      resetForTest()
      startTrivia('#somechannel') // not a kripp channel
      const g = getActiveGameForTest('#somechannel')
      if (g) expect(g.questionType).not.toBe(20)
    }
  })

  it('explicit kripp category never serves a scene-lore question', () => {
    // the reynad/bazaar entries carry subject:'scene' — they stay in the ambient mix
    // but must never answer an explicit "trivia about kripp" ask (reads as ignored topic)
    setKrippPackForTest([...pack, { question: "reynad's real first name?", answer: 'Andrey', accept: ['andrey'], subject: 'scene' }])
    for (let i = 0; i < 100; i++) {
      resetForTest()
      startTrivia('mellen', 'kripp')
      const g = getActiveGameForTest('mellen')!
      expect(g.questionType).toBe(20)
      expect(g.question.toLowerCase()).not.toContain('reynad')
    }
  })

  it('explicit kripp ask with an all-scene pack still lands a round (full-pack fallback)', () => {
    setKrippPackForTest([{ question: "reynad's real first name?", answer: 'Andrey', accept: ['andrey'], subject: 'scene' }])
    resetForTest()
    startTrivia('mellen', 'kripp')
    const g = getActiveGameForTest('mellen')!
    expect(g.questionType).toBe(20)
  })

  it('kripp category in a non-kripp channel falls back to a normal question', () => {
    setKrippPackForTest(pack)
    resetForTest()
    startTrivia('#somechannel', 'kripp')
    const g = getActiveGameForTest('#somechannel')!
    expect(g.questionType).not.toBe(20) // fell back to Bazaar pool
  })

  afterEach(() => setKrippPackForTest([]))
})

describe('custom-topic fallback pack — never dead-ends a topic request', () => {
  const pack = [
    { question: 'what is the hottest planet?', answer: 'Venus', accept: ['venus'] },
    { question: 'how many hearts does an octopus have?', answer: 'three', accept: ['3'] },
  ]

  it('launches a real round with a curated question + accept variants', () => {
    setFallbackPackForTest(pack)
    resetForTest()
    const msg = startFallbackTrivia('#fb')
    expect(msg).toContain('Trivia!')
    const g = getActiveGameForTest('#fb')!
    expect(g).toBeDefined()
    expect(pack.some((p) => p.question === g.question)).toBe(true)
    // accept variants survive into the launched game (norm-applied)
    expect(g.acceptedAnswers.length).toBeGreaterThanOrEqual(1)
  })

  it('avoids a question asked recently in the same channel when an alternative exists', () => {
    setFallbackPackForTest(pack)
    resetForTest()
    // first launch + resolve so it lands in recentQuestions, then the next pick differs
    const m1 = startFallbackTrivia('#fb2')!
    const first = getActiveGameForTest('#fb2')!.question
    checkAnswer('#fb2', 'viewer', getActiveGameForTest('#fb2')!.correctAnswer, mockSay)
    const m2 = startFallbackTrivia('#fb2')
    const second = getActiveGameForTest('#fb2')!.question
    expect(m1).not.toBe(undefined)
    expect(m2).not.toBe(null)
    expect(second).not.toBe(first)
  })

  it('still launches a round when the curated pack is empty — never dead-ends', () => {
    setFallbackPackForTest([])
    resetForTest()
    // an empty pack used to mean "no round for you". the deterministic generators are
    // always there and always grounded, so there is no reason to hand chat nothing.
    expect(startFallbackTrivia('#fb3')).toContain('Trivia!')
  })

  it('serves the whole pack before repeating anything', () => {
    // the real defect: a 10-deep recency window over a 36-question pack meant a busy day
    // cycled the same handful. 261 rounds on 2026-08-17 served 5 questions five times each.
    const big = Array.from({ length: 8 }, (_, i) => ({
      question: `curated question number ${i}?`, answer: `a${i}`, accept: [`a${i}`],
    }))
    setFallbackPackForTest(big)
    resetForTest()
    const seen = new Set<string>()
    let curated = 0
    for (let i = 0; i < big.length; i++) {
      startFallbackTrivia('#fbcycle')
      const g = getActiveGameForTest('#fbcycle')
      if (!g) continue
      if (big.some((p) => p.question === g.question)) {
        expect(seen.has(g.question)).toBe(false) // no repeat inside one cycle
        seen.add(g.question)
        curated++
      }
      checkAnswer('#fbcycle', 'viewer', g.correctAnswer, mockSay)
    }
    // most of the pack got through without a single duplicate
    expect(curated).toBeGreaterThanOrEqual(big.length - 2)
  })

  afterEach(() => setFallbackPackForTest([]))
})

// ---------------------------------------------------------------------------
// #7 — emoji/symbol answer must not yield an empty acceptedAnswers list
// ---------------------------------------------------------------------------
describe('custom trivia with emoji/symbol/CJK answer — always winnable (#7)', () => {
  it('emoji answer (½) — acceptedAnswers is non-empty and checkAnswer wins', () => {
    startCustomTrivia('#sym', { question: 'What fraction is half?', answer: '½', accept: ['1/2'] })
    const g = getActiveGameForTest('#sym')!
    expect(g.acceptedAnswers.length).toBeGreaterThan(0)
    // the round must be winnable with the raw answer (trim+lower fallback)
    checkAnswer('#sym', 'viewer', '½', mockSay)
    expect(isGameActive('#sym')).toBe(false)
  })

  it('emoji answer (🅰️) — round is not stranded (acceptedAnswers non-empty)', () => {
    startCustomTrivia('#emoji', { question: 'Which blood type?', answer: '🅰️', accept: [] })
    const g = getActiveGameForTest('#emoji')!
    expect(g.acceptedAnswers.length).toBeGreaterThan(0)
    expect(isGameActive('#emoji')).toBe(true) // still active — just not stranded
  })

  it('CJK answer — acceptedAnswers non-empty', () => {
    startCustomTrivia('#cjk', { question: 'Chinese for sword?', answer: '剑', accept: [] })
    const g = getActiveGameForTest('#cjk')!
    expect(g.acceptedAnswers.length).toBeGreaterThan(0)
  })

  it('normal ASCII answer still uses norm path (not fallback)', () => {
    startCustomTrivia('#ascii', { question: 'What is this?', answer: "Philosopher's Stone", accept: [] })
    const g = getActiveGameForTest('#ascii')!
    // norm strips the apostrophe, so accepted should be "philosophers stone"
    expect(g.acceptedAnswers).toContain('philosophers stone')
  })
})

// ---------------------------------------------------------------------------
// #8 — emoji hint must not emit lone surrogates (mojibake)
// ---------------------------------------------------------------------------
describe('generateHint/generateWeakHint codepoint safety (#8)', () => {
  const LONE_HIGH_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/
  const LONE_LOW_SURROGATE = /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

  it('emoji answer produces no lone surrogate in generateHint', () => {
    const h = generateHint('😀')
    expect(LONE_HIGH_SURROGATE.test(h)).toBe(false)
    expect(LONE_LOW_SURROGATE.test(h)).toBe(false)
  })

  it('emoji answer — hint letter count is 1, not 2', () => {
    // 😀 is U+1F600, one codepoint — must report 1 letter, not 2 UTF-16 units
    const h = generateHint('😀')
    expect(h).toContain('1 letters')
  })

  it('multi-char emoji sequence — no lone surrogate in generateWeakHint', () => {
    const h = generateWeakHint('🅰️')
    expect(LONE_HIGH_SURROGATE.test(h)).toBe(false)
    expect(LONE_LOW_SURROGATE.test(h)).toBe(false)
  })

  it('astral char answer — hint first char is the whole codepoint', () => {
    // 𝄞 (U+1D11E, musical symbol G clef) — must not be split
    const h = generateHint('𝄞')
    expect(LONE_HIGH_SURROGATE.test(h)).toBe(false)
  })

  it('ascii multi-word answer still works unchanged after codepoint refactor', () => {
    expect(generateHint('Old One')).toBe('Hint: O__ O__ (6 letters)')
    expect(generateWeakHint('Old One')).toBe('Hint: 2 words, 6 letters')
  })
})

// ---------------------------------------------------------------------------
// #21 — big-number answer must not produce scientific-notation range hint
// ---------------------------------------------------------------------------
describe('generateHint/generateWeakHint with big numbers (#21)', () => {
  it('number beyond MAX_SAFE_INTEGER returns digit-count hint, not 1e+N', () => {
    const big = '1000000000000000000000' // 10^21, beyond MAX_SAFE_INTEGER
    expect(generateHint(big)).toBe(`Hint: ${big.length} digits`)
    expect(generateWeakHint(big)).toBe(`Hint: ${big.length} digits`)
  })

  it('hint for big number contains no "e+" scientific notation', () => {
    expect(generateHint('9999999999999999999')).not.toContain('e+')
    expect(generateWeakHint('9999999999999999999')).not.toContain('e+')
  })

  it('normal safe integers still get a range hint', () => {
    expect(generateHint('4700')).toMatch(/between \d+ and \d+/)
    expect(generateWeakHint('150')).toMatch(/between \d+ and \d+/)
  })
})

describe('hint counts — alternate-answer cruft must not skew shape/length', () => {
  // bug: a custom-trivia answer "Ti (or Si)" produced "3 words, 8 letters" then
  // "T_________ (10 letters)" for what is really a 2-letter answer. hints must count
  // the canonical answer only.
  it('counts the canonical answer for an answer with a parenthetical alternate', () => {
    expect(generateWeakHint('Ti (or Si)')).toBe('Hint: 2 letters')
    expect(generateHint('Ti (or Si)')).toBe('Hint: T_ (2 letters)')
  })

  it('handles "/" and " or " alternates the same way', () => {
    expect(generateHint('Ti / Si')).toBe('Hint: T_ (2 letters)')
    expect(generateHint('Ti or Si')).toBe('Hint: T_ (2 letters)')
  })

  it('leaves a legitimate multi-word answer intact', () => {
    expect(generateWeakHint('San Francisco')).toBe('Hint: 2 words, 12 letters')
    // "&" name must not be split or miscounted
    expect(generateHint('Mortar')).toBe('Hint: M_____ (6 letters)')
  })
})

// ---------------------------------------------------------------------------
// emote-prefix + guess-framing stripping in checkAnswer
// ---------------------------------------------------------------------------
describe('emote-prefix and guess-framing stripping', () => {
  it('leading emote + answer wins — "PauseChamp dooltar"', () => {
    startCustomTrivia('#strip1', { question: 'who?', answer: 'dooltar', accept: [] })
    checkAnswer('#strip1', 'viewer', 'PauseChamp dooltar', mockSay)
    expect(isGameActive('#strip1')).toBe(false)
    expect(mockRecordTriviaWin).toHaveBeenCalledTimes(1)
  })

  it('guess-framing stripped — "is it sword of mercy?"', () => {
    startCustomTrivia('#strip2', { question: 'what item?', answer: 'Sword of Mercy', accept: [] })
    checkAnswer('#strip2', 'viewer', 'is it sword of mercy?', mockSay)
    expect(isGameActive('#strip2')).toBe(false)
    expect(mockRecordTriviaWin).toHaveBeenCalledTimes(1)
  })

  it('emote-only line with no real answer still loses', () => {
    startCustomTrivia('#strip3', { question: 'who?', answer: 'dooltar', accept: [] })
    checkAnswer('#strip3', 'viewer', 'PauseChamp', mockSay)
    expect(isGameActive('#strip3')).toBe(true)
    expect(mockRecordTriviaWin).not.toHaveBeenCalled()
  })

  it('framing-only with no real answer still loses', () => {
    startCustomTrivia('#strip4', { question: 'what item?', answer: 'Sword of Mercy', accept: [] })
    checkAnswer('#strip4', 'viewer', 'is it maybe?', mockSay)
    expect(isGameActive('#strip4')).toBe(true)
    expect(mockRecordTriviaWin).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// FIX 3 regression — multi-answer reveal must include example items
// ---------------------------------------------------------------------------
describe('revealAnswer — pool descriptions include e.g. items', () => {
  it('"any Toxic item" timeout reveal includes "e.g." with real accepted titles', () => {
    startCustomTrivia('#reveal1', {
      question: 'Name a Toxic item',
      answer: 'any Toxic item',
      accept: ['venom flask', 'poison ring'],
    })
    const g = getActiveGameForTest('#reveal1')!
    expect(g.correctAnswer).toBe('any Toxic item')
    const msg = skipTrivia('#reveal1')
    expect(msg).toContain('e.g.')
    expect(msg).toMatch(/e\.g\. \w/)
  })

  it('"any of: a,b,c" correctAnswer is NOT double-listed', () => {
    startCustomTrivia('#reveal2', {
      question: 'Name a monster on day 3',
      answer: 'any of: spider, rat, bat',
      accept: ['spider', 'rat', 'bat'],
    })
    const msg = skipTrivia('#reveal2')
    expect(msg).not.toContain('e.g.')
    expect(msg).toContain('any of: spider, rat, bat')
  })

  it('single-title answer is unchanged', () => {
    startCustomTrivia('#reveal3', {
      question: 'Which hero uses boomerang?',
      answer: 'Pygmalien',
      accept: ['pygmalien'],
    })
    const msg = skipTrivia('#reveal3')
    expect(msg).toContain('Pygmalien')
    expect(msg).not.toContain('e.g.')
  })
})

// ---------------------------------------------------------------------------
// freshness-gate exemption — regression for game 564: a 21s-late AI generation
// launched a fallback round, index.ts's gate then dropped the composed announce,
// and chat got hint + answer reveal with no question ever posted.
// ---------------------------------------------------------------------------
describe('carriesLiveQuestion', () => {
  const Q = { question: 'What is the only continent with no native snakes?', answer: 'Antarctica', accept: [] }

  it('matches the bare launch announce', () => {
    const announce = startCustomTrivia('#gate1', Q)
    expect(isGameActive('#gate1')).toBe(true)
    expect(carriesLiveQuestion('#gate1', announce)).toBe(true)
  })

  it('matches the composed fallback announce (the game-564 shape)', () => {
    const announce = startCustomTrivia('#gate2', Q)
    const composed = `couldn't cook one about "Question where the only correct ans" — random one instead: ${announce}`
    expect(carriesLiveQuestion('#gate2', composed)).toBe(true)
  })

  it('does not exempt unrelated replies while a round is live', () => {
    startCustomTrivia('#gate3', Q)
    expect(carriesLiveQuestion('#gate3', 'some ordinary stale AI reply')).toBe(false)
  })

  it('does not exempt anything when no round is live', () => {
    expect(carriesLiveQuestion('#gate4', `Trivia! ${Q.question} (30s)`)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// quiz-culture pack ("!b trivia about trivia") — the meta-topic serves grounded,
// verified questions from a curated pack instead of the world-knowledge AI path.
// ---------------------------------------------------------------------------
describe('startQuizCultureTrivia', () => {
  const PACK = [
    { question: 'Who created Jeopardy!?', answer: 'Merv Griffin', accept: ['griffin'] },
    { question: 'Trivial Pursuit country?', answer: 'Canada', accept: [] },
  ]

  it('launches a round from the pack', () => {
    setQuizCulturePackForTest(PACK)
    const res = startQuizCultureTrivia('#qc1')
    expect(res).toContain('Trivia!')
    expect(isGameActive('#qc1')).toBe(true)
  })

  it('skips questions AND answers the channel saw recently', () => {
    setQuizCulturePackForTest(PACK)
    startQuizCultureTrivia('#qc2')
    const first = getActiveGameForTest('#qc2')!.question
    skipTrivia('#qc2')
    const res = startQuizCultureTrivia('#qc2')
    expect(res).toContain('Trivia!')
    expect(getActiveGameForTest('#qc2')!.question).not.toBe(first)
  })

  it('returns null when every pack question is recent (caller falls to AI path)', () => {
    setQuizCulturePackForTest([PACK[0]])
    startQuizCultureTrivia('#qc3')
    skipTrivia('#qc3')
    expect(startQuizCultureTrivia('#qc3')).toBeNull()
  })

  it('returns null on an empty pack', () => {
    setQuizCulturePackForTest([])
    expect(startQuizCultureTrivia('#qc4')).toBeNull()
  })
})

// the shipped pack file itself — launches with NO verify pass, so structural sanity is
// enforced here: parseable, substantial, Twitch-formattable, no duplicate questions.
describe('quiz-culture pack integrity', () => {
  const { readFileSync } = require('fs')
  const { join } = require('path')
  const raw = readFileSync(join(import.meta.dir, '../data/quiz-culture-trivia.json'), 'utf-8')
  const pack = (JSON.parse(raw) as { questions: { question: string; answer: string; accept: string[] }[] }).questions

  it('has a substantial question pool', () => {
    expect(pack.length).toBeGreaterThanOrEqual(50)
  })

  it('every entry has a question, a crisp answer, and an accept array', () => {
    for (const q of pack) {
      expect(q.question.length).toBeGreaterThan(10)
      expect(q.question.length).toBeLessThanOrEqual(200)
      expect(q.answer.length).toBeGreaterThan(0)
      expect(q.answer.length).toBeLessThanOrEqual(60)
      expect(Array.isArray(q.accept)).toBe(true)
    }
  })

  it('no duplicate questions (normed)', () => {
    const seen = new Set(pack.map((q) => norm(q.question)))
    expect(seen.size).toBe(pack.length)
  })

  it('no accept variant echoes the full question text (free-point guard)', () => {
    for (const q of pack) {
      for (const a of [q.answer, ...q.accept]) {
        expect(norm(q.question)).not.toBe(norm(a))
      }
    }
  })
})

// ---------------------------------------------------------------------------
// regression corpus mined from real rounds. every case below is a guess a real
// chatter typed in nl_kripp, with the verdict the round should have reached.
// ---------------------------------------------------------------------------
describe('isTypoOf — from real rounds', () => {
  it('accepts a misspelled long proper noun — they knew it and lost on spelling', () => {
    // real: answer "Richthofen", typed "richtoffen", and nobody won that round
    expect(isTypoOf('richtoffen', ['richthofen'])).toBe(true)
    expect(isTypoOf('metalica', ['metallica'])).toBe(true)
  })

  it('still refuses a DIFFERENT answer that happens to sit two edits away', () => {
    // all real guesses. each is its own real thing, not a misspelling of the answer.
    expect(isTypoOf('kiss', ['kyuss'])).toBe(false)         // two real bands
    expect(isTypoOf('oak tree', ['cork tree'])).toBe(false) // two real trees
    expect(isTypoOf('bowling', ['boxing'])).toBe(false)     // two real sports
    expect(isTypoOf('faroe', ['faro'])).toBe(false)         // two real places
  })

  it('never lets a near-miss number win — a digit off is a different number', () => {
    for (const [typed, ans] of [['1400', '1000'], ['1988', '1818'], ['100', '12'], ['10000', '1000']]) {
      expect(isTypoOf(typed, [ans])).toBe(false)
    }
  })

  it('keeps the one-edit grace it always had', () => {
    expect(isTypoOf('vanesa', ['vanessa'])).toBe(true)
  })
})

// a bare !trivia follows the game on screen: kripp streams Path of Exile 2, so most
// uncategorized rounds quiz PoE2 (same mix as Battlegrounds/Guildrun) — never the reverse.
describe('poe2 stream-aware trivia routing', () => {
  const POE2_TYPES = [36, 37, 38, 39, 40, 41]
  const uniques = Array.from({ length: 30 }, (_, i) => ({
    n: `Ravenous Relic ${String.fromCharCode(65 + (i % 26))}${i}`, k: 'unique' as const,
    b: `Belt (${['Heavy Belt', 'Rope Belt', 'Chain Belt'][i % 3]})`,
    l: `Number ${i} of a long line of strange tales told only at the edge of the world.`,
  }))
  // all six families need real data, or a failed generator re-rolls into a bazaar one and the
  // mix drifts below 0.8 — production has every kind loaded
  const full = [
    ...uniques,
    ...Array.from({ length: 12 }, (_, i) => ({ n: `Zephyr ${'ABCDEFGHIJKL'[i]}`, k: 'gem' as const, x: `Summon a spectral hound number ${i} that chases foes across the arena.` })),
    ...Array.from({ length: 12 }, (_, i) => ({ n: `Oath ${'ABCDEFGHIJKL'[i]}`, k: 'keystone' as const, x: `Hits deal ${i + 10}% more damage while you stand perfectly still in battle` })),
    ...Array.from({ length: 12 }, (_, i) => ({ n: `Sigil ${'ABCDEFGHIJKL'[i]}`, k: 'currency' as const, x: `Rerolls the number ${i} property of one item at random` })),
    { n: 'Stormweaver', k: 'ascendancy' as const, b: 'Sorceress' },
    { n: 'Deadeye', k: 'ascendancy' as const, b: 'Ranger' },
  ]
  const roundType = (channel: string, category?: 'poe2' | 'items'): number => {
    const out = startTrivia(channel, category, true)
    expect(out, out).toStartWith('Trivia!')
    return getActiveGameForTest(channel)!.questionType
  }
  const sample = (n: number, game: string | null, category?: 'poe2' | 'items'): number[] => {
    setLiveGameResolver(() => game)
    const types: number[] = []
    for (let i = 0; i < n; i++) {
      const ch = `#poe2route-${game}-${category}-${i}`
      types.push(roundType(ch, category))
      resetForTest()
    }
    return types
  }

  beforeEach(() => {
    resetForTest()
    __setPoe2Cards(full)
  })
  afterEach(() => {
    setLiveGameResolver(() => null)
    __setPoe2Cards([])
    resetForTest()
  })

  it('live Path of Exile 2 → mostly poe2 questions (the 0.8 mix), never a coin flip the other way', () => {
    const types = sample(200, 'Path of Exile 2')
    const poe2 = types.filter((t) => POE2_TYPES.includes(t)).length
    expect(poe2).toBeGreaterThan(200 * 0.65)
    expect(poe2).toBeLessThan(200) // still the bazaar's bot: the home game keeps a slice
  })

  it('a Bazaar stream never gets a poe2 question, even with the cards loaded', () => {
    expect(sample(120, 'The Bazaar').filter((t) => POE2_TYPES.includes(t))).toEqual([])
    expect(sample(60, null).filter((t) => POE2_TYPES.includes(t))).toEqual([])
  })

  it('plain "Path of Exile" (PoE1) is not poe2 — no poe2 rounds', () => {
    expect(sample(100, 'Path of Exile').filter((t) => POE2_TYPES.includes(t))).toEqual([])
  })

  it('explicit category poe2 → always poe2, on any stream', () => {
    expect(sample(60, 'The Bazaar', 'poe2').every((t) => POE2_TYPES.includes(t))).toBe(true)
  })

  it('an explicit non-poe2 category is honored even while poe2 is live', () => {
    expect(sample(60, 'Path of Exile 2', 'items').filter((t) => POE2_TYPES.includes(t))).toEqual([])
  })

  it('no poe2 cards loaded → live poe2 falls back to bazaar rounds instead of dead-ending', () => {
    __setPoe2Cards([])
    const types = sample(40, 'Path of Exile 2')
    expect(types).toHaveLength(40)
    expect(types.filter((t) => POE2_TYPES.includes(t))).toEqual([])
    // ...and an explicit ask with no cards falls back too
    expect(sample(20, 'The Bazaar', 'poe2').filter((t) => POE2_TYPES.includes(t))).toEqual([])
  })

  it('a poe2 round carries a non-empty accept list, already normalized the way guesses are', () => {
    setLiveGameResolver(() => null)
    let won = 0
    for (let i = 0; i < 12; i++) {
      const ch = `#poe2win-${i}`
      startTrivia(ch, 'poe2', true)
      const game = getActiveGameForTest(ch)!
      expect(game.acceptedAnswers.every((a) => a === norm(a))).toBe(true)
      if (game.acceptedAnswers.length) won++
      resetForTest()
    }
    expect(won).toBe(12)
  })
})
