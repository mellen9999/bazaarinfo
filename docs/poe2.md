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
| `poe2-wiki.ts` | poe2wiki cargo fetch → trimmed cards. pure `cleanWikiText` + `extract*`, sequential polite fetch pipeline; RePoE keyword glossary (`extractKeywords`, `fetchPoe2Keywords`) |
| `poe2.ts` | disk cache, 6h refresh + startup warm (wiki and keywords on separate clocks), name matching, `poe2Context`, category/query routing, keyword lookup |
| `poe2-trivia.ts` | six deterministic trivia generators off the card cache (see trivia below) |
| `poe2-prices.ts` | poe.ninja league pick + market pull, formatting, 15 min TTL, empty-league handling |
| `poe2-patch.ts` | GGG patch notes: community-API fetch, rich-text doc → one line per bullet, entity/term matching, `poe2PatchSection`, 1h TTL |
| `ai-search-gate.ts` | `SEARCH_DOMAINS.poe2` (owned asks search only poe2 sources, max_uses 2 — no reddit: it 400s the request; no pathofexile.com: poe1 bleeds in), `isLiveOtherAsk`, live signal in `searchEligible`/`searchHint`, poe2 section names (`poe2`, `poe2Prices`, `poe2Patch`) |
| `ai-build.ts` | ownership, bazaar data dropped when poe2 owns the ask, never-evict sections `poe2Patch` + `poe2` + `poe2Prices` |
| `commands.ts` | whole-query exact name → deterministic card (no AI call); a bare keyword ("!b ignite", "what is freeze") answers from the game glossary before the bazaar one |
| `trivia.ts` / `commands-trivia.ts` | poe2 generators registered as types 36-41, 0.8 mix while the live game is poe2, `!trivia poe2` / `poe 2` / `path of exile 2` |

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

### 2. RePoE keyword glossary (mechanics)

`https://repoe-fork.github.io/poe2/keywords.min.json` — keyless, one ~240 KB file, `{ key: { term, definition } }`. fetched alongside the wiki pull but on its OWN clock and fail-soft independently: a keyword failure keeps the previous keyword cards and never blocks the wiki cards, and the reverse (cache fields `kwFetchedAt` / `kwVersion`).

- 1030 entries, 769 with text; 723 cards after cleaning. card kind `keyword`: `n` = term, `x` = definition.
- markup is `[Ailments|Ailment]` (label after the bar), `[Cold]` (the word), `\r\n` paragraph breaks. `cleanKeywordText` reduces to the label text, collapses whitespace, and keeps WHOLE sentences up to 300 chars (a definition cut mid-sentence reads broken in chat).
- **dropped**: the 33 rune items whose "definition" is raw item markup (`<<ExpedRuneAdaptive>><rgb(..)>{..}`), and any term two entries share with different text (`Arcane Surge` = buff and gem) — an ambiguous definition printed confidently is worse than none.
- **version label**: the index page `https://repoe-fork.github.io/poe2/` has `<title>RePoE - PoE2 version X</title>`; that is the only cheap honest label. **it lags the game**: it said `0.5.5.10` on 1.0.0 launch day (the wiki said 1.0.0), so definitions can predate 1.0 balance changes. the prompt header says `glossary (RePoE 0.5.5.10, can lag the patch)`; the one-line chat answer (`Ignite (poe2): <definition>`) carries no label. if the version is missing the label is just `RePoE`.
- **matching**: keyword names are plain english ("Stun", "Spirit", "Attacks", "Armour"), so they only ever match when poe2 already owns the ask AND it has intent, and an exact term beats a substring: `what is ignite` / `how does freeze work` / `ignite` = the term (definitional wrappers stripped). inside a longer question only a multi-word term ("Armour Break") or a short CORE_TERMS mechanic (ignite, freeze, shock, chill, stun, poison, spirit, …) grounds it, at most one, behind the entity cards. a keyword outranks a same-named gem on a bare name: `!b freeze` is the mechanic, not the Freeze support gem.
- **ownership vs the bazaar glossary** (`commands.ts`): while poe2 is live or named (and the ask does not say "bazaar") the poe2 keyword answers BEFORE the bazaar glossary — `!b freeze` on a poe2 stream is the game's Freeze, not "in the bazaar: …". on a bazaar stream, or with no poe2 signal, poe2 keywords never claim the ask.

### 3. poe.ninja economy (prices)

- leagues: `https://poe.ninja/poe2/api/data/index-state` → `economyLeagues[]` (`name, hardcore, isPrivate, indexed`). pick = first non-hardcore, non-private, non-SSF league that is not Standard / Early Access. `indexed` is NOT required (launch day: the league is listed and indexed but its market is empty)
- prices: `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=<name>&type=<Type>` → `{core:{rates:{exalted,chaos},primary:"divine"}, lines:[{id,primaryValue}], items:[{id,name}]}`. `primaryValue` is in divines; `rates` is "how many of X per 1 divine". verified: `primaryValue(exalted) == 1/rates.exalted`
- `type` values that answer with data (probed on the last finished league): Currency, Fragments, Runes, Essences, Ritual, Expedition, Delirium, Breach, Abyss, UncutGems, LineageSupportGems, SoulCores, Idols. Omens, Ultimatum, Talismans, Waystones, Tablets and unknown types answer `200` with empty arrays (never a 404), so an empty type is just skipped
- empty league (pre-launch, or an unknown name) → `lines: []`, `rates: {}`, `primary: "chaos"`. no prices section, never a guess
- Currency is fetched first and published immediately (a cold ask awaits only that page); the other types stream in behind it

### 4. GGG patch notes (`pathofexile2.com` community API)

`https://pathofexile2.com/internal-api/community/posts?limit=5&offset=0&sort=new&tags%5B%5D=patch-notes`

keyless JSON, no cookie needed (it sets a `POESESSID` we ignore), UA `bazaarinfo-bot`. one request per refresh, ~0.5 MB of JSON while only the 1.0.0 post exists. found 2026-12-11 by reading the site's own JS bundle (not guessed): the SPA's `posts` store calls `/internal-api/community/posts` (list) and `/internal-api/community/posts/<id>` (one post); `/internal-api/content.json` is only the content manifest and has no posts. the forum's 1.0.0 thread (`pathofexile.com/forum/view-thread/4023062`) is a one-line stub pointing at `pathofexile2.com/community/post/683` and says all PoE2 patch notes live there "going forward".

response: `{data:[{id, title, createTime, locale, type:"patch_notes", tags:[{id:"patch-notes"}], content:{type:"doc",content:[…]}}], meta:{pagination}}`. `content` is a rich-text document tree: `heading{attrs.level}`, `paragraph`, `bulletList > listItem > (paragraph, bulletList…)`, `spoiler`, `image`, text nodes with `bold`/`italic`/`link` marks. the 1.0.0 post is ~2000 bullets, ~250 KB of text.

- `tags[]=patch-notes` (array form, `%5B%5D`) is required — `tags=patch-notes` answers 400 "Expected an array value". the tag currently holds exactly one post (683, "Content Update 1.0.0 — Path of Exile 2: Full Release", `createTime` 2026-12-08). the `announcement` tag is news/drops, not notes.
- GGG edits the 1.0.0 post in place: an "Updated Patch Notes" section at the bottom holds dated spoilers ("Updates for 8th December (NZT)") whose bullets are marked `(NEW)`. that is why the TTL is 1h.
- a `.json` suffix on the path (`posts.json`) answers 401; unknown `internal-api` paths that are not JSON routes answer the SPA's HTML shell with 200. check the content-type.
- the old forum (`pathofexile.com/forum/view-forum/2212`, threads `view-thread/<id>`) is server-rendered HTML with the notes inline (verified on `0.5.5h Patch Notes`) — a valid source for the 0.5.x history, but it stopped at 1.0.0 (the 1.0.0 thread is the redirect). not used.

flattening (`docToLines`): one line per bullet or paragraph; each remembers the headings above it (`h`, " > "-joined, the post title excluded) and, for a nested bullet, its parent bullet (`p`, capped 100). a short paragraph before a list or a spoiler is a label, not a line ("Updates for 8th December (NZT)", "Gemling Legionnaire" inside a spoiler become part of the path). text is stripped of control and zero-width characters, `<`/`>` become look-alikes, each line capped 400. a post is capped at 6000 lines, 5 posts kept, newest first, English only.

matching (`poe2PatchSection`):
- runs only on a change ask (`isPoe2PatchIntent`: nerf/buff/change/patch/notes/rework/hotfix/update/adjust/balance/what's new/1.0).
- terms = the poe2 cards already matched in the query (ambient names like "spark" count, a change ask is an ask) + the query's other distinctive words (stop words, framing words like "changed/ascendancy/skill", numbers dropped). `Mark for Death II` matches as "mark for death".
- whole-word, possessive-insensitive (`Lich's` = `lich`), NOT plural-insensitive (`Spark` is not `Sparks`/`Sparkling`).
- a term landing on >160 lines is noise and ignored (`damage`, `life`); ≤25 lines weighs 3, ≤70 weighs 2, ≤160 weighs 1. a recognised card name ×1.25.
- **a section needs a strong term** (weight 3). a matched card name qualifies on that alone; a loose query word must also be a subject in the notes — a line that opens with it ("Parry: …") or a heading ending in it — and structure/opinion words ("act", "boss", "good", "build"…) are never terms. only lines that hit a strong term are eligible; weak terms just add score. this is what makes "was the act 5 boss nerfed" match nothing (the section closes the search gate, so a loose match must not exist). cost: a loose word the notes only mention mid-sentence, with no card, gets no section and falls to web search.
- score: text hit +w, line starts with the name +0.5w, under a heading whose tail is the name +1.5w ("Abyssal Lich" is about lich; "Witch Hunter" is not about witch). ties: newest post, top-level before nested, document order.
- output: `PoE2 patch notes (GGG; 1.0.0 posted 2026-12-08): …` then `[heading > heading] parent » line | line` groups, best group first, ≤1200 chars, lines ≤220 (the window moves to the match when it sits past the cap). no match → '' (no section, web search stays open).
- the date is the POST date (1.0.0 was posted 3 days before launch); in-post update dates ride in the line's path.

### 5. poe.ninja builds ("most played ascendancies") — SKIPPED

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
- **sections**: `poe2Patch` (a change ask that matched notes lines, ≤1200 chars) + `poe2` (cards, capped 1500 chars) + `poe2Prices` (only on an econ ask with a non-empty market), all at the never-evict tier next to guildrun, the patch lines first. a matched section sets `hasGameData`.
- **search gate**: `poe2Patch` grounds "was X nerfed"/"what changed for X" outright (a matched line IS the answer), so nerf/buff words do not reopen the search for it — only a real opinion ask ("is X good after the nerf", "best build…") does. `poe2`/`poe2Prices` ground an other-game ask — except on meta asks ("is it good", "best build", "what to farm"): a card says what a thing is, not whether it is good, and the wiki has no meta. a live-category ask that never names the game now gets the firm other-game hint (`isLiveOtherAsk`).
- **deterministic**: a whole-query exact name while poe2 is named/live answers from the card with no AI call (`!b headhunter`). a shared keyword never answers with the Bazaar glossary on a named poe2 ask; on a live poe2 stream it answers labeled `in the bazaar:`.
- **refresh**: `refreshPoe2IfNeeded` also kicks the patch refresh (own 1h TTL, 5 min retry after a failure; an answer with no readable posts keeps the previous cache). disk cache `cache/poe2-patch.json` (git-ignored, atomic write). startup warm + hourly tick gated by a 6h card TTL (launch week moves faster than daily); prices lazy on econ asks, 15 min TTL, retry after 60 s on failure; prices older than 6 h are dropped rather than printed. disk cache `cache/poe2.json` (git-ignored), written atomically. a failed refresh serves the stale cache and logs loudly; a part (uniques / gems / passives / currency) that fails keeps its previous cards.

## trivia

a bare `!trivia` during a PoE2 stream used to quiz the Bazaar (same failure hs-trivia / gr-trivia fixed for their games). `poe2-trivia.ts` reads straight off the card cache — deterministic, nothing to fact-check. six generators, type ids 36-41:

| generator | asks | notes |
| --- | --- | --- |
| base | unique → base type | many uniques share a base: fine as the answer, the question names one unique. a unique name shared by two cards is dropped |
| flavour | flavour text → unique | whole lines only (the card cap ends truncated lore in `…` — never quizzed), identical lore on two uniques dropped, lore that names the unique dropped |
| ascendancy | ascendancy → class | an ascendancy listed under two classes dropped. only ~23 questions, so it repeats first |
| gem | skill/meta gem description → gem | identical descriptions dropped; support gems excluded (generic blurbs) |
| keystone | keystone text → keystone | most keystone texts name themselves and are dropped by the leak guard |
| currency | description → currency | identical text, vendor boilerplate, and stitched crafting-bench text (`;`/`:`) dropped |

- the free-win guard (`guard()`) wraps every generator exactly like gr-trivia: answer (or any accepted spelling) visible in the question → null. `leaksName` also catches stems ("burning" names "Burn").
- no card for a kind → that generator returns null and startTrivia re-rolls. `poe2TriviaReady()` = ≥20 uniques or ≥20 gems. a half-empty cache (say the gem part failed) lowers the poe2 share of a live round because failed generators re-roll into bazaar ones.
- routing is exactly guildrun's: 0.8 mix while `isPoe2Category(liveGame)` (injected `liveGameFor`, never an ai-cache import), explicit `!trivia poe2|poe 2|poe ii|path of exile 2|path of exile ii`. a bazaar / plain "Path of Exile" stream never gets poe2 rounds.
- answers go through the shared `norm()` + accept list; each answer also accepts its apostrophe-less spelling.

## not done / ideas

- patch notes: a change ask with no entity and no distinctive word ("what's new in 1.0", "poe2 1.0 patch notes") gets no section on purpose (no headline summary yet) and falls to web search. ownership is unchanged, so "was spark nerfed in 1.0" with no game named only gets the section on a live poe2 stream or with a poe2-only name.
- patch notes: hotfix posts are unverified — only the 1.0.0 post exists on 2026-12-11. the code assumes later hotfixes are posted with the same `patch-notes` tag and document format (titles like "1.0.0b Hotfix 2" parse to a version). if GGG posts them elsewhere (comments, another tag) the section just keeps serving the 1.0.0 post.

- general passive-tree notables (the ~hundreds outside ascendancies), monsters, bosses, areas, quests, atlas passives — in the wiki, not carded.
- builds/meta ("most played ascendancy") — no keyless source found; web search covers meta asks.
- keyword glossary is the RePoE dump, which lags the patch (see §2). if chat catches a wrong 1.0 number, the fix is RePoE catching up, not a hand-edit.
- no notable → ascendancy trivia (the notables are in the cache; not asked for, easy to add).
