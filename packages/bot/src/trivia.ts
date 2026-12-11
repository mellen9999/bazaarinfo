import * as store from './store'
import { ALIASES, HERO_ALIASES } from './store'
import * as db from './db'
import { log } from './log'
import { resolveTooltip } from '@bazaarinfo/shared'
import type { Monster } from '@bazaarinfo/shared'
import { pickEmoteByMood, isEmote } from './emotes'
import { HS_GENERATORS, hsTriviaReady } from './hs-trivia'
import { isSuppressed, remainingMinutes } from './suppress'
import { GR_GENERATORS, grTriviaReady } from './gr-trivia'
import { POE2_GENERATORS, poe2TriviaReady } from './poe2-trivia'
import { isPoe2Category } from './poe2'
import { getTriviaCd, refundStarter } from './trivia-cd'

// what the channel is streaming, injected rather than imported: reaching into ai-cache
// from here drags the whole AI graph into every consumer of trivia (and broke a mocked
// module in the command tests). defaults to "unknown", which simply means no BG rounds.
let liveGameFor: (channel: string) => string | null = () => null
export function setLiveGameResolver(fn: (channel: string) => string | null): void {
  liveGameFor = fn
}
const HS_CATEGORY_RE = /hearthstone/i
const GR_CATEGORY_RE = /guild\s?run/i
import { readFileSync } from 'fs'
import { join } from 'path'

// --- channel-scoped streamer trivia packs (e.g. Kripp lore in nl_kripp) ---
// these are curated, adversarially fact-checked real-world facts about the streamer,
// only ever mixed into THAT streamer's channel. accuracy is non-negotiable (they show
// in his own chat), so the pack is human-vetted before a channel is switched on.
// subject: 'scene' marks adjacent lore (reynad, tempo, the bazaar itself) that belongs in
// the ambient channel mix but NOT in an explicit "trivia about kripp" ask — serving a
// reynad question there reads as the bot ignoring the topic. absent = about kripp himself.
interface PackQ { question: string; answer: string; accept: string[]; difficulty?: string; subject?: string }
// channels that get the kripp pack mixed in. add a channel here only after vetting.
const KRIPP_CHANNELS = new Set<string>(['mellen', 'nl_kripp']) // vetted + shipped
const KRIPP_MIX = 0.3 // ~30% of un-categorized rounds in a kripp channel are kripp questions

let krippPack: PackQ[] = []
try {
  const raw = readFileSync(join(import.meta.dir, '../data/kripp-trivia.json'), 'utf-8')
  const parsed = JSON.parse(raw) as { questions?: PackQ[] }
  krippPack = (parsed.questions ?? []).filter((q) => q.question && q.answer)
} catch (e) { log(`trivia: kripp pack parse failed: ${e}`); krippPack = [] }

// curated, human-verified general-knowledge pool — the guaranteed fallback for the
// custom-topic path (commands.ts) so a topic request NEVER dead-ends with a "try a
// clearer topic" message. fires when the AI path returns null for any reason (a niche
// topic the verifier won't confirm, the daily cap, no API key, an API hiccup). these
// launch with NO verify pass, so the file is human-vetted and accuracy is non-negotiable.
let fallbackPack: PackQ[] = []
try {
  const raw = readFileSync(join(import.meta.dir, '../data/general-trivia.json'), 'utf-8')
  const parsed = JSON.parse(raw) as { questions?: PackQ[] }
  fallbackPack = (parsed.questions ?? []).filter((q) => q.question && q.answer)
} catch (e) { log(`trivia: general pack parse failed: ${e}`); fallbackPack = [] }

// curated quiz-culture / trivia-history pool — the grounded source for the very common
// meta-topic ("!b trivia about trivia"). human-vetted + adversarially web fact-checked;
// these launch with NO verify pass, so the file's accuracy is non-negotiable.
let quizCulturePack: PackQ[] = []
try {
  const raw = readFileSync(join(import.meta.dir, '../data/quiz-culture-trivia.json'), 'utf-8')
  const parsed = JSON.parse(raw) as { questions?: PackQ[] }
  quizCulturePack = (parsed.questions ?? []).filter((q) => q.question && q.answer)
} catch (e) { log(`trivia: quiz-culture pack parse failed: ${e}`); quizCulturePack = [] }

// test seam
export function setKrippPackForTest(pack: PackQ[]) { krippPack = pack }
function isKrippChannel(channel: string): boolean {
  return KRIPP_CHANNELS.has(channel.toLowerCase().replace(/^#/, ''))
}

// canonical answer normalizer — THE single source of truth for comparing a guess
// to an accepted answer. applied symmetrically to both sides so punctuation in item
// names ("Philosopher's Stone", "Mortar & Pestle", "Dr. Vortex", "Z-Sword") can never
// make a correct answer unwinnable. & -> "and", drop punctuation, hyphen -> space,
// strip a leading "the ", collapse whitespace.
export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\w\s-]/g, '')
    .replace(/-/g, ' ')
    .replace(/^the\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

let reverseAliasCache: Map<string, string[]> | null = null

// --- precomputed trivia maps (rebuilt on store reload) ---

let tagItemMap: [string, string[]][] = []       // [tag, lowercaseTitles] filtered to TAG_MIN..TAG_MAX
let heroSizeMap: [string, string[]][] = []      // ["Hero|Size", lowercaseTitles] filtered to >=5
let heroTagMap: [string, string[]][] = []       // ["Hero|Tag", lowercaseTitles] filtered to 3..30
let mechanicMap: [string, string[]][] = []      // [keyword, lowercaseTitles] filtered to >=5
// blanked tooltip shell -> distinct fill-blank answers. shells with many answers
// ("Deal ___ Damage") are guess-the-common-number lotteries; type 16 rejects them.
let fillBlankSpread = new Map<string, Set<string>>()

function pushToMap(map: Map<string, string[]>, key: string, val: string) {
  let arr = map.get(key)
  if (!arr) { arr = []; map.set(key, arr) }
  arr.push(val)
}

export function rebuildTriviaMaps() {
  const FAKE = new Set(['Common', '???'])
  const items = store.getItems()
  const tMap = new Map<string, string[]>()
  const hsMap = new Map<string, string[]>()
  const htMap = new Map<string, string[]>()
  const mMap = new Map<string, string[]>()

  for (const item of items) {
    const lower = item.Title.toLowerCase()
    const singleHero = item.Heroes.length === 1 && !FAKE.has(item.Heroes[0]) ? item.Heroes[0] : null

    for (const tag of item.HiddenTags) pushToMap(tMap, tag, lower)

    if (singleHero) {
      pushToMap(hsMap, `${singleHero}|${item.Size}`, lower)
      for (const tag of item.DisplayTags) pushToMap(htMap, `${singleHero}|${tag}`, lower)
    }

    for (const t of item.Tooltips) {
      const resolved = resolveTooltip(t.text, item.TooltipReplacements, item.Tiers[0])
      // skip negations/references so the bucket stays factually true: "immune to Freeze",
      // "Cleanse", "If you have another item with ... Burn" do NOT make the item a Freezer/Burner.
      if (/immune to|cleanse|if you have another item with/i.test(resolved)) continue
      for (const keyword of Object.keys(MECHANIC_VERBS)) {
        // "Crit Chance" GRANTS crit to other items — the item itself doesn't crit. strip
        // the grant phrase first so "name an item that Crits" only buckets true critters.
        const text = keyword === 'Crit' ? resolved.replace(/crit chance/gi, '') : resolved
        // word-boundary match on resolved text — "Heal" must not fire on "Max Health".
        if (new RegExp(`\\b${keyword}(s|es|ing)?\\b`, 'i').test(text)) {
          const arr = mMap.get(keyword)
          if (!arr || !arr.includes(lower)) pushToMap(mMap, keyword, lower)
        }
      }
    }
  }

  tagItemMap = [...tMap.entries()].filter(([, v]) => v.length >= TAG_MIN && v.length <= TAG_MAX)
  heroSizeMap = [...hsMap.entries()].filter(([, v]) => v.length >= 5)
  heroTagMap = [...htMap.entries()].filter(([, v]) => v.length >= 3 && v.length <= 30)
  mechanicMap = [...mMap.entries()].filter(([, v]) => v.length >= 5)

  // fill-blank spread: group distinct answers per blanked shell so the generator can
  // reject lottery shells (many items share "Deal ___ Damage" with a guessable number).
  const fbMap = new Map<string, Set<string>>()
  for (const item of items) {
    if (item.Tooltips.length === 0) continue
    const resolved = resolveTooltip(item.Tooltips[0].text, item.TooltipReplacements, item.Tiers[0])
    if (resolved.includes('{') || resolved.length > 90) continue
    const nums = resolved.match(/\d+/g)
    if (!nums || nums.length !== 1) continue
    const shell = resolved.replace(nums[0], '___')
    if (!fbMap.has(shell)) fbMap.set(shell, new Set())
    fbMap.get(shell)!.add(nums[0])
  }
  fillBlankSpread = fbMap
}

export function invalidateAliasCache() {
  reverseAliasCache = null
}

// reverse alias map: "BLU-B33TL3" → ["beetle"], "BLK-SP1D3R" → ["spider"]
function buildReverseAliases(): Map<string, string[]> {
  if (reverseAliasCache) return reverseAliasCache
  const map = new Map<string, string[]>()
  // static aliases
  for (const [nick, title] of Object.entries(ALIASES)) {
    const lower = title.toLowerCase()
    if (!map.has(lower)) map.set(lower, [])
    map.get(lower)!.push(nick.toLowerCase())
  }
  // dynamic aliases
  for (const [nick, title] of store.getDynamicAliases?.() ?? []) {
    const lower = title.toLowerCase()
    if (!map.has(lower)) map.set(lower, [])
    map.get(lower)!.push(nick.toLowerCase())
  }
  reverseAliasCache = map
  return map
}

// reverse hero-alias map: "Mak" -> ["mark","mac"], "Pygmalien" -> ["pig","pyg"].
// built once from store's HERO_ALIASES so a player typing the documented alias for a
// hero-answer question (type 1, 9) isn't marked wrong.
let heroAliasCache: Map<string, string[]> | null = null
function heroAliasesFor(hero: string): string[] {
  if (!heroAliasCache) {
    heroAliasCache = new Map()
    for (const [alias, canonical] of Object.entries(HERO_ALIASES)) {
      const arr = heroAliasCache.get(canonical) ?? []
      arr.push(alias)
      heroAliasCache.set(canonical, arr)
    }
  }
  return heroAliasCache.get(hero) ?? []
}

function addNicknames(accepted: string[]): string[] {
  const reverseAliases = buildReverseAliases()
  const extra: string[] = []
  for (const a of accepted) {
    const nicks = reverseAliases.get(a)
    if (nicks) extra.push(...nicks)
  }
  return extra.length > 0 ? [...accepted, ...extra] : accepted
}

const ROUND_DURATION = 30_000
const HINT1_DELAY = 10_000 // weak hint: shape/count only
const HINT2_DELAY = 20_000 // strong hint: first-letter skeleton
const RECENT_BUFFER_SIZE = 10
const RECENT_QUESTIONS_SIZE = 10
// recent ANSWERS run a deeper window than questions: it's only consulted by the custom AI
// path (so it can't starve a small built-in generator pool), and it catches the "same fact
// reworded" dup that exact-question matching misses (topic asked twice -> same answer).
const RECENT_ANSWERS_SIZE = 25
const MIN_ANSWER_LENGTH = 1
const MAX_CLOSE_MISS_PER_ROUND = 2

// question types that get NO hint: tiny closed enums (hero/size/tier/enchant) where a
// hint uniquely identifies, plus numeric types (day/HP/fill-blank) where a range hint
// either leaks the suffix or is identical at both stages — for those, no hint > a bad one.
// types whose answer pool is tiny enough that a shape/first-letter hint would leak it
const NO_HINT_TYPES = new Set([1, 7, 9, 10, 11, 12, 13, 14, 16, 19])

type SayFn = (channel: string, text: string) => void

interface TriviaState {
  gameId: number
  question: string
  correctAnswer: string
  acceptedAnswers: string[]
  questionType: number
  startedAt: number
  participants: Set<string>
  timeout: Timer
  hintTimers: Timer[]
  closeMissCount: number
  say: SayFn
}

// clear all pending hint timers for a round — single chokepoint so no timer can leak
// on win/skip/timeout/cleanup.
function clearHints(game: TriviaState) {
  for (const t of game.hintTimers) clearTimeout(t)
  game.hintTimers = []
}

const activeGames = new Map<string, TriviaState>()
const lastGameEnd = new Map<string, number>()

/** ms left on this channel's round cooldown (panel setting, default off). 0 = free to start. */
export function roundCdLeft(channel: string): number {
  const cd = getTriviaCd(channel).round * 1000
  if (cd <= 0) return 0
  return Math.max(0, cd - (Date.now() - (lastGameEnd.get(channel) ?? 0)))
}

// topic rounds with the panel gap on "auto" still wait this long after the last round
// ended. the per-user cd alone is dodged by rotating chatters (oct 2026: six people ran 17
// topic rounds in 31 min, gaps from 12s). a round lasts 30s, so 60s means a topic round
// at most every ~90s; the topic is queued and served, not refused. plain `!trivia` rounds
// are unaffected, and a gap the panel sets explicitly always wins.
export const TOPIC_GAP_FLOOR_MS = 60_000

/** the gap a topic round waits after the previous round ends: the panel's, else the floor. */
export function topicGapMs(channel: string): number {
  const cd = getTriviaCd(channel).round * 1000
  return cd > 0 ? cd : TOPIC_GAP_FLOOR_MS
}

/** ms left before a topic round may start in this channel. 0 = free to go. */
export function topicGapLeft(channel: string): number {
  return Math.max(0, topicGapMs(channel) - (Date.now() - (lastGameEnd.get(channel) ?? 0)))
}
const recentTypes = new Map<string, number[]>()
const recentQuestions = new Map<string, string[]>()
const recentAnswers = new Map<string, string[]>()
let globalSay: SayFn = () => {}

export function setSay(fn: SayFn) {
  globalSay = fn
}

// question generators
type QuestionGen = (category?: TriviaCategory) => { question: string; answer: string; accepted: string[]; type: number } | null

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

const FAKE_HEROES = new Set(['Common', '???'])
const TAG_MIN = 5
const TAG_MAX = 50

// type 1: what hero uses item?
function genHeroQuestion(): ReturnType<QuestionGen> {
  const items = store.getItems().filter((c) =>
    c.Heroes.length === 1 && !FAKE_HEROES.has(c.Heroes[0]),
  )
  if (items.length === 0) return null
  const item = pickRandom(items)
  const hero = item.Heroes[0]
  return {
    question: `What hero uses ${item.Title}?`,
    answer: hero,
    accepted: [hero.toLowerCase(), ...heroAliasesFor(hero)],
    type: 1,
  }
}

// type 2: name an item with tag X (filtered to fair difficulty)
function genTagQuestion(): ReturnType<QuestionGen> {
  if (tagItemMap.length === 0) return null
  const [tag, validItems] = pickRandom(tagItemMap)
  return {
    question: `Name an item with the "${tag}" tag`,
    answer: `any ${tag} item`,
    accepted: addNicknames(validItems),
    type: 2,
  }
}

// type 3: which item has these abilities? (tooltip → item)
function genTooltipQuestion(): ReturnType<QuestionGen> {
  const items = store.getItems().filter((c) =>
    c.Tooltips.length > 0 && c.Heroes.length > 0 && !FAKE_HEROES.has(c.Heroes[0]),
  )
  if (items.length === 0) return null
  const item = pickRandom(items)
  const abilities = item.Tooltips
    .map((t) => resolveTooltip(t.text, item.TooltipReplacements, item.Tiers[0]))
    .join(' | ')
  // skip if too long for chat or still has unresolved placeholders
  if (abilities.length > 200 || abilities.includes('{')) return null
  // skip if the tooltip leaks the item's own name (e.g. Virus "for each Virus...",
  // Spiky Shield "equal to your Shield") — that's a free, skill-less win. ~18 items,
  // 896 valid candidates remain, so dropping them costs nothing.
  const leaks = item.Title.toLowerCase().split(/\s+/).some((w) =>
    w.length > 3 && new RegExp(`\\b${w.replace(/[^\w]/g, '')}\\b`, 'i').test(abilities),
  )
  if (leaks) return null
  return {
    question: `Which item does this: ${abilities}`,
    answer: item.Title,
    accepted: addNicknames([item.Title.toLowerCase()]),
    type: 3,
  }
}

// type 4: name an item on monster's board
function genMonsterBoardQuestion(): ReturnType<QuestionGen> {
  const monsters = store.getMonsters().filter((m) => m.MonsterMetadata.board.length >= 2)
  if (monsters.length === 0) return null
  const monster = pickRandom(monsters)
  const boardItems = [...new Set(monster.MonsterMetadata.board.map((b) => b.title.toLowerCase()))]
  return {
    question: `Name an item on ${monster.Title}'s board`,
    answer: `any of: ${boardItems.slice(0, 5).join(', ')}`,
    accepted: addNicknames(boardItems),
    type: 4,
  }
}

// type 5: name a [Size] [Hero] item
function genHeroSizeQuestion(): ReturnType<QuestionGen> {
  if (heroSizeMap.length === 0) return null
  const [key, items] = pickRandom(heroSizeMap)
  const [hero, size] = key.split('|')
  return {
    question: `Name a ${size} ${hero} item`,
    answer: `any ${size} ${hero} item`,
    accepted: addNicknames(items),
    type: 5,
  }
}

// type 6: name a [Hero] [DisplayTag]
function genHeroTagQuestion(): ReturnType<QuestionGen> {
  if (heroTagMap.length === 0) return null
  const [key, items] = pickRandom(heroTagMap)
  const [hero, tag] = key.split('|')
  return {
    question: `Name a ${hero} ${tag}`,
    answer: `any ${hero} ${tag}`,
    accepted: addNicknames(items),
    type: 6,
  }
}

// type 7: what day do you fight [Monster]?
function genMonsterDayQuestion(): ReturnType<QuestionGen> {
  // != null (loose) rejects both null AND undefined — 13 monsters carry an undefined
  // day and otherwise produce an unwinnable "What day...? Day undefined" round.
  const valid = store.getMonsters().filter((m) => m.MonsterMetadata.day != null)
  if (valid.length === 0) return null
  const monster = pickRandom(valid)
  const day = String(monster.MonsterMetadata.day)
  return {
    question: `What day do you fight ${monster.Title}?`,
    answer: `Day ${day}`,
    accepted: [day, `day ${day}`],
    type: 7,
  }
}

// type 8: name an item that [mechanic]s
const MECHANIC_VERBS: Record<string, string> = {
  Freeze: 'Freezes',
  Burn: 'Burns',
  Poison: 'Poisons',
  Shield: 'Shields',
  Heal: 'Heals',
  Slow: 'Slows',
  Haste: 'gives Haste',
  Crit: 'Crits',
  Ammo: 'uses Ammo',
  Destroy: 'Destroys',
  Regen: 'Regens',
}

function genMechanicQuestion(): ReturnType<QuestionGen> {
  if (mechanicMap.length === 0) return null
  const [keyword, items] = pickRandom(mechanicMap)
  const verb = MECHANIC_VERBS[keyword]
  return {
    question: `Name an item that ${verb}`,
    answer: `any item that ${verb}`,
    accepted: addNicknames(items),
    type: 8,
  }
}

// type 9: which hero has the skill: [desc]?
function genHeroSkillQuestion(): ReturnType<QuestionGen> {
  const heroSkills = store.getSkills().filter((s) =>
    s.Heroes.length === 1 && !FAKE_HEROES.has(s.Heroes[0]) && s.Tooltips.length > 0,
  )
  if (heroSkills.length === 0) return null
  const skill = pickRandom(heroSkills)
  const desc = skill.Tooltips
    .map((t) => resolveTooltip(t.text, skill.TooltipReplacements, skill.Tiers[0]))
    .join(' | ')
  if (desc.trim().length < 8 || desc.length > 200 || desc.includes('{')) return null // empty/garbled tooltip -> no question
  const hero = skill.Heroes[0]
  return {
    question: `Which hero has the skill: ${desc}`,
    answer: hero,
    accepted: [hero.toLowerCase(), ...heroAliasesFor(hero)],
    type: 9,
  }
}

// type 10: which monster has [Skill]?
function genMonsterSkillQuestion(): ReturnType<QuestionGen> {
  const valid = store.getMonsters().filter((m) => m.MonsterMetadata.skills.length > 0)
  if (valid.length === 0) return null
  const skillMap = new Map<string, string[]>()
  for (const m of valid) {
    for (const s of m.MonsterMetadata.skills) {
      if (!s.title?.trim()) continue // a future data refresh could carry an empty skill title — never ask "has the skill """
      if (!skillMap.has(s.title)) skillMap.set(s.title, [])
      const lower = m.Title.toLowerCase()
      if (!skillMap.get(s.title)!.includes(lower)) skillMap.get(s.title)!.push(lower)
    }
  }
  const skills = [...skillMap.entries()].filter(([, ms]) => ms.length <= 5)
  if (skills.length === 0) return null
  const [skillName, ms] = pickRandom(skills)
  return {
    question: `Which monster has the skill "${skillName}"?`,
    answer: ms.length === 1 ? ms[0] : `any of: ${ms.join(', ')}`,
    accepted: addNicknames(ms),
    type: 10,
  }
}

// type 11: how much health does [Monster] have?
function genMonsterHealthQuestion(): ReturnType<QuestionGen> {
  const valid = store.getMonsters().filter((m) => m.MonsterMetadata.health > 0)
  if (valid.length === 0) return null
  const monster = pickRandom(valid)
  const hp = String(monster.MonsterMetadata.health)
  return {
    question: `How much health does ${monster.Title} have?`,
    answer: `${hp} HP`,
    accepted: [hp],
    type: 11,
  }
}

// type 12: what size is [Item]?
function genItemSizeQuestion(): ReturnType<QuestionGen> {
  const items = store.getItems().filter((c) =>
    c.Heroes.length > 0 && !FAKE_HEROES.has(c.Heroes[0]),
  )
  if (items.length === 0) return null
  const item = pickRandom(items)
  return {
    question: `What size is ${item.Title}?`,
    answer: item.Size,
    accepted: [item.Size.toLowerCase()],
    type: 12,
  }
}

// type 13: what tier does [Item] start at?
function genBaseTierQuestion(): ReturnType<QuestionGen> {
  const items = store.getItems().filter((c) =>
    c.Heroes.length > 0 && !FAKE_HEROES.has(c.Heroes[0]) && c.BaseTier,
  )
  if (items.length === 0) return null
  const item = pickRandom(items)
  return {
    question: `What tier does ${item.Title} start at?`,
    answer: item.BaseTier,
    accepted: [item.BaseTier.toLowerCase()],
    type: 13,
  }
}

// type 14: which enchantment grants a keyword effect? closed 8-pair game rule (not
// per-round data), tiny enum → no hint. Shiny (wildcard) deliberately excluded.
const ENCHANT_BY_KEYWORD: [string, string][] = [
  ['Freeze', 'Icy'], ['Burn', 'Fiery'], ['Poison', 'Toxic'], ['Shield', 'Shielded'],
  ['Heal', 'Restorative'], ['Slow', 'Heavy'], ['Haste', 'Turbo'], ['Crit', 'Deadly'],
]
function genEnchantKeywordQuestion(): ReturnType<QuestionGen> {
  const [keyword, enchant] = pickRandom(ENCHANT_BY_KEYWORD)
  return {
    question: `Which enchantment makes an item ${keyword}?`,
    answer: enchant,
    accepted: [enchant.toLowerCase()],
    type: 14,
  }
}

// type 15: which monster has more health, A or B? reroll on equal HP so there's
// always exactly one correct answer.
function genHpCompareQuestion(): ReturnType<QuestionGen> {
  const valid = store.getMonsters().filter((m) => m.MonsterMetadata.health > 0)
  if (valid.length < 2) return null
  const a = pickRandom(valid)
  let b = pickRandom(valid)
  let tries = 0
  while ((b.Title === a.Title || b.MonsterMetadata.health === a.MonsterMetadata.health) && tries < 25) {
    b = pickRandom(valid); tries++
  }
  if (b.Title === a.Title || b.MonsterMetadata.health === a.MonsterMetadata.health) return null
  const winner = a.MonsterMetadata.health > b.MonsterMetadata.health ? a : b
  return {
    question: `Which has more health, ${a.Title} or ${b.Title}?`,
    answer: winner.Title,
    accepted: addNicknames([winner.Title.toLowerCase()]),
    type: 15,
  }
}

// type 16: fill the blank in an item's tooltip. require EXACTLY one number in the
// resolved text so the blank is unambiguous.
function genFillBlankQuestion(): ReturnType<QuestionGen> {
  const items = store.getItems().filter((c) =>
    c.Tooltips.length > 0 && c.Heroes.length > 0 && !FAKE_HEROES.has(c.Heroes[0]),
  )
  if (items.length === 0) return null
  const item = pickRandom(items)
  const resolved = resolveTooltip(item.Tooltips[0].text, item.TooltipReplacements, item.Tiers[0])
  if (resolved.includes('{') || resolved.length > 90) return null
  const nums = resolved.match(/\d+/g)
  if (!nums || nums.length !== 1) return null
  const answer = nums[0]
  if (answer.length === 1) return null // single-digit (0-9) is a coin-flip guess, not knowledge
  const blanked = resolved.replace(answer, '___')
  // reject lottery shells: if many items share this blanked template, the number is a
  // common-value guess (e.g. "Deal ___ Damage"), not a deducible fact.
  if ((fillBlankSpread.get(blanked)?.size ?? 1) > 5) return null
  return {
    question: `Fill the blank — ${item.Title}: "${blanked}"`,
    answer,
    accepted: [answer],
    type: 16,
  }
}

// type 17: name a monster you fight on a given day (reverse of type 7). multi-answer.
function genMonsterByDayQuestion(): ReturnType<QuestionGen> {
  const byDay = new Map<number, Set<string>>()
  for (const m of store.getMonsters()) {
    const d = m.MonsterMetadata.day
    if (d == null) continue
    if (!byDay.has(d)) byDay.set(d, new Set())
    byDay.get(d)!.add(m.Title.toLowerCase())
  }
  const days = [...byDay.entries()].filter(([, s]) => s.size >= 3)
  if (days.length === 0) return null
  const [day, titles] = pickRandom(days)
  return {
    question: `Name a monster you fight on day ${day}`,
    answer: `any day ${day} monster`,
    accepted: addNicknames([...titles]),
    type: 17,
  }
}

// type 18: name an item that can reach Legendary tier. multi-answer recall.
function genLegendaryItemQuestion(): ReturnType<QuestionGen> {
  // legendary items are hero-less specials (Sword of Swords, Dragon Heart...) — don't
  // filter by hero, just by the tier ceiling.
  const legendaries = store.getItems()
    .filter((c) => c.Tiers.includes('Legendary'))
    .map((c) => c.Title.toLowerCase())
  if (legendaries.length < 5) return null
  return {
    question: `Name an item that can reach Legendary tier`,
    answer: `any Legendary-tier item`,
    accepted: addNicknames(legendaries),
    type: 18,
  }
}

// type 19: which monster carries a given item on its board? fire only when 1-4 carriers
// so the answer set is tight and fair.
function genItemCarrierQuestion(): ReturnType<QuestionGen> {
  const carriers = new Map<string, Set<string>>()
  for (const m of store.getMonsters()) {
    for (const b of m.MonsterMetadata.board ?? []) {
      if (!b.title?.trim()) continue // guard an empty board-item title -> "Which monster has  on its board?"
      if (!carriers.has(b.title)) carriers.set(b.title, new Set())
      carriers.get(b.title)!.add(m.Title.toLowerCase())
    }
  }
  const pool = [...carriers.entries()].filter(([, ms]) => ms.size >= 1 && ms.size <= 4)
  if (pool.length === 0) return null
  const [item, ms] = pickRandom(pool)
  return {
    question: `Which monster has ${item} on its board?`,
    answer: ms.size === 1 ? [...ms][0] : `any of: ${[...ms].join(', ')}`,
    accepted: addNicknames([...ms]),
    type: 19,
  }
}

// type 20: channel-scoped streamer trivia (kripp pack). only reachable in KRIPP_CHANNELS
// via pickQuestionType — never fires elsewhere. answer matching reuses norm() + accept[].
// an explicit kripp ask ("!trivia kripp(arrian)") serves only questions ABOUT kripp —
// the scene-lore entries (reynad, tempo, the bazaar) stay in the ambient mix, where a
// question with no kripp in it doesn't read as an ignored topic. falls back to the full
// pack if the subject pool is ever empty, so an explicit ask can never dead-end.
function genKrippQuestion(category?: TriviaCategory): ReturnType<QuestionGen> {
  if (krippPack.length === 0) return null
  let pool = krippPack
  if (category === 'kripp') {
    const subjectOnly = krippPack.filter((p) => (p.subject ?? 'kripp') === 'kripp')
    if (subjectOnly.length > 0) pool = subjectOnly
  }
  const q = pickRandom(pool)
  return {
    question: q.question,
    answer: q.answer,
    accepted: [q.answer.toLowerCase(), ...q.accept],
    type: 20,
  }
}

const generators: QuestionGen[] = [
  genHeroQuestion,          // 0
  genTagQuestion,           // 1
  genTooltipQuestion,       // 2
  genMonsterBoardQuestion,  // 3
  genHeroSizeQuestion,      // 4
  genHeroTagQuestion,       // 5
  genMonsterDayQuestion,    // 6
  genMechanicQuestion,      // 7
  genHeroSkillQuestion,     // 8
  genMonsterSkillQuestion,  // 9
  genMonsterHealthQuestion, // 10
  genItemSizeQuestion,      // 11
  genBaseTierQuestion,      // 12
  genEnchantKeywordQuestion,// 13 (type 14)
  genHpCompareQuestion,     // 14 (type 15)
  genFillBlankQuestion,     // 15 (type 16)
  genMonsterByDayQuestion,  // 16 (type 17)
  genLegendaryItemQuestion, // 17 (type 18)
  genItemCarrierQuestion,   // 18 (type 19)
  genKrippQuestion,         // 19 (type 20) — channel-scoped, gated in pickQuestionType
]

const KRIPP_GEN_INDEX = generators.length - 1

// Battlegrounds generators, appended after the Bazaar set. Deterministic like the rest —
// read straight off the card cache, so they need no fact-check. Type numbers start at 22
// (21 is the AI custom-topic round) so the db can tell them apart forever.
const HS_GEN_START = generators.length
const HS_TYPE_BASE = 22
for (const [i, gen] of HS_GENERATORS.entries()) {
  generators.push(() => {
    const q = gen()
    return q ? { ...q, type: HS_TYPE_BASE + i } : null
  })
}
const HS_GEN_INDICES = HS_GENERATORS.map((_, i) => HS_GEN_START + i)

// Guildrun generators, appended after the BG set. Type numbers start at 30, leaving
// 22-29 as HS room to grow, so the db can tell every family apart forever.
const GR_GEN_START = generators.length
const GR_TYPE_BASE = 30
for (const [i, gen] of GR_GENERATORS.entries()) {
  generators.push(() => {
    const q = gen()
    return q ? { ...q, type: GR_TYPE_BASE + i } : null
  })
}
const GR_GEN_INDICES = GR_GENERATORS.map((_, i) => GR_GEN_START + i)

// Path of Exile 2 generators, after Guildrun's 30-35 — types 36+ keep every family distinct
// in the db.
const POE2_GEN_START = generators.length
const POE2_TYPE_BASE = 36
for (const [i, gen] of POE2_GENERATORS.entries()) {
  generators.push(() => {
    const q = gen()
    return q ? { ...q, type: POE2_TYPE_BASE + i } : null
  })
}
const POE2_GEN_INDICES = POE2_GENERATORS.map((_, i) => POE2_GEN_START + i)

// how much of an UNCATEGORIZED round is Battlegrounds while the channel is streaming it.
// high on purpose: chat is looking at the game, and a Bazaar monster's HP is the question
// that made twenty-four people answer with battlegrounds-sized numbers. not 100% — this is
// still the Bazaar's bot, and the occasional home question is the point of it being here.
const HS_MIX = 0.8

type TriviaCategory = 'items' | 'heroes' | 'monsters' | 'kripp' | 'bg' | 'guildrun' | 'poe2'

const CATEGORY_GENERATORS: Record<TriviaCategory, number[]> = {
  items: [1, 2, 4, 5, 7, 11, 12, 13, 15, 17],  // tag, tooltip, hero+size, hero+tag, mechanic, size, tier, enchant, fill-blank, legendary
  heroes: [0, 8],                              // hero-from-item, hero-from-skill
  monsters: [3, 6, 9, 10, 14, 16, 18],         // board, day, monster-skill, health, hp-compare, monster-by-day, item-carrier
  kripp: [KRIPP_GEN_INDEX],                    // channel-scoped streamer pack
  bg: HS_GEN_INDICES,                          // hearthstone battlegrounds, from the card set
  guildrun: GR_GEN_INDICES,                    // guildrun, from the card set + keyword glossary
  poe2: POE2_GEN_INDICES,                      // path of exile 2, from the poe2wiki card cache
}

/** BG rounds are only meaningful when the card set actually loaded. */
function hsAvailable(): boolean {
  return hsTriviaReady()
}
function grAvailable(): boolean {
  return grTriviaReady()
}
function poe2Available(): boolean {
  return poe2TriviaReady()
}

// the default (un-categorized) Bazaar pool — NEVER includes the channel-scoped kripp
// generator; that is mixed in only for kripp channels via pickQuestionType.
const BAZAAR_INDICES = generators
  .map((_, i) => i)
  .filter((i) => i !== KRIPP_GEN_INDEX && !HS_GEN_INDICES.includes(i) && !GR_GEN_INDICES.includes(i) && !POE2_GEN_INDICES.includes(i))

// disabled generators (array indices) — coin-flip questions a guesser wins on luck, not
// knowledge: 11 = "what size is X?" (1-of-3), 14 = "which has more HP, A or B?" (50/50).
// kept in the array (indices are load-bearing) but never selected. filtered in pickQuestionType.
const DISABLED_GENERATORS = new Set([11, 14])

// strip alternate-answer cruft so a hint counts the REAL answer, not the extras a
// custom-trivia answer can carry. "Ti (or Si)" -> "Ti" (else the hint said
// "3 words, 8 letters" / "T_________ (10 letters)" for a 2-letter answer). Drops a
// trailing parenthetical, and a "/alt" or " or alt" tail. Falls back to the input
// if cleaning leaves nothing.
function hintBase(answer: string): string {
  const a = answer
    .replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ') // (…) / […]
    .replace(/\s*(?:\/|\sor\s).+$/i, '')      // "/ si", " or si"
    .trim()
  return a.length >= 1 ? a : answer.trim()
}

// for "name an X" pool answers (a bare description), append a couple real titles from the
// accepted set so a timeout reveal actually teaches. "any of: a,b" already enumerates, skip it.
function revealAnswer(game: TriviaState): string {
  const ca = game.correctAnswer
  const aa = game.acceptedAnswers
  if (ca.startsWith('any ') && !ca.startsWith('any of:') && aa.length > 0)
    return `${ca} (e.g. ${aa.slice(0, 2).join(', ')})`
  return ca
}

// weak first-stage hint: shape/count only (no letters revealed), so the round
// escalates count(10s) -> skeleton(20s) instead of dumping everything at once.
function generateWeakHint(rawAnswer: string): string {
  const answer = hintBase(rawAnswer)
  if (/^\d+$/.test(answer)) {
    const n = parseInt(answer)
    if (n < 10) return `Hint: single digit` // log10(0) is -Infinity → guard tiny values
    // #21: huge numbers overflow Number precision → scientific-notation range is useless
    if (!Number.isSafeInteger(n)) return `Hint: ${answer.length} digits`
    const magnitude = Math.pow(10, Math.floor(Math.log10(n)))
    const low = Math.floor(n / magnitude) * magnitude
    return `Hint: between ${low} and ${low + magnitude}`
  }
  // #8: spread to codepoints so emoji/astral chars count as 1 letter each
  const chars = [...answer]
  const words = answer.split(/\s+/)
  if (words.length > 1) return `Hint: ${words.length} words, ${[...answer.replace(/\s+/g, '')].length} letters`
  return `Hint: ${chars.length} letters`
}

function generateHint(rawAnswer: string): string {
  const answer = hintBase(rawAnswer)
  // for numeric answers, give a range
  if (/^\d+$/.test(answer)) {
    const n = parseInt(answer)
    if (n < 10) return `Hint: single digit` // guard log10(0) = -Infinity (NaN range)
    // #21: huge numbers overflow Number precision → fall back to a digit-count hint
    if (!Number.isSafeInteger(n)) return `Hint: ${answer.length} digits`
    const magnitude = Math.pow(10, Math.floor(Math.log10(n)))
    const low = Math.floor(n / magnitude) * magnitude
    const high = low + magnitude
    return `Hint: between ${low} and ${high}`
  }
  // #8: spread to codepoints so emoji/astral chars are counted and indexed as whole chars.
  // letter count never includes spaces ("Old One" is 6 letters, not 7).
  const letterCount = [...answer.replace(/\s+/g, '')].length
  // for short answers (size, tier, hero), give first letter + length. multi-word answers
  // keep their spaces as spaces (not underscores) and reveal each word's first letter, so
  // "Old One" -> "O__ O__ (6 letters)", never "O______ (7 letters)".
  if ([...answer].length <= 10) {
    const words = answer.split(/\s+/).filter(Boolean)
    if (words.length > 1) {
      const skel = words.map((w) => {
        const c = [...w]
        return c[0].toUpperCase() + '_'.repeat(c.length - 1)
      }).join(' ')
      return `Hint: ${skel} (${letterCount} letters)`
    }
    const chars = [...answer]
    const blanks = '_'.repeat(chars.length - 1)
    return `Hint: ${chars[0].toUpperCase()}${blanks} (${letterCount} letters)`
  }
  // for long answers, reveal first letter of each word
  const words = answer.split(/\s+/).filter(Boolean)
  const initials = words.map((w) => {
    const c = [...w]
    return c[0].toUpperCase() + '_'.repeat(c.length - 1)
  })
  return `Hint: ${initials.join(' ')}`
}

// adaptive weighting: types with mid-range solve rates get higher weight.
// types nobody ever solves (too hard / broken) or always solves in 2s (boring)
// get down-weighted. Laplace smoothing handles cold-start.
// the generator-index → question_type mapping is +1 (see generators[]), so we
// translate when looking up DB stats.
function typeWeights(channel: string, allowed: number[]): number[] {
  const stats = db.getTriviaTypeStats(channel)
  const byType = new Map<number, { games: number; wins: number }>()
  for (const s of stats) byType.set(s.question_type, { games: s.games, wins: s.wins })
  return allowed.map((idx) => {
    const qType = idx + 1
    const s = byType.get(qType)
    // Laplace: pretend everyone goes 1/2 with no data, so cold start is uniform
    const games = (s?.games ?? 0) + 2
    const wins = (s?.wins ?? 0) + 1
    const rate = wins / games
    // peak weight at 50% solve rate, decay toward 0% and 100%
    // 4 * rate * (1 - rate) maps [0..1] → [0..1] with peak 1.0 at 0.5
    return Math.max(0.15, 4 * rate * (1 - rate))
  })
}

function weightedPick<T>(items: T[], weights: number[]): T {
  const total = weights.reduce((a, b) => a + b, 0)
  let r = Math.random() * total
  for (let i = 0; i < items.length; i++) {
    r -= weights[i]
    if (r <= 0) return items[i]
  }
  return items[items.length - 1]
}

// test-only: pin the generator index so type-specific tests are deterministic
// instead of looping on random selection (which flakes when a type never comes up).
let forcedGenIdxForTest: number | null = null
export function __forceGenIdxForTest(idx: number | null): void { forcedGenIdxForTest = idx }

function pickQuestionType(channel: string, category?: TriviaCategory): number {
  if (forcedGenIdxForTest !== null) return forcedGenIdxForTest
  const recent = recentTypes.get(channel) ?? []
  // follow what is on screen. asking a Bazaar question to a room watching Battlegrounds
  // is how "How much health does Surly Mechanic have?" got twenty-four answers between
  // 3 and 11 against a real answer of 1925.
  const hsLive = HS_CATEGORY_RE.test(liveGameFor(channel) ?? '') && hsAvailable()
  const grLive = GR_CATEGORY_RE.test(liveGameFor(channel) ?? '') && grAvailable()
  const poe2Live = isPoe2Category(liveGameFor(channel)) && poe2Available()
  if (category === 'bg') {
    if (hsAvailable()) return weightedPick(HS_GEN_INDICES, typeWeights(channel, HS_GEN_INDICES))
    category = undefined // no card data → fall back rather than dead-end
  } else if (category === 'guildrun') {
    if (grAvailable()) return weightedPick(GR_GEN_INDICES, typeWeights(channel, GR_GEN_INDICES))
    category = undefined
  } else if (category === 'poe2') {
    if (poe2Available()) return weightedPick(POE2_GEN_INDICES, typeWeights(channel, POE2_GEN_INDICES))
    category = undefined
  } else if (!category && hsLive && Math.random() < HS_MIX) {
    const fresh = HS_GEN_INDICES.filter((i) => recent.filter((t) => t === i).length < 2)
    const pool = fresh.length > 0 ? fresh : HS_GEN_INDICES
    return weightedPick(pool, typeWeights(channel, pool))
  } else if (!category && grLive && Math.random() < HS_MIX) {
    // same mix and same reasoning as BG: quiz the game on screen most of the time,
    // keep the occasional home-game question because this is still the Bazaar's bot
    const fresh = GR_GEN_INDICES.filter((i) => recent.filter((t) => t === i).length < 2)
    const pool = fresh.length > 0 ? fresh : GR_GEN_INDICES
    return weightedPick(pool, typeWeights(channel, pool))
  } else if (!category && poe2Live && Math.random() < HS_MIX) {
    // same mix and reasoning again: kripp is on Path of Exile 2, chat is not thinking about the bazaar
    const fresh = POE2_GEN_INDICES.filter((i) => recent.filter((t) => t === i).length < 2)
    const pool = fresh.length > 0 ? fresh : POE2_GEN_INDICES
    return weightedPick(pool, typeWeights(channel, pool))
  }
  // kripp pack is channel-scoped and only when the vetted pack is non-empty.
  if (isKrippChannel(channel) && krippPack.length > 0) {
    if (category === 'kripp') return KRIPP_GEN_INDEX
    if (!category && Math.random() < KRIPP_MIX) return KRIPP_GEN_INDEX // mix in ~KRIPP_MIX of rounds
  } else if (category === 'kripp') {
    category = undefined // not a kripp channel (or empty pack) → fall back to the Bazaar pool
  }
  const allowedIndices = (category ? CATEGORY_GENERATORS[category] : BAZAAR_INDICES)
    .filter((i) => !DISABLED_GENERATORS.has(i))
  const available = allowedIndices.filter((i) => recent.filter((t) => t === i).length < 2)
  const pool = available.length > 0 ? available : allowedIndices
  return weightedPick(pool, typeWeights(channel, pool))
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 3) return 999
  const m = a.length, n = b.length
  const dp = Array.from({ length: m + 1 }, (_, i) => {
    const row = new Array(n + 1)
    row[0] = i
    return row
  })
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1])
    }
  }
  return dp[m][n]
}

// 0 = not a close miss; else the smallest edit distance to an accepted answer (1 or 2).
function closeMissDistance(cleaned: string, accepted: string[]): number {
  const threshold = cleaned.length <= 5 ? 1 : 2
  let best = 0
  for (const a of accepted) {
    const d = editDistance(cleaned, a)
    if (d > 0 && d <= threshold && (best === 0 || d < best)) best = d
  }
  return best
}

// difficulty currency: the number encodes GUESSABILITY (not raw enum size) — a small
// enum like size is a coin-flip you can win blind, so it must pay LESS, not more. a
// bigger number => more guessable => fewer points. base = 5 - clamp(floor(log2(n)),0,4).
// recall types (no entry) fall through to acceptedLen: naming the ONE item that matches
// a tooltip (accepted~1) pays 5; naming any-of-40 from a pool (accepted~40) pays 1.
const ENUM_ANSWER_SPACE: Record<number, number> = {
  1: 7, 9: 7, // hero — must recall the right hero from 7 (base 3)
  14: 8,      // enchant — must know the exact enchant (base 2)
  11: 8,      // monster HP — ±10% band softens exact recall (base 2)
  13: 12,     // base tier — binary-ish, fairly guessable (base 2)
  7: 16,      // monster day — guessable range (base 1)
  12: 24,     // size — 1-in-3 coin flip, cheap (base 1)
  15: 24,     // hp compare — binary guess, cheap (base 1)
  16: 24,     // fill-the-blank — guess the modal number, cheap (base 1)
  20: 6,      // kripp lore — real recall, moderate pay (base 3)
  21: 3,      // custom AI topic — hard open-ended recall (base 4)
}
function difficultyBase(type: number, acceptedLen: number): number {
  const ansCount = ENUM_ANSWER_SPACE[type] ?? Math.max(1, acceptedLen)
  return 5 - Math.min(4, Math.max(0, Math.floor(Math.log2(ansCount))))
}

/**
 * Is this guess the accepted answer MISSPELLED, rather than a different answer?
 *
 * One edit for any answer 5+ chars. Two edits only for a single long word — and that
 * narrowness is the whole design. "richtoffen" for Richthofen is two edits, and the
 * chatter who typed it lost a round nobody else won. But at two edits "kiss" reaches
 * Kyuss, "oak tree" reaches "cork tree" and "Bowling" reaches "boxing" — every one of
 * those a real thing someone meant, not a slip. A single 8+ letter token with no space is
 * where a two-edit neighbour is overwhelmingly a typo and not a rival answer.
 *
 * Numbers never qualify at any distance: a digit off is a different number.
 */
export function isTypoOf(cleaned: string, accepted: string[]): boolean {
  if (accepted.some((a) => a.length >= 5 && !/^\d+$/.test(a) && editDistance(cleaned, a) === 1)) return true
  if (cleaned.includes(' ')) return false
  return accepted.some(
    (a) => a.length >= 8 && !a.includes(' ') && !/^\d+$/.test(a) && editDistance(cleaned, a) === 2,
  )
}

// answer matching: exact, then startsWith, then includes for long names.
// fuzzy (startsWith/includes) is ONLY safe for single-title questions — on a
// multi-answer pool (e.g. "name any Weapon", 60+ titles) a 5-char prefix like
// "dragon" would falsely win on "Dragonscale" without naming a real answer, so
// the caller passes allowFuzzy=false for "any ..." questions (exact+alias only).
function matchAnswer(cleaned: string, accepted: string[], allowFuzzy = true): boolean {
  // exact match first
  if (accepted.some((a) => cleaned === a)) return true
  if (!allowFuzzy) return false
  // for answers 5+ chars, allow startsWith (helps with stylized names)
  if (cleaned.length >= 5 && accepted.some((a) => a.startsWith(cleaned))) return true
  // for answers 8+ chars, allow includes (catches partial matches on long names)
  if (cleaned.length >= 8 && accepted.some((a) => a.includes(cleaned))) return true
  return false
}

// filter out obvious non-answers (random chat, emotes, short noise)
// called on raw trimmed text (before lowercase/punctuation stripping)
// common chat noise that should never count as trivia attempts
const CHAT_NOISE = new Set([
  'gg', 'ez', 'lol', 'lmao', 'pog', 'kek', 'rip', 'oof', 'bruh', 'cope',
  'true', 'based', 'real', 'ratio', 'nice', 'nah', 'yep', 'yea', 'yeah',
  'nope', 'same', 'omg', 'wow', 'hype', 'lets go', 'sadge', 'copium',
  'kekw', 'pepega', 'monkas', 'poggers', 'lul', 'omegalul', 'xd', 'f',
  'w', 'l', 'hi', 'hey', 'yo', 'sup', 'bye',
])

// leading guess-framing patterns that add no information but often wrap the real answer
const GUESS_FRAMING_RE = /^(?:is it|maybe|gotta be|i think it'?s|it'?s|the answer is)\s+/i

// drop leading emote tokens then strip guess-framing + trailing ? so
// "PauseChamp dooltar" and "is it sword of mercy?" resolve to the bare answer.
function stripGuessNoise(text: string): string {
  const tokens = text.split(/\s+/)
  const withoutEmotes = tokens.filter((t) => !isEmote(t)).join(' ').trim()
  return withoutEmotes.replace(GUESS_FRAMING_RE, '').replace(/\?+$/, '').trim()
}

function looksLikeAnswer(text: string, game: TriviaState): boolean {
  if (text.length < MIN_ANSWER_LENGTH) return false
  // skip messages that start with ! (bot commands)
  if (text.startsWith('!')) return false
  // skip pure URL messages
  if (/^https?:\/\/\S+$/i.test(text)) return false
  // skip long messages — likely normal chat, not trivia answers
  if (text.length > 50) return false
  const lower = text.toLowerCase().trim()
  // a guess that exactly matches an accepted answer is never noise, even when it collides
  // with a chat-noise token (custom slang topics can answer "based"/"copium"). acceptedAnswers
  // are pre-normed in launchRound, so compare the normed guess.
  if (game.acceptedAnswers.includes(norm(lower))) return true
  // skip common chat noise
  if (CHAT_NOISE.has(lower)) return false
  // for numeric answers (day questions, count questions), allow short
  if (game.acceptedAnswers.some((a) => /^\d+$/.test(a)) && /\d/.test(lower)) return true
  // skip very short messages (1-2 chars) unless they could be answers
  if (lower.length <= 2 && !game.acceptedAnswers.some((a) => a.length <= 2)) return false
  return true
}

// bypassCd: mods and the panel are exempt from the round cooldown (it's their setting)
export function startTrivia(channel: string, category?: TriviaCategory, bypassCd = false): string {
  if (activeGames.has(channel)) {
    const game = activeGames.get(channel)!
    const remaining = Math.ceil((ROUND_DURATION - (Date.now() - game.startedAt)) / 1000)
    return `trivia already active (${remaining}s left): ${game.question}`
  }

  const cooldownLeft = bypassCd ? 0 : roundCdLeft(channel)
  if (cooldownLeft > 0) {
    return `trivia on cooldown, ${fmtWait(cooldownLeft)} remaining`
  }

  // try generators until one works AND its question isn't a recent repeat.
  // recent-question check is independent of type-buffer so e.g. the same tag
  // doesn't fire twice in 5 rounds even though "tag question" is a permitted type.
  const recentQ = recentQuestions.get(channel) ?? []
  let q: ReturnType<QuestionGen> = null
  let lastTypeIdx = 0
  let attempts = 0
  while (!q && attempts < 20) {
    lastTypeIdx = pickQuestionType(channel, category)
    const candidate = generators[lastTypeIdx](category)
    if (candidate && !recentQ.includes(candidate.question)) q = candidate
    attempts++
  }
  if (!q) return `couldn't generate a question, try again`

  // (recentQuestions recording is centralized in launchRound so the custom AI path
  // is deduped too — see below. the loop above still reads recentQ to pick a fresh one.)

  // track recent types per-channel (use generator index, not 1-indexed q.type)
  const recent = recentTypes.get(channel) ?? []
  recent.push(lastTypeIdx)
  if (recent.length > RECENT_BUFFER_SIZE) recent.shift()
  recentTypes.set(channel, recent)

  return launchRound(channel, q)
}

// curated, web-verified kripp pack round for a kripp-subject custom topic ("trivia about
// kripp", "kripp chat"). the AI fact-checker can't confirm niche streamer lore so it
// rejects it -> NULL; the curated pack is the verified, always-lands source for it.
// returns null when this isn't a kripp channel / the pack is empty, so the caller falls
// back to the AI path. otherwise returns startTrivia's announce (or its active/cooldown msg).
export function startKrippTrivia(channel: string, bypassCd = false): string | null {
  if (!isKrippChannel(channel) || krippPack.length === 0) return null
  return startTrivia(channel, 'kripp', bypassCd)
}

// Which curated fallback questions a channel has already been served. The old anti-repeat
// leaned on recentQuestions, a 10-deep window over a 36-question pack — so a busy day just
// cycled the same handful. On 2026-08-17, with the API capped, 261 rounds drew on those 36
// questions and served 5 of them five times each.
//
// A set per channel instead of a window: every question in the pack is served once before
// any is served twice, and the set clears when the pack is exhausted. Costs nothing and is
// 3.6x the variety at the same pack size.
const fallbackServed = new Map<string, Set<string>>()

/**
 * Guaranteed-launch fallback for the custom-topic path, so chat ALWAYS gets a round even
 * when the AI couldn't make one. Returns null ONLY if there is genuinely nothing to serve.
 *
 * Exhausting the curated pack does NOT mean repeating it. The bot has a far deeper
 * deterministic supply — the live card cache, and the Hearthstone set when that is what is
 * on screen — and a fresh grounded question from the game the channel actually watches
 * beats a general-knowledge one the chat answered twenty minutes ago.
 */
const fallbackCycles = new Map<string, number>()

export function startFallbackTrivia(channel: string, bypassCd = false): string | null {
  if (fallbackPack.length === 0) return startTrivia(channel, undefined, bypassCd)
  const recent = recentQuestions.get(channel) ?? []
  const served = fallbackServed.get(channel) ?? new Set<string>()
  const cycles = fallbackCycles.get(channel) ?? 0

  const unseen = fallbackPack.filter((q) =>
    !served.has(norm(q.question)) && !recent.some((r) => norm(r) === norm(q.question)))

  if (unseen.length === 0) {
    // the pack has been all the way round this channel. count the cycle and take a
    // grounded round while the curated questions go back in the deck.
    served.clear()
    fallbackServed.set(channel, served)
    fallbackCycles.set(channel, cycles + 1)
    if (fallbackCycles.size > 200) fallbackCycles.delete(fallbackCycles.keys().next().value!)
    return startTrivia(channel, undefined, bypassCd)
  }

  // First time through, the curated pack leads: 36 hand-verified general questions is a
  // good spread and they have never been seen here. After that the pack alone would just
  // be a loop, so split the load with the deterministic generators — the live card cache
  // and, when it is what is on screen, the hearthstone set. Those are effectively
  // inexhaustible, so a heavy day keeps producing questions chat has not answered before
  // instead of cycling the same three dozen.
  if (cycles > 0 && Math.random() < 0.5) return startTrivia(channel, undefined, bypassCd)

  const q = pickRandom(unseen)
  served.add(norm(q.question))
  fallbackServed.set(channel, served)
  if (fallbackServed.size > 200) fallbackServed.delete(fallbackServed.keys().next().value!)
  return startCustomTrivia(channel, { question: q.question, answer: q.answer, accept: q.accept })
}

// test seam
export function setFallbackPackForTest(pack: PackQ[]) {
  fallbackPack = pack
  fallbackServed.clear()
  fallbackCycles.clear()
}

// meta-topic server ("!b trivia about trivia") — picks a quiz-culture question the
// channel hasn't seen recently (question OR answer, so the same fact can't rerun as
// a rewording), zero AI calls. returns null when the pack is empty or every question
// is recent → the caller falls through to the AI path, which never dead-ends.
export function startQuizCultureTrivia(channel: string): string | null {
  if (quizCulturePack.length === 0) return null
  const recentQ = recentQuestions.get(channel) ?? []
  const recentA = recentAnswers.get(channel) ?? []
  const fresh = quizCulturePack.filter((q) =>
    !recentQ.some((r) => norm(r) === norm(q.question)) &&
    !recentA.some((r) => norm(r) === norm(q.answer)))
  if (fresh.length === 0) return null
  const q = pickRandom(fresh)
  return startCustomTrivia(channel, { question: q.question, answer: q.answer, accept: q.accept })
}

// test seam
export function setQuizCulturePackForTest(pack: PackQ[]) { quizCulturePack = pack }

// 1-indexed type id for AI-generated custom-topic rounds. never produced by a
// generator, so it never enters the adaptive type picker / recent-type buffer.
const CUSTOM_TYPE = 21

// launch a round from a ready question object — shared by built-in (startTrivia)
// and custom AI (startCustomTrivia) paths. assumes the channel has no active game
// (callers guard); purely creates the DB row, timers, hint schedule, and state.
function launchRound(channel: string, q: NonNullable<ReturnType<QuestionGen>>): string {
  // mod-pause wall: every start path (built-in categories, kripp/fallback/quiz-culture
  // packs, custom AI, queue drain) funnels through here, so a paused channel can never
  // sneak a round in through a side door.
  if (isSuppressed(channel, 'trivia')) {
    return `trivia is paused by mods — back in ~${remainingMinutes(channel, 'trivia')}m`
  }
  // normalize every accepted answer through the canonical normalizer so the guess
  // (also normed) compares symmetrically — no punctuation/hyphen/"the" false-negatives.
  // #7: for answers that norm to empty (emoji/symbol/CJK), keep the raw trim+lower form
  // so the round stays winnable. checkAnswer uses the same fallback on the guess side,
  // so "½" accepted == "½" cleaned from a viewer typing "½".
  const normalizedSet = new Set<string>()
  for (const a of q.accepted) {
    const n = norm(a)
    if (n) {
      normalizedSet.add(n)
    } else {
      const raw = a.trim().toLowerCase()
      if (raw) normalizedSet.add(raw)
    }
  }
  q.accepted = [...normalizedSet]

  const gameId = db.createTriviaGame(channel, q.type, q.question, q.answer)

  const timeout = setTimeout(() => {
    const msg = endTrivia(channel, gameId)
    if (msg) globalSay(channel, msg)
  }, ROUND_DURATION)

  // for multi-answer questions ("any of: X,Y,Z" or "any <hero> <tag>"), the
  // answer field is a description, not a real title — pick a random accepted
  // answer so hints vary per round instead of deterministically leaking the
  // same board item / monster every time.
  const hintAnswer = q.answer.startsWith('any') && q.accepted.length > 0
    ? pickRandom(q.accepted)
    : q.answer
  // progressive hints: weak shape/count @10s, then first-letter skeleton @20s. each
  // gated on participants.size>0 so we never announce hints to dead chat. skipped
  // entirely for tiny-enum types where any hint uniquely identifies the answer.
  const hintTimers: Timer[] = []
  if (!NO_HINT_TYPES.has(q.type)) {
    const fire = (text: string) => () => {
      const game = activeGames.get(channel)
      if (game && game.gameId === gameId && game.participants.size > 0) globalSay(channel, text)
    }
    const weak = generateWeakHint(hintAnswer)
    const strong = generateHint(hintAnswer)
    hintTimers.push(setTimeout(fire(weak), HINT1_DELAY))
    if (strong !== weak) hintTimers.push(setTimeout(fire(strong), HINT2_DELAY))
  }

  activeGames.set(channel, {
    gameId,
    question: q.question,
    correctAnswer: q.answer,
    acceptedAnswers: q.accepted,
    questionType: q.type,
    startedAt: Date.now(),
    participants: new Set(),
    timeout,
    hintTimers,
    closeMissCount: 0,
    say: globalSay,
  })

  // record the question for BOTH built-in and custom rounds so neither repeats it
  // soon (the custom AI path skipped this before, so it could ask the same Q twice).
  const rq = recentQuestions.get(channel) ?? []
  rq.push(q.question)
  if (rq.length > RECENT_QUESTIONS_SIZE) rq.shift()
  recentQuestions.set(channel, rq)
  // also remember the answer (deeper window) so the custom AI path can reject the same fact
  // asked a different way — a reworded repeat lands on the same answer even when the
  // question text differs. recorded for every path so the buffer reflects all rounds.
  const ra = recentAnswers.get(channel) ?? []
  ra.push(q.answer)
  if (ra.length > RECENT_ANSWERS_SIZE) ra.shift()
  recentAnswers.set(channel, ra)
  // diagnostic: every launch is logged so a round that later "goes dead" can be traced
  // (when it started, its id) against answer/timeout activity.
  log(`trivia: launched #${channel} game ${gameId} type ${q.type} "${q.question.slice(0, 50)}"`)

  return `Trivia! ${q.question} (30s)`
}

// recent-question check for the custom AI path (commands.ts) — avoids asking a near
// duplicate of something asked in the last RECENT_QUESTIONS_SIZE rounds.
export function recentQuestionList(channel: string): string[] {
  return recentQuestions.get(channel) ?? []
}

export function isRecentQuestion(channel: string, question: string): boolean {
  const n = norm(question)
  return (recentQuestions.get(channel) ?? []).some((q) => norm(q) === n)
}

// recent-answer check for the custom AI path — catches the same fact reworded (same answer,
// different question text). pure-number answers are skipped: a count like "2" legitimately
// recurs across unrelated questions, so blocking it would reject good fresh rounds.
export function recentAnswerList(channel: string): string[] {
  return recentAnswers.get(channel) ?? []
}

export function isRecentAnswer(channel: string, answer: string): boolean {
  const n = norm(answer)
  if (!n || /^\d+$/.test(n)) return false
  return (recentAnswers.get(channel) ?? []).some((a) => norm(a) === n)
}

// start a round from an AI-generated question on a user-supplied topic. the active
// check here is the single race guard: the caller awaits an async API call before
// this runs, so a built-in round (or another custom round) could have started in the
// gap — JS is single-threaded, so checking immediately before the synchronous
// launchRound is sufficient to prevent clobbering a live round.
export function startCustomTrivia(
  channel: string,
  raw: { question: string; answer: string; accept: string[] },
): string {
  if (activeGames.has(channel)) {
    const game = activeGames.get(channel)!
    const remaining = Math.ceil((ROUND_DURATION - (Date.now() - game.startedAt)) / 1000)
    return `trivia already active (${remaining}s left): ${game.question}`
  }
  // canonical answer always counts as accepted; norm/dedupe happens in launchRound.
  const accepted = [raw.answer, ...raw.accept]
  return launchRound(channel, {
    question: raw.question,
    answer: raw.answer,
    accepted,
    type: CUSTOM_TYPE,
  })
}

// --- round-end hook ---
//
// "a trivia round is already running — wait for it" was a promise nothing kept: the topic
// was never recorded, so the round that followed was whoever typed next. Chat noticed
// ("where is wow trivia"). The hook lets the command layer serve a queued topic the moment
// a round ends, which is what that message has always claimed happens.
type RoundEndHook = (channel: string) => Promise<string | null>
let roundEndHook: RoundEndHook | null = null
export function setRoundEndHook(fn: RoundEndHook | null): void {
  roundEndHook = fn
}

// let the reveal land before the next question — back to back reads as one wall of text
const QUEUE_DRAIN_DELAY = 2_500

// one pending drain per channel — queueing during a cooldown and a round ending must not
// each arm their own, or two topics would launch back to back
const drainTimers = new Map<string, Timer>()

/**
 * Serve the next queued topic once the reveal has landed AND the round cooldown is over,
 * so a queued topic arrives when it was promised instead of bouncing off the cd.
 */
export function scheduleQueueDrain(channel: string): void {
  const hook = roundEndHook
  if (!hook || drainTimers.has(channel)) return
  const t = setTimeout(() => {
    drainTimers.delete(channel)
    hook(channel)
      .then((msg) => { if (msg) globalSay(channel, msg) })
      .catch((e) => log(`trivia: queued-topic drain failed: ${e}`))
  }, Math.max(QUEUE_DRAIN_DELAY, topicGapLeft(channel)))
  t.unref?.()
  drainTimers.set(channel, t)
}

/** every path that ends a round funnels through here, so the hook can never be missed. */
function finishRound(channel: string): void {
  activeGames.delete(channel)
  lastGameEnd.set(channel, Date.now())
  scheduleQueueDrain(channel)
}

// "90s" under a minute, "4m 12s" over — the cooldown notices read the same everywhere
export function fmtWait(ms: number): string {
  const s = Math.ceil(ms / 1000)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

/**
 * twitch threw away a line of ours (automod hold etc). if that line carried the live
 * question, nobody could have seen it: drop the round entirely instead of letting it run
 * 30s and record as a dead round. no round cooldown (it never really happened), the
 * starter's own cooldown is refunded, and chat is told why.
 */
export function cancelUndeliveredRound(channel: string, droppedText: string): boolean {
  const game = activeGames.get(channel)
  if (!game || Date.now() - game.startedAt >= 15_000) return false
  // say() may truncate a long line, so match on a normalized opening run of the question
  // rather than the whole thing verbatim
  const squash = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '')
  const head = squash(game.question).slice(0, 40)
  if (!head || !squash(droppedText).includes(head)) return false
  clearTimeout(game.timeout)
  clearHints(game)
  activeGames.delete(channel)
  try { db.deleteTriviaGame(game.gameId) } catch (e) { log(`trivia: held-round row delete failed: ${e}`) }
  refundStarter(channel)
  scheduleQueueDrain(channel)
  log(`trivia: cancelled #${channel} game ${game.gameId} — question never reached chat`)
  globalSay(channel, 'trivia question got held by twitch automod — skipped, try another topic')
  return true
}

function endTrivia(channel: string, expectedGameId?: number): string | null {
  const game = activeGames.get(channel)
  if (!game) return null
  // if called from a timer, only end the game that started it
  if (expectedGameId !== undefined && game.gameId !== expectedGameId) return null

  clearTimeout(game.timeout)
  clearHints(game)
  // record who tried BEFORE the row is forgotten — a round nobody won is exactly the one
  // worth studying later, and it used to read back as zero players however many guessed
  try {
    db.recordTriviaEnd(game.gameId, game.participants.size)
  } catch {}
  finishRound(channel)
  log(`trivia: ended #${channel} game ${game.gameId} (${game.participants.size} players, timeout)`)

  // ALWAYS reveal the answer when a round ends — a posted question must get a posted
  // answer so the bot is never seen to "go dead" mid-round (even if answers failed to
  // register for any reason), and revealing teaches chat the answer.
  const emote = pickEmoteByMood(channel, 'sad')
  return `time's up! answer: ${revealAnswer(game)}${emote ? ` ${emote}` : ''}`
}

// called on every message to check for trivia answers. returns true only when the line
// WON the round — a wrong attempt is not "consumed": an "@bot whats the weather" typed
// mid-round is scored as a miss and still gets its answer.
export function checkAnswer(
  channel: string,
  username: string,
  text: string,
  say: (channel: string, text: string) => void,
): boolean {
  const game = activeGames.get(channel)
  if (!game) return false
  const trimmed = text.trim()
  if (!trimmed) return false

  // filter non-answers before cleaning/counting as attempt
  if (!looksLikeAnswer(trimmed, game)) return false

  // #7: when norm strips everything (emoji/symbol/CJK guess), fall back to raw trim+lower
  // so it can still match a symbol accepted list built by the same fallback in launchRound.
  const normed = norm(trimmed)
  const cleaned = normed || trimmed.toLowerCase()
  if (!cleaned) return false

  const userId = db.getOrCreateUser(username)
  game.participants.add(username)
  db.recordTriviaAttempt(userId)

  // also try with leading emotes + guess-framing stripped; win on either form
  const strippedTrimmed = stripGuessNoise(trimmed)
  const strippedNormed = norm(strippedTrimmed)
  const strippedCleaned = strippedNormed || strippedTrimmed.toLowerCase()

  // "any ..." questions are multi-answer pools — exact+alias only (no fuzzy false-wins).
  const allowFuzzy = !game.correctAnswer.startsWith('any')
  let isCorrect = matchAnswer(cleaned, game.acceptedAnswers, allowFuzzy)
  if (!isCorrect && strippedCleaned && strippedCleaned !== cleaned) {
    isCorrect = matchAnswer(strippedCleaned, game.acceptedAnswers, allowFuzzy)
  }
  // type 11 (exact monster HP) is brutal — accept a guess within ±10% of the true value
  // so "4400" wins for a 4700 HP monster instead of enraging a close, knowledgeable guess.
  if (!isCorrect && game.questionType === 11 && game.acceptedAnswers.length === 1) {
    const truth = parseInt(game.acceptedAnswers[0])
    const guess = parseInt(cleaned)
    if (!isNaN(truth) && !isNaN(guess) && truth > 0 && Math.abs(guess - truth) <= truth * 0.1) {
      isCorrect = true
    }
  }
  // single-character typo grace: custom AI topics (obscure answers like "rete mirabile") and
  // single-title built-in questions (allowFuzzy=true). gated to answers >=5 chars (a 1-edit
  // neighbor of a short word is too often a different valid word) and to non-numeric answers
  // (a 1-digit slip is a different number, not a typo). multi-answer pools are excluded by
  // allowFuzzy=false so a pool of 40 items can't be won by a near-miss of any one title.
  if (!isCorrect && (allowFuzzy || game.questionType === CUSTOM_TYPE)) {
    isCorrect = isTypoOf(cleaned, game.acceptedAnswers)
  }

  const answerTimeMs = Date.now() - game.startedAt
  db.recordTriviaAnswer(game.gameId, userId, text, isCorrect, answerTimeMs)

  if (isCorrect) {
    // re-check game is still active (another correct answer could have won in same tick)
    if (!activeGames.has(channel)) return true
    const secs = answerTimeMs / 1000
    // points = difficulty base × speed multiplier + streak bonus (min 1). this is the
    // real leaderboard currency — knowing a hard answer fast beats spamming easy wins.
    const streak = db.getTriviaStreak(userId) + 1 // recordTriviaWin will set this value
    const firstWin = db.getTriviaWins(userId) === 0 // before recordTriviaWin increments it
    const base = difficultyBase(game.questionType, game.acceptedAnswers.length)
    // continuous speed decay (no 3s/5s/10s cliffs): 0s -> 1.5x, full round -> 0.5x.
    const speedMult = Math.max(0.5, Math.min(1.5, 1.5 - answerTimeMs / ROUND_DURATION))
    const streakBonus = streak >= 5 ? 2 : streak >= 3 ? 1 : 0
    const points = Math.max(1, Math.round(base * speedMult) + streakBonus)

    db.recordTriviaWin(game.gameId, userId, answerTimeMs, game.participants.size, points)
    clearTimeout(game.timeout)
    clearHints(game)
    finishRound(channel)

    const timeStr = secs.toFixed(1)
    const speedTag = secs < 3 ? ' LEGENDARY' : secs < 5 ? ' FAST' : secs < 10 ? ' NICE' : ''
    const streakTag = streak >= 5 ? ` (${streak} STREAK!!)` : streak >= 3 ? ` (${streak} streak)` : ''
    const emote = secs < 3 || streak >= 5
      ? pickEmoteByMood(channel, 'hype', 'celebration')
      : secs < 5 || streak >= 3
        ? pickEmoteByMood(channel, 'celebration', 'hype')
        : pickEmoteByMood(channel, 'happy', 'celebration')
    const firstTag = firstWin ? ' first win!' : ''
    say(channel, `${username} got it in ${timeStr}s!${speedTag}${streakTag} +${points}pts${firstTag} Answer: ${revealAnswer(game)}${emote ? ` ${emote}` : ''}`)
  } else {
    db.resetTriviaStreak(userId)
    // close-miss taunt — capped per round so 10 chatters guessing close
    // don't produce 10 bot lines.
    const missDist = cleaned.length >= 4 ? closeMissDistance(cleaned, game.acceptedAnswers) : 0
    if (missDist > 0 && game.closeMissCount < MAX_CLOSE_MISS_PER_ROUND) {
      game.closeMissCount++
      const emote = pickEmoteByMood(channel, 'sarcasm', 'thinking')
      const phrase = missDist === 1 ? `${username} — 1 letter off!` : `${username} so close!`
      say(channel, `${phrase}${emote ? ` ${emote}` : ''}`)
    }
  }
  return isCorrect
}

export function skipTrivia(channel: string, username?: string): string | null {
  const game = activeGames.get(channel)
  if (!game) return null
  clearTimeout(game.timeout)
  clearHints(game)
  finishRound(channel)
  const emote = pickEmoteByMood(channel, 'sad', 'thinking')
  const who = username ? `${username} skipped` : 'Skipped'
  return `${who}. Answer: ${revealAnswer(game)}${emote ? ` ${emote}` : ''}`
}

export function cleanupChannel(channel: string) {
  const game = activeGames.get(channel)
  if (game) {
    clearTimeout(game.timeout)
    clearHints(game)
  }
  activeGames.delete(channel)
  lastGameEnd.delete(channel)
  clearTimeout(drainTimers.get(channel))
  drainTimers.delete(channel)
  recentTypes.delete(channel)
  recentQuestions.delete(channel)
  recentAnswers.delete(channel)
}

// true when a reply carries the LIVE round's question text. the freshness gate must
// never drop such a reply: by the time it exists, launchRound has already armed the
// hint/answer timers (which post via globalSay, ungated), so dropping the announce
// strands a headless round — hint + reveal in chat with no question ever posted.
export function carriesLiveQuestion(channel: string, text: string): boolean {
  const game = activeGames.get(channel)
  return game !== undefined && text.includes(game.question)
}

/** id of the live round, or null — lets a caller tell "my ask launched a round" from "someone else's did". */
export function activeGameId(channel: string): number | null {
  return activeGames.get(channel)?.gameId ?? null
}

export function isGameActive(channel: string): boolean {
  return activeGames.has(channel)
}

// leak-safe live-round snapshot for bot-state introspection: question, clock, and
// guess count ONLY. the answer/accepted fields must never cross this boundary — a
// "what are you doing" ask mid-round would inject them straight into an AI reply.
export function activeRoundInfo(channel: string): { question: string; secondsLeft: number; guesses: number } | null {
  const game = activeGames.get(channel)
  if (!game) return null
  return {
    question: game.question,
    secondsLeft: Math.max(0, Math.ceil((ROUND_DURATION - (Date.now() - game.startedAt)) / 1000)),
    guesses: game.participants.size,
  }
}

export function getTriviaScore(channel: string): string {
  const leaders = db.getTriviaLeaderboard(channel, 5)
  if (leaders.length === 0) return 'no trivia scores yet — !b trivia to start a round'
  const lines = leaders.map((l, i) => `${i + 1}. ${l.username} (${l.points}pts)`)
  return `Trivia top 5: ${lines.join(' | ')}`
}

export function formatStats(username: string, channel?: string): string {
  const stats = db.getUserStats(username, channel)
  if (!stats) return `no stats for ${username}`

  const parts = [`[${stats.username}]`]
  if (stats.chat_messages > 0) parts.push(`msgs:${stats.chat_messages}`)
  if (stats.total_commands > 0) parts.push(`cmds:${stats.total_commands}`)
  if (stats.ask_count > 0) parts.push(`asks:${stats.ask_count}`)
  if (stats.trivia_wins > 0) {
    const rate = stats.trivia_attempts > 0
      ? Math.round((stats.trivia_wins / stats.trivia_attempts) * 100)
      : 0
    parts.push(`trivia:${stats.trivia_wins}W/${stats.trivia_attempts}A (${rate}%)`)
    if (stats.trivia_points > 0) parts.push(`${stats.trivia_points}pts`)
    if (stats.trivia_best_streak > 0) parts.push(`streak:${stats.trivia_best_streak}`)
    if (stats.trivia_fastest_ms) parts.push(`fastest:${(stats.trivia_fastest_ms / 1000).toFixed(1)}s`)
  }
  if (stats.favorite_item) parts.push(`fav:${stats.favorite_item}`)
  parts.push(`since:${stats.first_seen.slice(0, 10)}`)
  return parts.join(' | ')
}

export function formatTop(channel: string): string {
  const leaders = db.getChannelLeaderboard(channel, 5)
  if (leaders.length === 0) return 'no activity yet'
  const lines = leaders.map((l, i) => `${i + 1}. ${l.username} (${l.total_commands})`)
  return `Top users: ${lines.join(' | ')}`
}

// exported for testing
export { matchAnswer, looksLikeAnswer, difficultyBase, generateHint, generateWeakHint }

export function resetForTest() {
  for (const t of drainTimers.values()) clearTimeout(t)
  drainTimers.clear()
  activeGames.clear()
  lastGameEnd.clear()
  recentTypes.clear()
  recentQuestions.clear()
  recentAnswers.clear()
  forcedGenIdxForTest = null
}

export function getActiveGameForTest(channel: string) {
  return activeGames.get(channel)
}
