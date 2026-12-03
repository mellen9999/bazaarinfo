// every model the bot calls, in one place. `smart` writes chat replies, trivia, directives and
// dungeon archetypes; `fast` runs the cheap text jobs (summaries, memos, facts, channel voice,
// trivia side lenses); `vision` reads images (shirt colour off the cam, emote descriptions).
// AI_SMART_MODEL / AI_FAST_MODEL / AI_VISION_MODEL override any tier without a deploy — that
// is how a tier gets A/B'd or rolled back.
//
// 2026-11-19 A/B on real traffic: haiku 5.5 matched or beat 4.5 on memos and facts (no junk
// facts stored vs 2 in 8) at a tenth of the price, so it took the text jobs. sonnet 5.5 was
// more careful on facts but read as an assistant in chat (longer, capitalised, volunteered
// stream state and the clock), so chat stays on sonnet 5. haiku 5.5 misread a grey hoodie as
// black on cam thumbnails that 4.5 got right, so vision stays on 4.5.
export const SMART_MODEL = process.env.AI_SMART_MODEL || 'claude-sonnet-5'
export const FAST_MODEL = process.env.AI_FAST_MODEL || 'claude-haiku-5-5'
export const VISION_MODEL = process.env.AI_VISION_MODEL || 'claude-haiku-4-5-20251001'
// the emote glossary (emote-describe.ts) is written rarely and in small batches, and reading
// twitch culture off a name + a few chat lines IS the job — so it gets the strongest model.
export const EMOTE_MODEL = process.env.AI_EMOTE_MODEL || 'claude-opus-5-5'

// how the bot names itself: 'claude-sonnet-5-5' → 'claude sonnet 5.5'. derived, so an env
// override can never leave the prompt claiming the wrong model.
export function modelName(id: string): string {
  return id.replace(/-\d{8}$/, '').replace(/-(\d+)-(\d+)$/, '-$1.$2').replace(/-/g, ' ')
}

// thinking off, as request-body fields to spread — spelled the way each model accepts it.
// sonnet 5.5 rejects 'disabled' and takes 'between_tools' (no thinking except between tool
// calls — chat has one search at most). opus 5.5 and fable/mythos can't turn thinking off at
// all ('disabled' is a 400), so they get the lowest effort instead.
export type NoThinking =
  | { thinking: { type: 'disabled' | 'between_tools' } }
  | { output_config: { effort: 'low' } }

export function noThinking(model: string): NoThinking {
  if (/^claude-(opus-5-5|fable|mythos)/.test(model)) return { output_config: { effort: 'low' } }
  if (model.startsWith('claude-sonnet-5-5')) return { thinking: { type: 'between_tools' } }
  return { thinking: { type: 'disabled' } }
}
