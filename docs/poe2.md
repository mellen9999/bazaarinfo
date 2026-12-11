# path of exile 2 dossier

researched + wired 2026-12-11 (patch 1.0.0, launch day). kripp (nl_kripp, a famous PoE streamer) plays it, so chat asks constantly.
the model's memory of PoE2 is early-access vintage: 1.0 is newer than it is. real data goes in the prompt; memory never answers a PoE2 fact.

## what is verified (steam news feed app 2694490 + poe2wiki `versions` table)

- developer/publisher: Grinding Gear Games
- early access: 2024-12-06 (wiki version 0.1.0; steam release date "Dec 6, 2024")
- 1.0 full release: 2026-12-11, 11am PST (= 19:00 UTC), launching free-to-play (GGG's own post: "launching as a free-to-play game tomorrow")
- 1.0 headline content (official cinematic post): conclusion of the campaign, two new playable classes, three rival factions to pledge to, castle sieges across the Atlas
- challenge league: named in the steam news + poe.ninja's league index. NEVER hardcode it — GGG renames it every season

that is exactly what the `KNOWLEDGE` line in `ai-query.ts` says (prefix `PoE2:`). nothing else is asserted from memory.

## modules

| file | job |
| --- | --- |
| `poe2-wiki.ts` | poe2wiki cargo fetch → trimmed cards. pure `cleanWikiText` + `extract*`, sequential polite fetch pipeline |
| `poe2.ts` | disk cache, 6h refresh + startup warm, name matching, `poe2Context`, category/query routing |
| `poe2-prices.ts` | poe.ninja league pick + market pull, formatting, 15 min TTL, empty-league handling |
| `ai-search-gate.ts` | `isLiveOtherAsk`, live signal in `searchEligible`/`searchHint`, poe2 section names |
| `ai-build.ts` | ownership, bazaar data dropped when poe2 owns the ask, never-evict sections `poe2` + `poe2Prices` |
| `commands.ts` | whole-query exact name → deterministic card (no AI call) |

## sources

### 1. poe2wiki cargo API (entities)

`https://www.poe2wiki.net/w/api.php?action=cargoquery&format=json&tables=…&fields=…&where=…&order_by=…&limit=500&offset=N`

keyless, current (has the 1.0.0 `versions` row). UA `bazaarinfo-bot`, sequential, 350 ms between requests, ~12 requests / ~4 s per full refresh.

| table | used for | notes |
| --- | --- | --- |
| `items` | uniques (`rarity="Unique"`), currency (`class IN ("Currency Item","Omen")`) | filter `is_in_game=1 AND removal_version IS NULL`. fields `explicit_stat_text`, `implicit_stat_text`, `base_item`, `required_level`, `flavour_text`, `description` |
| `items` ⨝ `skill_gems` (`items._pageID=skill_gems._pageID`) | skill / support / meta gems (`class` = Skill Gem / Support Gem / Meta Skill Gem) | `gem_tags`, `gem_description`, `gem_tier`, `primary_attribute` |
| `passive_skills` | keystones, ascendancy notables, ascendancy + class cards | `is_keystone`, `is_notable`, `ascendancy_class`, `stat_text`, `id` |
| `versions` | patch number in the context line | newest row with `release_date <= today` (a future-dated announced patch is not current) |

counts on 1.0.0 launch day: 466 uniques, 385 skill gems, 487 support gems, 23 meta gems, 100 keystones, 208 ascendancy notables, 23 ascendancies, 8 classes, 283 currency items.

### 2. poe.ninja economy (prices)

- leagues: `https://poe.ninja/poe2/api/data/index-state` → `economyLeagues[]` (`name, hardcore, isPrivate, indexed`). pick = first non-hardcore, non-private, non-SSF league that is not Standard / Early Access. `indexed` is NOT required (launch day: the league is listed and indexed but its market is empty)
- prices: `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=<name>&type=<Type>` → `{core:{rates:{exalted,chaos},primary:"divine"}, lines:[{id,primaryValue}], items:[{id,name}]}`. `primaryValue` is in divines; `rates` is "how many of X per 1 divine". verified: `primaryValue(exalted) == 1/rates.exalted`
- `type` values that answer with data (probed on the last finished league): Currency, Fragments, Runes, Essences, Ritual, Expedition, Delirium, Breach, Abyss, UncutGems, LineageSupportGems, SoulCores, Idols. Omens, Ultimatum, Talismans, Waystones, Tablets and unknown types answer `200` with empty arrays (never a 404), so an empty type is just skipped
- empty league (pre-launch, or an unknown name) → `lines: []`, `rates: {}`, `primary: "chaos"`. no prices section, never a guess
- Currency is fetched first and published immediately (a cold ask awaits only that page); the other types stream in behind it

### 3. poe.ninja builds ("most played ascendancies") — SKIPPED

the builds app (`poe.ninja/poe2/builds/<league>`) is an astro page whose data comes from versioned snapshot endpoints, not a keyless JSON endpoint. guessed `/poe2/api/builds/...` and `/poe2/api/data/build*` paths all 404. skipped after the probe budget, not wired. revisit if poe.ninja documents it.

## field notes + gotchas

- **cargo returns multi-word field names with spaces** (`"explicit stat text"`, `"gem tags"`), not underscores. `get()` takes either.
- **wiki text is wikitext + entity-escaped html**: `[[Link|Label]]`, `[[Rare]]`, `&lt;br&gt;`, `''italics''`, and for random-modifier jewels a whole `<table>` with `<hr>` rows. `cleanWikiText` reduces all of it to one plain line (see tests for each shape). `<2 random radius jewel modifiers>` is the game's own placeholder, kept as words.
- **untrusted input**: wiki text lands inside an LLM prompt. it is stripped of every tag, newline, control and zero-width character, and capped (mods 330 chars, gems 260, lore 90). the context header tells the model it is data.
- **ascendancy display names are not in `ascendancy_classes`** (that table only has internal ids like `Druid1`). the passives carry both: id `AscendancySorceress1Notable3` → class Sorceress; `ascendancy_class` = "Stormweaver". `AltWitch1` (Abyssal Lich) is a Witch ascendancy too. `[DNT-UNUSED] …` rows are cut content, skipped.
- **gems are listed once per `skill_gems` row**: Spark appears as tier 1 (the real gem) and tier 0 (the trigger-granted copy). one card per name, highest tier wins.
- support gems are named `Mark for Death II` — chat says "mark for death", so the I/II/III suffix is optional when matching.
- `_pageID` can be used in `order_by` but NOT in `fields` (MWException). paging needs a stable `order_by` (`_pageID,name`).
- uniques are 480 rows — one page short of cargo's 500 limit, so pagination is mandatory, not optional.
- **the wiki lags brand-new content** by hours to days. at launch the Assassin ascendancy named in GGG's news is not in the wiki yet (verified: 23 ascendancies, none is Assassin). therefore: the context says "absent is not nonexistent", and an ask with no matched card gets NO poe2 section so it stays eligible for web search.
- `poe.ninja` `items[]` names the id (`alch` → "Orb of Alchemy"); chat says "alch", "div", "ex", "exalt" — aliases live in `poe2-prices.ts`.

## behaviour

- **poe2-shaped** = names poe2 / poe 2 / path of exile 2, or an entity only PoE2 has (stormweaver, infernalist, blood mage, huntress, …). bare "poe" is NOT poe2 (it is PoE1 as often). ordinary-english and cross-game names (invoker=dota, amazon=d2, titan, lich, oracle, deadeye, pathfinder) are deliberately not claim-strong.
- **live category** "Path of Exile 2" (`isPoe2Category`; plain "Path of Exile" is not it) makes every ask poe2-shaped too.
- **ownership** (`ai-build.ts`): poe2 owns the ask unless it names the bazaar / hearthstone / guildrun, or (live only) a real Bazaar entity matched and poe2 matched nothing. when it owns, the Bazaar entities, glossary, hero roster and non-Kripp/PoE2 knowledge lines are dropped BEFORE the prompt is built.
- names that are also english words (rage, spark, grace, chaos…) only match when the ask has intent (a question word or a type noun: gem, unique, build, …).
- **sections**: `poe2` (cards, capped 1500 chars) + `poe2Prices` (only on an econ ask with a non-empty market), both at the never-evict tier next to guildrun. a matched section sets `hasGameData`.
- **search gate**: `poe2`/`poe2Prices` ground an other-game ask — except on meta asks ("is it good", "best build", "what to farm"): a card says what a thing is, not whether it is good, and the wiki has no meta. a live-category ask that never names the game now gets the firm other-game hint (`isLiveOtherAsk`).
- **deterministic**: a whole-query exact name while poe2 is named/live answers from the card with no AI call (`!b headhunter`). a shared keyword never answers with the Bazaar glossary on a named poe2 ask; on a live poe2 stream it answers labeled `in the bazaar:`.
- **refresh**: startup warm + hourly tick gated by a 6h card TTL (launch week moves faster than daily); prices lazy on econ asks, 15 min TTL, retry after 60 s on failure; prices older than 6 h are dropped rather than printed. disk cache `cache/poe2.json` (git-ignored), written atomically. a failed refresh serves the stale cache and logs loudly; a part (uniques / gems / passives / currency) that fails keeps its previous cards.

## not done / ideas

- general passive-tree notables (the ~hundreds outside ascendancies), monsters, bosses, areas, quests, atlas passives — in the wiki, not carded.
- builds/meta ("most played ascendancy") — no keyless source found; web search covers meta asks.
- a keyword/mechanic glossary like guildrun's (ignite, freeze, spirit, …) — the wiki has no keyword table; write one by hand from the in-game text if chat leans on it.
