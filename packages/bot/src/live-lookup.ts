// the free live sources for an ask about something that changes, best first. a hit is the answer
// as data and no paid search runs; null means none of them covers it (or could not be read) and
// the ask goes to web search.
import { bazaarLive } from './bazaar-live'
import { scoresLive } from './live-scores'
import { log } from './log'
import { ratesLive } from './rates'

export type LiveHit = {
  /** the prompt section's name. ai-search-gate.ts counts all but bazaarNote as the answer: that one is facts beside a search */
  name: 'bazaarLive' | 'bazaarNote' | 'rates' | 'scores'
  text: string
  /** the answer in plain words: ships when the model keeps stating something else */
  plain: string
  /** what "that" means in the next ask */
  subject: string
}

export async function freeLookup(query: string, game: string | null | undefined, f: typeof fetch = fetch): Promise<LiveHit | null> {
  for (const source of [() => bazaarLive(query, game, f), () => ratesLive(query, f), () => scoresLive(query, f)]) {
    try {
      const hit = await source()
      if (hit) return hit
    } catch (e) {
      log(`live: lookup failed: ${(e as Error).message}`)
    }
  }
  return null
}
