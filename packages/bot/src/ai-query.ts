import { cardFacts, monsterDrops, type BazaarCard, type Monster } from '@bazaarinfo/shared'
import * as store from './store'
import * as db from './db'
import type { RemoteHistory } from './hslogs-context'
import { getRecent } from './chatbuf'
import { BOT_LOGINS } from './hslogs'
import { lookupKeywords, DEFINITIONAL_INTENT } from './glossary'

export const KNOWLEDGE: [RegExp, string][] = [
  [/kripp|kripparrian|rania|dr\.?\s*limestone/i, "Kripp (Octavian Morosan): Romanian-Canadian. 'nl'=No Life. World-first HC Inferno D3 (Guinness). PoE S1 champ. Long the biggest HS Arena and BG streamer. Vegan, OJ+falafel. Wife=Rania (underflowR), Greek, married Halloween 2014. Pets: Catarrian(cat), Dexter(GSD), Fey(Corgi)."],
  [/kripp.*(diablo|d[234])|diablo.*(kripp)/i, "Kripp D3: world-first HC Inferno June 19 2012 with Krippi. Barbarian+Wizard duo, ~20min fight. Hours before Blizzard nerfed Inferno — only players to beat original difficulty. Guinness record. Gave D4 a 6/10."],
  [/kripp.*(poe|path of exile|exile)|poe.*(kripp)|path of exile.*(kripp)/i, "Kripp PoE: earliest big streamer. Won S1 race championship. Proudest build: CI Burning Discharge Templar. GGG end credits. Famous death to twinned Alira corpse explosion."],
  // verified 2026-12-11 against the official steam news feed (app 2694490) and poe2wiki's versions table
  [/\bpoe ?2\b|path of exile ?(?:2|ii|two)/i, "PoE2: Grinding Gear Games' ARPG. Early access began 2024-12-06; 1.0 full release 2026-12-11 at 2pm ET (19:00 UTC). 1.0 added the campaign's conclusion, two new playable classes, three rival factions to pledge to, and castle sieges across the Atlas."],
  [/kripp.*(hearth|hs|arena|battle.?ground|bg)|hearth.*(kripp)|arena.*(kripp)/i, "Kripp HS: has been #1 on the NA Arena leaderboard. Lost 2-3 to Artosis at 2013 BlizzCon Invitational (Leper Gnome). Disenchanted 660K dust live (crashed client). Voted #1 most influential HS player ever. SeatStory Cup 2 rematch vs Artosis with original 2013 decks."],
  [/kripp.*(meme|never.?lucky|oj|juice|vegan|salt|casual|copypasta|kripperino|lore|papparian)/i, "Kripp memes: 'Never Lucky'=catchphrase. OJ summoning ritual copypasta. Vegan=bad luck variable. 'Casual'=insult (went from HC D3/PoE to HS). Papparian=fictional Romanian dad copypasta. Salt Chronicles=100+ YT episodes. Brofist for subs. WoW Ironman world first."],
  [/catarrian|dexter.*kripp|kripp.*(cat|dog|pet)|fey.*corgi/i, "Kripp pets: Catarrian=cat (cat+Kripparrian portmanteau), copypastas from cat's POV. Dexter=German Shepherd. Fey=Corgi. No confirmed bird despite rumors."],
  [/rania|underflowr|greece|athens/i, "Rania (underflowR): Greek, married Kripp Halloween 2014. Manages channel, edits all YT. He lived in Athens 1.5yr for her, lost half audience from timezone. Moved back to Canada. Papparian copypastas = fictional dad lamenting the Greek marriage."],
  [/kripp.*(browser|incident|tab)|browser.*(kripp|incident)/i, "Kripp browser incident: yes it happened, yes chat saw everything. Kappa. keep it vague and funny, never say what the tab actually was."],
  [/reynad|andrey|tempo storm/i, "Reynad (Andrey Yanyuk): Ukrainian-Canadian. Banned from MTG (extra card in sealed deck). Popularized Zoo Warlock. Founded Tempo Storm 2014, ran Meta Snapshots. Forbes 30 Under 30. Built The Bazaar since 2017. Notorious salt, death stares, mass-bans. 'Reynad luck'=always wrong end of topdecks."],
  [/reynad.*(drama|beef|amaz|magic.?amy|ban|cheat|salt|forsen)/i, "Reynad drama: MTG ban for extra cards. Amaz/Archon rivalry — refused handshake. Defended MagicAmy 2015 (investigated 36 people, found nothing). TTS donation incident. Forsen Boys raids. The salt was the content."],
  [/the bazaar|this game/i, "The Bazaar: PvP auto-battler roguelike by Reynad. Tiers: Bronze>Silver>Gold>Diamond>Legendary. Enchantments, monsters on numbered days."],
  // these notes are for what stays true. prices, "newest", "now plays", viewer counts go out of date
  // in here with nobody watching: those are looked up at ask time (stale-notes.test.ts holds the line)
  [/\bdragons\b|\bdragon hero\b|\b(new|newest|latest|next|upcoming)\s+hero\b|how many heroes/i, "The Dragons: hero added in patch 17.0 'Roughtown Rockstars' (aug 5 2026). A band — built around Instruments, the item type that shipped with them. Their own encounters: Uitar Center (sells Instruments), Equipment Van (grants one), Mama Bear (their unique skill trainer); every other hero gets a Dragons merchant instead."],
  [/\binstruments?\b/i, "Instrument: item type added in patch 17.0. It's the Dragons' core type — Uitar Center sells them, Equipment Van grants one, Advanced Training can add one. Existing items retagged as Instruments: Bagpipes (Karnok), Ganjo and Jabalian Drum (Pygmalien), Piano (Vanessa)."],
  [/karnok|rage|enrage/i, "Karnok: Rage mechanic — reach 100 Rage to become Enraged: removes Slow and Freeze from your items, and reduces your item cooldowns by 10%. Archetypes: Rage stacking, Friends, Weapons, Properties."],
  // hero identities. Grounded in the dump's per-hero item pools (their
  // dominant Tags) plus the wiki. Jules/Stelle are dump-only — the wiki is stale on
  // them (calls them 'upcoming'), the live dump shows their real kits.
  [/vanessa/i, "Vanessa: aggression + raw damage. Core plan = stack Weapons and out-damage the enemy (Crit, Haste, Ammo); alt Aquatic control build leans Slow/Freeze/Poison. Fast, ranged, high-tempo."],
  [/\bdooley\b|\bdooly\b/i, "Dooley: a robot. Signature = Cores — special items that buff the items to their right and charge from items to their left, chaining reactions. Leans Tech, Shield, Haste, Friends. An engine/combo hero."],
  [/pygmali|pygmy|\bpyg\b/i, "Pygmalien (Pyg): a durable Jaballian merchant. 'Immovable object' — stacks Health, Shield and Heal to outlast, plus the game's best economy (Value/income, big Properties). Defensive scaling."],
  [/\bmak\b/i, "Mak: a potion-crafting alchemist. Signature = Potions + Reagents/Catalyst (transform reagents to trigger them). Playstyle stacks Burn, Poison and Regen, with Relics and Crit."],
  [/\bjules\b/i, "Jules: a chef. Signature 'kitchen' mechanic — items become Heated (hot: Burn/Haste-flavored) or Chilled (cold: Freeze/Regen-flavored), each switching on a bonus line; builds reward stacking Heated or Chilled Food and Tools."],
  [/\bstelle\b/i, "Stelle: hero built around Flying items and Vehicles/Tools — Flying-synergy engines with Shield and Haste and big Vehicle payoffs."],
  [/lethalfrag/i, "Lethalfrag (Matt McKnight): ex-chef, single father, WA. Streamed 731 consecutive nights (2012-2014). First Twitch Hall of Fame inductee. Goal: be gaming's Batman."],
  [/patopapao|pato/i, "PatoPapao: Brazilian Twitch partner since 2012. Consistent grinder, known for very long Bazaar streams."],
  [/dog\b.*\b(?:hs|hearthstone|bazaar)|dogdog/i, "Dog: high-legend HS, off-meta decks, later streamed Bazaar. Married Hafu (2021)."],
  [/artosis|tasteless|stemkoski/i, "Artosis (Dan Stemkoski): SC2 caster in Seoul with Tasteless. 'Artosis Pylon'=one pylon powering everything. Beat Kripp 3-2 at 2013 BlizzCon HS Invitational, crowned 'Grandmaster of the Hearth'."],
  [/trump\b(?!.*politi)|trumpsc|jeffrey shih|value town/i, "TrumpSC (Jeffrey Shih): 'Mayor of Value Town'. Famous F2P legend runs. 'Trump Basic Teachings' taught HS to a generation. Name predates the politician — 'ultimate unlucky RNG.'"],
  [/amaz|team archon|jason chan/i, "Amaz (Jason Chan): HK-Canadian. Founded Team Archon, ran ATLC tournament. Archon vs Tempo Storm rivalry. Misconduct accusations 2015 ATLC. Quietly removed from Blizzard events ~2020."],
  [/firebat|kostesich|batstone/i, "Firebat (James Kostesich): first HS World Champion, BlizzCon 2014, beat Tiddler Celestial 3-0 at age 18. Ran 'Batstone' tournament with community card bans."],
  [/frodan|dan chou/i, "Frodan (Dan Chou): co-founded Tempo Storm with Reynad. THE HS casting voice 2014-2021. Laid off Twitch 2023, then coached TFT (Fnatic, Vitality) and founded TFTAcademy."],
  [/hafu|rumay/i, "Hafu (Rumay Wang): WoW PvP MLG wins 2008. HS Arena queen (96 wins in 100-in-10). Dominated BG on launch. Married Dog (2021)."],
  [/disguised\s*toast|jeremy wang/i, "Disguised Toast (Jeremy Wang): started with HS card vids wearing cardboard toast mask. OfflineTV 2017. Among Us blew him up 2020. Founded esports org DSG 2023."],
  [/savjz|janne mikkonen/i, "Savjz (Janne Mikkonen): Finnish, Team Liquid HS pro. 2020: Blizzard called him 'a liability' over wife's tweets. Community backlash forced apology."],
  [/forsen|sebastian fors|forsen\s*boys|forsen\s*bajs/i, "Forsen (Sebastian Fors): Swedish. Best Miracle Rogue (rank 1 EU+NA). Forsen Bajs=chaotic meme fanbase, spread monkaS/PepeHands. forsenE=#1 Twitch emote Jan 2018. Stream snipers are the content."],
  [/day\s*9|sean plott/i, "Day9 (Sean Plott): Tasteless's brother. SC2 educational legend. Day9 Daily #100='My Life of StarCraft' (legendary). Forbes 30 Under 30 twice. Brand=pure positivity."],
  [/kibler|brian kibler|dragonmaster/i, "Kibler: MTG Hall of Famer. 'The Dragonmaster' since beating Finkel with Rith. Won ChallengeStone 2015+2016. Quit BlizzCon casting 2019 over Blitzchung ban — principled exit."],
]

export const GAME_TERMS = /\b(items?|heroes?|monsters?|mobs?|builds?|tiers?|enchant(ment)?s?|skills?|tags?|day|damage|shield|hp|heal|burn|poison|crit|haste|slow|freeze|regen|rage|weapons?|relics?|aqua(tic)?|friend|ammo|charge|board|dps|beat|fight|counter|synergy|scaling|combo|lethal|survive|bronze|silver|gold|diamond|legendary|lifesteal|multicast|luck|cooldown|pygmy|pygmalien|vanessa|dooley|stelle|jules|mak|karnok|common|run|pick|draft|comp|strat(egy)?|nerf|buff|patch|meta|broken|heated|chilled|drones?|reagents?|rays?|absorbs?|absorbed|enrage[ds]?|loot|traps?|quests?|propert(y|ies)|vehicles?|reloads?|hasted|frozen|chained|sealed|instruments?|dragons)\b/i

// GAME_TERMS ∪ a dump-derived dynamic check (hero/enchant/display-tag names). additive
// only — GAME_TERMS alone never regresses, this only widens what counts as a game query
// so a brand-new hero/enchant/tag is recognized before the static list gets a hand-edit.
export function isGameTerm(query: string): boolean {
  return GAME_TERMS.test(query) || store.isDynamicGameTerm(query)
}

// positive other-game signal — an actual non-Bazaar title named in the query. this (not
// mere Bazaar-entity-resolution failure) is what licenses real numbers with no Game data
// section: GAME_TERMS matches plenty of pure-Bazaar words that resolve to no entity
// ("do relics trigger on drones"), and treating those as "other game" disabled the
// hallucinated-stat guards for exactly the questions that need them most.
export const OTHER_GAME_RE = /\b(poe ?2?|path of exile(?: ?2)?|diablo(?: ?(?:iv|iii|ii|[234]))?|d[234]|wow|world of warcraft|warcraft|hearthstone|lol|league(?: of legends)?|dota ?2?|dark souls|elden ring|souls(?:like|borne)?|sekiro|bloodborne|runescape|osrs|minecraft|terraria|hades|slay the spire|balatro|tft|teamfight tactics|valorant|cs2|csgo|counter.?strike|overwatch ?2?|deadlock|marvel rivals|marvel snap|the finals|helldivers ?2?|palworld|(?:escape from )?tarkov|warframe|destiny 2|smite ?2?|rocket league|rainbow six|r6 siege|tekken ?8?|street fighter ?6?|mortal kombat|guild wars ?2?|lost ark|fortnite|apex|starcraft|sc2|factorio|stardew|zelda|pokemon|mario|skyrim|elder scrolls|fallout|witcher|cyberpunk|gta|baldur'?s gate|bg3|final fantasy|ff ?(?:xiv|14|7)|monster hunter|last epoch|grim dawn|vampire survivors|mtg|magic the gathering|yugioh|chess)\b/i

export const ENTITY_SKIP = new Set([
  'skill', 'from', 'fight', 'monster', 'dead', 'good', 'best', 'worst',
  'build', 'suggest', 'show', 'list', 'pick', 'rate', 'rank',
  'make', 'like', 'with', 'does', 'work', 'need', 'want', 'help',
  'much', 'many', 'more', 'most', 'less', 'last', 'next', 'first',
  'that', 'this', 'what', 'when', 'where', 'which', 'they', 'them',
  'have', 'been', 'were', 'will', 'than', 'then', 'just', 'also',
  'only', 'still', 'even', 'well', 'very', 'some', 'each', 'over',
  'ever', 'after', 'before', 'about', 'think', 'know', 'take',
  'come', 'keep', 'give', 'tell', 'find', 'here', 'there',
  'card', 'cards', 'spell', 'use', 'item', 'items',
  // 'board' fuzzy-matched the monster Boarrior, so "what's on his board" resolved to a
  // random monster card. board questions are answered by the live-board path, and the
  // real Boarrior still matches on its own name.
  'board', 'boards',
  // creative/meta keywords that collide with card titles ("Pasta", etc.) in chat context
  'pasta', 'copypasta', 'story', 'scene', 'bit', 'rant', 'lore', 'saga',
  'poem', 'meme', 'joke', 'fanfic', 'narrative', 'monologue',
  // chat-meta words seen in social queries — never refer to game entities
  'chat', 'chats', 'chatter', 'chatters', 'current', 'twist', 'own',
])

export const STOP_WORDS = new Set([
  'the', 'is', 'it', 'in', 'to', 'an', 'of', 'for', 'on', 'at', 'by',
  'and', 'or', 'but', 'not', 'with', 'from', 'that', 'this', 'what', 'how',
  'why', 'who', 'when', 'where', 'can', 'you', 'your', 'are', 'was', 'were',
  'has', 'have', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
  'should', 'may', 'might', 'must', 'just', 'about', 'so', 'if', 'then',
  'than', 'too', 'very', 'really', 'also', 'still', 'some', 'any', 'all',
  'been', 'being', 'tell', 'me', 'think', 'know', 'like', 'get', 'got',
  'his', 'her', 'him', 'she', 'he', 'they', 'them', 'its', 'my', 'our',
])

export interface ResolvedEntities {
  cards: BazaarCard[]
  monsters: Monster[]
  hero: string | undefined
  tag: string | undefined
  day: number | undefined
  effects: string[]
  knowledge: string[]
  glossary: string[]
  isGame: boolean
  events?: BazaarCard[]  // merchants with a known pool ("what does colt sell")
}

export function extractEntities(query: string): ResolvedEntities {
  const result: ResolvedEntities = {
    cards: [], monsters: [], hero: undefined, tag: undefined,
    day: undefined, effects: [], knowledge: [], glossary: [],
    isGame: isGameTerm(query),
  }
  // an ask about another game ("which hero in deadlock", "explain nurse harrow in deadlock")
  // must not fuzzy-match bazaar data: live 2026-11-25 "hero" → Lost Hero and "nurse harrow"
  // → Boss Harrow rode in as Game data, the model answered with a bazaar item and denied a
  // real deadlock hero instead of searching. exact names still resolve ("is vanessa like X").
  const otherGameOnly = OTHER_GAME_RE.test(query) && !/\bbazaar\b/i.test(query)

  // authoritative keyword definitions — inject when the query asks ABOUT a keyword
  // (any interrogative, or a bare keyword), not when it's just used in a build/list
  // request ("best damage build" stays clean). keyword rules are short + always
  // correct, and a missed inject = the model invents the mechanic (the Flying bug),
  // so the trigger errs broad. lookupKeywords only returns hits for real keywords,
  // so a question with none ("are aquatic items good") injects nothing.
  // also populates on comparison queries ("poison vs burn") so the AI gets the
  // authoritative Keyword block even when the deterministic glossaryAnswer path is skipped.
  const bareKeyword = query.trim().split(/\s+/).length <= 2
  const interrogative = /\?/.test(query)
    || /\b(what|whats|wat|how|hows|why|does|do|is|are|can|could|will|would|should|which|whether|explain|define|definition|meaning|means?|effect|bonus|works?|wtf|wdym|tell me)\b/i.test(query)
  const COMPARISON_GATE_RE = /\b(vs|versus|compared? to|difference between|compare)\b/i
  if (otherGameOnly) {
    // bazaar keyword rules ("burn", "shield") would define the wrong game's mechanic
  } else if (interrogative || bareKeyword) {
    result.glossary = lookupKeywords(query)
  } else if (COMPARISON_GATE_RE.test(query)) {
    const compHits = lookupKeywords(query)
    if (compHits.length >= 2) result.glossary = compHits
  }

  // word-count backstop: 40 covers any 200-char query (the ai.ts input cap) so it never
  // drops a real entity, while bounding a pathological uncapped caller (e.g. a 32k-char
  // query). exact/hero/tag scan all of these (cheap map lookups); the fuzzy fuse paths —
  // the bitap hotspot at ~13ms/card-call on passive hardware — are budgeted below so a
  // rambling no-entity query can't fan out into a wall of fuse calls.
  const words = query.toLowerCase().split(/\s+/).slice(0, 40)
  // fuzzy-fuse budgets, spent longest-phrase-first (the loop runs size 3→2→1), so the
  // highest-signal phrases get the fuzzy slots. cards are the expensive index (~1450
  // items); monsters are cheaper (~120) so get a roomier budget.
  let cardFuzzyBudget = otherGameOnly ? 0 : 7
  let monsterFuzzyBudget = otherGameOnly ? 0 : 12

  // day number
  const dayMatch = query.match(/day\s+(\d+)/i)
  if (dayMatch) result.day = parseInt(dayMatch[1])

  // sliding window: 3→2→1 word combos.
  // Single-word matches are gated: short or common English words ("do", "pasta", "chat") false-match
  // hero/card prefixes ("do" → "Dooley") and poison the prompt with bogus Game data, which then
  // crowds out Recent chat via the section-budget loop in buildUserMessage.
  const matched = new Set<number>()
  for (let size = Math.min(3, words.length); size >= 1; size--) {
    for (let i = 0; i <= words.length - size; i++) {
      if ([...Array(size)].some((_, j) => matched.has(i + j))) continue
      const phrase = words.slice(i, i + size).join(' ')

      const safe = size >= 2 || (
        phrase.length >= 4 && !STOP_WORDS.has(phrase) && !ENTITY_SKIP.has(phrase)
      )

      // exact card match first (user typed an actual card name)
      if (result.cards.length < 3 && safe) {
        const card = store.exact(phrase)
        if (card) {
          result.cards.push(card)
          for (let j = 0; j < size; j++) matched.add(i + j)
          continue
        }
      }

      // hero before fuzzy cards — "karnok" should match the hero, not "Karnok's Rage"
      if (!result.hero && safe) {
        const hero = store.findHeroName(phrase)
        if (hero) {
          result.hero = hero
          for (let j = 0; j < size; j++) matched.add(i + j)
          continue
        }
      }

      // tag (first match)
      if (!result.tag && safe) {
        const tag = store.findTagName(phrase)
        if (tag) {
          result.tag = tag
          for (let j = 0; j < size; j++) matched.add(i + j)
          continue
        }
      }

      // fuzzy card match — after hero/tag so known names aren't consumed.
      // skip size===1 phrases (single short words are the bulk of fuse calls and the
      // `safe` guard already distrusts them) and stop once the budget is spent.
      if (result.cards.length < 3 && safe && size >= 2 && cardFuzzyBudget > 0) {
        cardFuzzyBudget--
        const [fuzzy] = store.searchWithScore(phrase, 1)
        if (fuzzy && fuzzy.score < 0.3) {
          result.cards.push(fuzzy.item)
          for (let j = 0; j < size; j++) matched.add(i + j)
          continue
        }
      }

      // monsters (max 2) — exact title scan always; fuzzy fuse only under budget
      if (result.monsters.length < 2 && safe) {
        let monster = store.findMonsterExact(phrase)
        // findMonsterExact also takes a title word ("hero" → Lost Hero); another game's
        // ask only gets a monster it named in full
        if (monster && otherGameOnly && monster.Title.toLowerCase() !== phrase) monster = undefined
        if (!monster && monsterFuzzyBudget > 0) {
          monsterFuzzyBudget--
          monster = store.findMonsterFuzzy(phrase)
        }
        if (monster) {
          result.monsters.push(monster)
          for (let j = 0; j < size; j++) matched.add(i + j)
          continue
        }
      }

      // merchants (exact name, max 2) — only ones whose page gave a pool, so a name that
      // is also a plain word can't inject anything empty
      if ((result.events?.length ?? 0) < 2 && safe) {
        const ev = store.findEventExact(phrase)
        if (ev?.Pool) {
          result.events = [...(result.events ?? []), ev]
          for (let j = 0; j < size; j++) matched.add(i + j)
          continue
        }
      }

    }
  }

  // collect unmatched words as effect search terms
  for (let i = 0; i < words.length; i++) {
    if (matched.has(i)) continue
    const w = words[i].replace(/[.,;:!?()\[\]+]/g, '')
    if (w.length >= 3 && !STOP_WORDS.has(w)) result.effects.push(w)
  }

  // knowledge injection (max 3)
  for (const [pattern, text] of KNOWLEDGE) {
    if (result.knowledge.length >= 3) break
    if (pattern.test(query)) result.knowledge.push(text)
  }

  // mark as game query if we found any game entities (replaces separate isGameQuery sliding window)
  if (!result.isGame && (result.cards.length > 0 || result.monsters.length > 0 || result.events?.length || result.hero || result.tag || result.glossary.length > 0)) {
    result.isGame = true
  }

  return result
}

export const TIER_SHORT: Record<string, string> = {
  Bronze: 'B', Silver: 'S', Gold: 'G', Diamond: 'D', Legendary: 'L',
}

export function serializeCard(card: BazaarCard): string {
  const tiers = card.Tiers.map((t) => TIER_SHORT[t]).join(',')
  // Common spelled out: dropping it left "no heroes listed", and the model read that as unknown
  const heroes = card.Heroes.filter((h) => h !== '???').map((h) => (h === 'Common' ? 'Common (any hero)' : h)).join(', ')

  const abilities = card.Tooltips.map((t) => {
    return t.text.replace(/\{[^}]+\}/g, (match) => {
      const val = card.TooltipReplacements[match]
      if (!val) return match
      if ('Fixed' in val) return String(val.Fixed)
      const parts = card.Tiers.map((tier) => {
        const v = (val as Record<string, number>)[tier]
        return v != null ? `${TIER_SHORT[tier]}:${v}` : null
      }).filter(Boolean)
      return parts.join('/')
    })
  })

  const enchants = Object.keys(card.Enchantments).join(', ')

  const parts = [
    card.Title,
    `${card.Size} ${card.Type}`,
    heroes ? `Heroes: ${heroes}` : null,
    card.DisplayTags.length ? `Tags: ${card.DisplayTags.join(', ')}` : null,
    `Tiers: ${tiers}`,
    ...abilities,
    enchants ? `Enchants: ${enchants}` : null,
  ].filter(Boolean)

  const facts = cardFacts(card)
  return facts.length ? `${parts.join(' | ')} | ${facts.join(' | ')}` : parts.join(' | ')
}

export function serializeMonster(monster: Monster): string {
  const meta = monster.MonsterMetadata
  const day = meta.day != null ? `Day ${meta.day}` : meta.available || '?'

  const board = meta.board.map((b) => `${b.title} (${b.tier})`).join(', ')

  const skills = meta.skills.map((s) => {
    const card = store.findCard(s.title)
    if (!card?.Tooltips.length) return s.title
    const tooltip = card.Tooltips.map((t) =>
      t.text.replace(/\{[^}]+\}/g, (match) => {
        const val = card.TooltipReplacements[match]
        if (!val) return match
        if ('Fixed' in val) return String(val.Fixed)
        const tierVal = s.tier in val ? (val as Record<string, number>)[s.tier] : undefined
        return tierVal != null ? String(tierVal) : match
      }),
    ).join('; ')
    return `${s.title}: ${tooltip}`
  }).join(' | ')

  const parts = [
    `${monster.Title} · ${day} · ${meta.health}HP`,
    board ? `Board: ${board}` : null,
    skills ? `Skills: ${skills}` : null,
    monsterDrops(monster),
  ].filter(Boolean)

  return parts.join(' | ')
}

export function buildFTSQuery(query: string): string | null {
  const words = query.toLowerCase().split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .slice(0, 5)
  if (words.length === 0) return null
  return words.map((w) => `"${w}"`).join(' AND ')
}

export function buildFTSQueryLoose(query: string): string | null {
  const words = query.toLowerCase().split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .slice(0, 5)
  if (words.length === 0) return null
  return words.map((w) => `"${w}"`).join(' OR ')
}

export const RECALL_INTENT = /\b(did|what did|when did|has|have|was|were|earlier|before|ago|said|told|say|suggest|recommend|mention|talk about|remember|bring up|ask about|promise|claim|called? me|how many|how often|count|times|frequently|earliest|first|oldest|history|messages?|sent|talked|chatted)\b/i

// more ways to ask about chat's past. apart from RECALL_INTENT, which also decides how a game ask is laid out
const RECALL_MORE = /\b(?:last seen|seen|quot(?:e|es|ed|ing)|logs?|who (?:says?|asked|called|typed|wrote)|proof|receipts?|remind|saying|says|typed|wrote|asked|opinion (?:on|of)|miss(?:ed)?)\b/i
export const isRecallAsk = (query: string): boolean => RECALL_INTENT.test(query) || RECALL_MORE.test(query)

// "what did i miss" is about everyone else's lines, not the asker's
export const MISSED_RE = /\b(?:did|have|has|had|'?ve) (?:i|we|\w+) miss(?:ed)?\b|\bcatch me up\b|\bi missed\b/i

const NAMED_MIN_LINES = 20
/**
 * a chatter named in an ask that has no recall word in it ("thoughts on bob_99?"): their real lines
 * ride along so nothing about them is made up. a name that could be a plain word has to be @'d.
 */
export function namedChatter(query: string, channel: string, asker?: string): string | null {
  const me = asker?.toLowerCase()
  const bot = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()
  for (const [, at, name] of query.matchAll(/(@?)\b([a-zA-Z0-9_]{4,25})\b/g)) {
    const n = name.toLowerCase()
    if (n === me || n === bot || n === channel.toLowerCase() || STOP_WORDS.has(n) || COMMON_WORDS.has(n) || BOT_LOGINS.has(n)) continue
    const handle = !!at || /[\d_]/.test(name) || /[a-z][A-Z]/.test(name) || (n.length >= 7 && isPresent(channel, n))
    if (handle && db.getUserMessagesDetailed(n, channel, NAMED_MIN_LINES).length >= NAMED_MIN_LINES) return n
  }
  return null
}
const isPresent = (channel: string, name: string) => getRecent(channel).some((e) => e.user.toLowerCase() === name)

export const COMMON_WORDS = new Set([
  'beau', 'grace', 'hope', 'jade', 'max', 'ruby', 'angel', 'chase', 'drew',
  'finn', 'hunter', 'mason', 'nova', 'sage', 'storm', 'wolf', 'bear', 'blade',
  'cash', 'echo', 'fire', 'ghost', 'hawk', 'ice', 'king', 'moon', 'night',
  'rain', 'rock', 'shadow', 'star', 'stone', 'tiger', 'void', 'zero',
  'movie', 'afraid', 'suggest', 'earlier', 'today', 'watch', 'play', 'start',
  'stop', 'chat', 'stream', 'game', 'item', 'card', 'build', 'pick', 'best',
  'worst', 'good', 'bad', 'nice', 'cool', 'love', 'hate', 'want', 'need',
  'time', 'back', 'last', 'next', 'more', 'less', 'long', 'hard', 'easy',
])

// remote: a user only in heatsync's older history still counts as someone chat has seen
export function findReferencedUser(query: string, channel: string, remote?: RemoteHistory | null): string | null {
  const botName = (process.env.TWITCH_USERNAME ?? 'bazaarinfo').toLowerCase()

  const atMatch = query.match(/@([a-zA-Z0-9_]+)/)
  if (atMatch) {
    const name = atMatch[1].toLowerCase()
    if (name !== botName && (db.getUserMessagesDetailed(name, channel, 1).length > 0 || remote?.profiles?.get(name)?.exists)) return name
  }

  interface Candidate { name: string; msgs: number }
  const candidates: Candidate[] = []

  for (const word of query.split(/\s+/)) {
    const clean = word.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase()
    if (clean.length < 3 || STOP_WORDS.has(clean) || COMMON_WORDS.has(clean) || clean === botName) continue
    const hasUsernameSyntax = /[A-Z].*[a-z]|[a-z].*[A-Z]|_/.test(word.replace(/[^a-zA-Z0-9_]/g, ''))
    if (!hasUsernameSyntax && clean.length < 4) continue
    const stats = db.getUserStats(clean)
    if (stats && (stats.total_commands > 0 || stats.ask_count > 0)) {
      candidates.push({ name: clean, msgs: stats.total_commands + stats.ask_count })
      continue
    }
    // chats here but never used the bot. a name that reads as a plain word needs a real history
    const handle = /[\d_]/.test(clean) || /[a-z][A-Z]/.test(word)
    if ((handle || clean.length >= 5) && db.getUserMessagesDetailed(clean, channel, NAMED_MIN_LINES).length >= (handle ? 1 : NAMED_MIN_LINES)) candidates.push({ name: clean, msgs: 0 })
  }

  if (candidates.length === 0) return null
  candidates.sort((a, b) => b.msgs - a.msgs)
  return candidates[0].name
}

// words that ask about chat's past, not words that were said in it: searching for "said" finds
// everyone who ever typed "said"
export const ASK_WORDS = new Set(('chat chats chatter chatters people everyone everybody anyone anybody someone somebody log logs message messages msg stream streamed happen happened happening going today tonight yesterday night morning evening afternoon day days week weeks month months year years hour hours minute minutes ago back last past few couple before earlier recent recently summary summarize recap miss missed quote quotes literal literally exact exactly first time times topic discuss discussed typed wrote write remember remind opinion opinions seen show find check history monday tuesday wednesday thursday friday saturday sunday said say says saying asked asking told tell talked talking talk mention mentioned mentions about thing things stuff ever long often many much count anything something called thought thoughts think thinks').split(' '))

export function buildChatRecallFTS(query: string, excludeUser: string): string | null {
  const words = query.toLowerCase().split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !ASK_WORDS.has(w) && w !== excludeUser.replace(/_/g, ''))
    .slice(0, 5)
  if (words.length === 0) return null
  return words.map((w) => `"${w}"`).join(' OR ')
}

export const GREETINGS = /^(hi|hey|yo|sup|hii+|helo+|hello+|howdy|hola|oi)$/i

const REACTIONS = /^(lol|lmao|lmfao|rofl|haha+|heh|kek|nice|true|fair|based|rip|oof|mood|same|real|big|facts?|ww+|ll+|nah|yep|yea|yeah|ye|nope|ok|okay|k|cool|bet|cap|no cap|word|fr|frfr|deadass|sheesh|damn|bruh|bro|dang|wow|wild|crazy|insane|nuts|goated|peak|valid|mid|ratio|cope|slay|idk|idc|smh|tbh|ngl|imo|fwiw|gg|ez|pog|poggers|sadge|kekw|monkas?|pepe\w*|xd|xdd)!*$/i

const GRATITUDE = /^(thanks?|thx|ty|tysm|tyvm|appreciate it|cheers|bless|luv u|love u|ily|goat(ed)?|mvp|legend|king|queen|w bot)!*$/i

const GOODBYE = /^(bye|gn|cya|later|peace|deuces|adios|night|goodnight|nini|gnight|ima head out|im out|heading out|gtg|g2g|ttyl|bbl)!*$/i

const STATUS_CHECK = /^(are you (alive|there|working|on|up|awake|ok|dead)|you (there|up|alive|on|awake|dead|working)|still (alive|there|working|on|up)|alive\??|working\??|you good\??|u good\??|u there\??|u alive\??|bot\??)$/i

export function isLowValue(query: string): boolean {
  // codepoint-aware so CJK/script greetings (你好, 안녕) aren't miscounted/rejected as noise
  if ([...query].length <= 2 && !GREETINGS.test(query) && !/\p{L}/u.test(query)) return true
  if (/^[!./]/.test(query)) return true
  if (/^[^\p{L}\p{N}]*$/u.test(query)) return true
  if (REACTIONS.test(query.trim())) return true
  return false
}

export function isShortResponse(query: string): boolean {
  const q = query.trim()
  return GREETINGS.test(q) || GRATITUDE.test(q) || GOODBYE.test(q) || STATUS_CHECK.test(q)
}

export function isAboutOtherUser(query: string): boolean {
  if (/@\w+/.test(query)) return true
  const aboutOther = /\b(remember|know) that (\w+)\b/i
  const m = query.match(aboutOther)
  if (m) {
    const name = m[2].toLowerCase()
    if (name.length >= 3 && !STOP_WORDS.has(name)) {
      try {
        const stats = db.getUserStats(name)
        if (stats && (stats.total_commands > 0 || stats.ask_count > 0)) return true
      } catch {}
    }
  }
  return false
}

// the ask points at the asker's OWN earlier chat line ("rate my joke", "translate what i
// said", "did u see my take"). speech nouns only — "my build"/"my points"/"my name" are the
// board, the standings and the memo, each with its own section.
export const OWN_LINES_RE = /\b(?:my (?:(?:last|previous|earlier|own|first|new|other) )?(?:jokes?|puns?|msgs?|messages?|(?:hot )?takes?|bits?|lines?|comments?|posts?|(?:copy)?pastas?|theor(?:y|ies)|stor(?:y|ies)|poems?|haikus?|rhymes?|roasts?|predictions?|ideas?|opinions?|point|arguments?|rants?|memes?|repl(?:y|ies)|guess|questions?|wordplay|one.?liner)|what i (?:just )?(?:said|typed|wrote|posted|sent)|(?:joke|pun|thing|one|line|take) (?:that )?i (?:just )?(?:made|said|typed|wrote|posted|sent))\b/i

export const REMEMBER_RE = /\b(remember|call me|my name is|i('m| am) (a |an |the |from )|know that i|i go by|refer to me|don'?t forget)\b/i

// a reply to the bot's own line that is a human aside, not an ask: reactions ("lol",
// "true"), thanks ("ty"), bare yes/no, a single letter ("w"/"l"), emote-shaped tokens,
// punctuation. silence beats a forced AI line under every "KEKW". a yes/no WITH a tail
// ("yes but why") is an ask and routes.
const YES_NO = /^(yes|no|yup|nope|sure|yessir|nah|ya|yea+h?|correct|wrong|exactly|right|ok+|okay|alright)!*$/i
export function isThrowawayReply(text: string): boolean {
  const t = text.trim()
  if (!t) return true
  if (isLowValue(t) || isNoise(t)) return true
  if (/^\p{L}$/u.test(t)) return true
  if (YES_NO.test(t) || GRATITUDE.test(t)) return true
  return false
}

export function isNoise(text: string): boolean {
  const stripped = text.replace(/^!\w+\s*/, '').trim()
  if (!stripped) return true
  if (/^\S+$/.test(stripped) && (/^[A-Z][a-z]+[A-Z]/.test(stripped) || /^[A-Z_]{3,}$/.test(stripped))) return true
  return false
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`
const HOLIDAYS: [RegExp, number, number][] = [
  [/\bchristmas eve\b/, 12, 24], [/\b(?:christmas|xmas)(?: day)?\b/, 12, 25], [/\bnew year'?s eve\b/, 12, 31],
  [/\bnew year'?s(?: day)?\b/, 1, 1], [/\bhalloween\b/, 10, 31], [/\bvalentine'?s(?: day)?\b/, 2, 14],
]
// a day is only a chat-history ask next to a chat word: "may 10" alone could be anything
export const DAY_TOPIC = /\b(?:miss(?:ed)?|chat|chatters?|people|everyone|anyone|logs?|said|saying|say|talk(?:ing|ed)?|happen(?:ed|ing)?|stream(?:ed)?|messages?|spam(?:med|ming)?)\b/

/**
 * one specific UTC day an ask is about ("what was chat saying on may 10", "what happened in
 * chat last christmas", "2026-05-10 logs"), as YYYY-MM-DD. a date without a year is its most
 * recent past occurrence; a future date is not history and returns null.
 */
export function parseChatDay(query: string, now = new Date()): string | null {
  const q = query.toLowerCase()
  if (!DAY_TOPIC.test(q)) return null
  let y: number | null = null
  let m = 0
  let d = 0
  const iso = /\b(20\d\d)-(\d\d)-(\d\d)\b/.exec(q)
  const md = new RegExp(String.raw`\b${MONTH}\.? (\d{1,2})(?:st|nd|rd|th)?\b(?:,? (20\d\d))?`).exec(q)
  const dm = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)? (?:of )?${MONTH}\b(?:,? (20\d\d))?`).exec(q)
  if (iso) { y = +iso[1]; m = +iso[2]; d = +iso[3] }
  else if (md) { m = MONTHS.indexOf(md[1].slice(0, 3)) + 1; d = +md[2]; y = md[3] ? +md[3] : null }
  else if (dm) { m = MONTHS.indexOf(dm[2].slice(0, 3)) + 1; d = +dm[1]; y = dm[3] ? +dm[3] : null }
  else {
    const h = HOLIDAYS.find(([re]) => re.test(q))
    if (!h) return null
    m = h[1]; d = h[2]
  }
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  if (y === null) {
    y = now.getUTCFullYear()
    if (Date.UTC(y, m - 1, d) > today) y--
  }
  const t = Date.UTC(y, m - 1, d)
  const day = new Date(t)
  if (day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d || t > today) return null // feb 30, or the future
  return day.toISOString().slice(0, 10)
}

export function parseChatTimeWindow(query: string): { sinceExpr: string | null; label: string } | null {
  const q = query.toLowerCase()
  if (/\ball\s*time\b/.test(q)) return { sinceExpr: null, label: "All-time" }
  if (/\bto(day|night)\b|\bthis\s*stream\b|\bstream\b|\bchatter/.test(q)) return { sinceExpr: '-0 days', label: "Today's" }
  if (/\byesterday\b/.test(q)) return { sinceExpr: '-1 days', label: "Yesterday's" }
  if (/\bthis\s*week\b/.test(q)) return { sinceExpr: '-7 days', label: "This week's" }
  if (/\bthis\s*month\b/.test(q)) return { sinceExpr: '-30 days', label: "This month's" }
  const lastMatch = q.match(/\blast\s+(\d+)\s*(day|week|month)s?\b/)
  if (lastMatch) {
    const n = parseInt(lastMatch[1])
    const unit = lastMatch[2]
    const days = unit === 'week' ? n * 7 : unit === 'month' ? n * 30 : n
    return { sinceExpr: `-${days} days`, label: `Last ${n} ${unit}${n > 1 ? 's' : ''}'` }
  }
  if (/\bthis\s*year\b/.test(q)) {
    const now = new Date()
    const days = Math.floor((now.getTime() - Date.UTC(now.getUTCFullYear(), 0, 1)) / 86_400_000)
    return { sinceExpr: `-${days} days`, label: "This year's" }
  }
  // "last week" / "last month" / "a month ago" with no number
  if (/\b(?:last|a)\s*year(?:\s*ago)?\b/.test(q)) return { sinceExpr: '-365 days', label: "Last year's" }
  if (/\blast\s*month\b|\ba\s*month\s*ago\b/.test(q)) return { sinceExpr: '-30 days', label: "Last month's" }
  if (/\blast\s*week\b|\ba\s*week\s*ago\b/.test(q)) return { sinceExpr: '-7 days', label: "Last week's" }
  if (/\bpast\s*week\b/.test(q)) return { sinceExpr: '-7 days', label: "Past week's" }
  if (/\bpast\s*month\b/.test(q)) return { sinceExpr: '-30 days', label: "Past month's" }
  if (/\bchat\s*(log|history)?\b/.test(q)) return { sinceExpr: '-0 days', label: "Today's" }
  return null
}
