// the chat question a bare "!b" was pointed at, wrapped for the model and read back out, so the
// lookup gate judges the question and not our wrapping (live 2026-12-25: "what is skydive").
const HEAD = 'unanswered chat question from '
export const BARE_B_TAIL = '. dont react to "!b" itself.'

export const wrapBareQuestion = (style: string, user: string, text: string): string =>
  `${style} — ${HEAD}${user}: "${text}"${BARE_B_TAIL}`

/** the question; '' for a bare "!b" with no question in it; null when the ask isn't a bare "!b" */
export function bareQuestion(query: string): string | null {
  if (!query.endsWith(BARE_B_TAIL.slice(2))) return null
  return new RegExp(`${HEAD}\\S+: "(.+)"\\. dont react`).exec(query)?.[1] ?? ''
}
