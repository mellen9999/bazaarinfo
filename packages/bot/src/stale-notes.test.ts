// built-in notes are read by nobody until they are wrong: the prompt said the bazaar costs $20 for
// two months after it went free. nothing that moves may be written down; it is looked up at ask time.
import { beforeAll, expect, it } from 'bun:test'
import { buildSystemPrompt } from './ai-prompt'
import { KNOWLEDGE } from './ai-query'
import { loadStore } from './store'

const MOVES: [string, RegExp][] = [
  ['a price', /[$€£]\s?\d|\b\d+(?:\.\d\d)? ?(?:usd|dollars|bucks)\b/i],
  ['free or paid', /\b(?:free[- ]to[- ]play|f2p\b(?! legend)|paid dlc|dlc hero|base hero)\b/i],
  ['who is on top now', /(?<!been |was |rank |Emajor )#1 (?:most|HS|BG|Arena|Bazaar)|\btop (?:english )?\w+ streamer\b/i],
  ['what someone does now', /\bnow (?:plays|streams|a|an|TFT|on|at)\b|\bcurrently\b/i],
  ['an audience size', /\b(?:~|about )?\d[\d,.]*k? (?:avg |average )?(?:viewers|followers|subs|players)\b/i],
  ['an open question', /\bno eta\b|\bnot (?:yet )?(?:announced|released)\b|\bisn'?t out\b|\baren'?t in the item database\b|\bnewest hero\b/i],
]
beforeAll(async () => { await loadStore() })

it('no built-in note states something that goes out of date', () => {
  const bad = KNOWLEDGE.flatMap(([, note]) => MOVES.flatMap(([what, re]) => { const m = re.exec(note.replace(/^Kripp HS: .*?Voted #1 most influential/, '')); return m ? [`${what}: "${m[0]}" in ${note.slice(0, 40)}`] : [] }))
  expect(bad).toEqual([])
})
it('the prompt neither', () => {
  const game = buildSystemPrompt().split('\n').filter((l) => /^(?:You are|GAME)/.test(l)).join('\n')
  expect(MOVES.flatMap(([what, re]) => (re.test(game) ? [what] : []))).toEqual([])
})
