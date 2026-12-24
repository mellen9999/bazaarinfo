import { beforeEach, describe, expect, it } from 'bun:test'
import { bazaarLive, bazaarTopics, resetBazaarLive } from './bazaar-live'

const enc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const post = (title: string, date: string, html: string) => `<item><title>${title}</title><pubDate>${date}</pubDate><description>${enc(html)}</description></item>`
const FEED = `<rss>${post('Patch 21.0', 'Mon, 21 Dec 2026 16:40:08 +0000', '<ul><li>You can now rent heroes for 3 runs each!</li><li>Tooltips on mobile</li></ul>')}${post('Patch 20.3', 'Tue, 01 Dec 2026 17:30:06 +0000', "<p>Here's what to expect:</p><ul><li>Season 21 Rollover</li></ul>")}${post('Mobile Announcement', 'Thu, 15 Oct 2026 17:18:15 +0000', '<p>Targeting iOS and Android by the end of October.</p><p>New players can play with Vanessa for free.</p>')}</rss>`

/** steam and the phone stores as they answered on 2026-12-24. `down` lists hosts that fail */
function world(down: string[] = [], dlcPrice: number | null = 2999) {
  return (async (url: string) => {
    const u = String(url)
    if (down.some((d) => u.includes(d))) return new Response('', { status: 503 })
    const json = (b: unknown) => new Response(JSON.stringify(b))
    if (u.includes('/feeds/news/')) return new Response(FEED)
    if (u.includes('GetNumberOfCurrentPlayers')) return json({ response: { player_count: 3141 } })
    if (u.includes('appids=1617400')) return json({ 1617400: { success: true, data: { is_free: true, dlc: [5530900], platforms: { windows: true, mac: true, linux: false } } } })
    if (u.includes('appids=5530900')) return json({ 5530900: { success: true, data: { name: 'Upgrade The Bazaar', short_description: 'seven heroes', ...(dlcPrice === null ? {} : { price_overview: { currency: 'USD', initial: 2999, final: dlcPrice } }) } } })
    if (u.includes('itunes')) return json({ results: [{ sellerUrl: 'https://www.playthebazaar.com/', releaseDate: '2026-11-24T08:00:00Z', price: 0 }] })
    if (u.includes('play.google')) return new Response('<script type="application/ld+json">{"author":{"url":"https://playthebazaar.com/"},"offers":[{"price":"0"}]}</script>')
    return new Response('', { status: 404 })
  }) as unknown as typeof fetch
}
beforeEach(resetBazaarLive)

describe('bazaarLive', () => {
  it('price: free, and what the upgrade costs today', async () => {
    const r = await bazaarLive('how much is the bazaar', null, world())
    expect(r?.text).toContain('free to download and start, runs on Windows and Mac, not on Linux')
    expect(r?.text).toContain('"Upgrade The Bazaar": $29.99, not on sale')
    expect(r?.plain).toBe('The Bazaar is free on Steam, and Upgrade The Bazaar is a one-time $29.99')
    resetBazaarLive()
    expect((await bazaarLive('is the bazaar on sale', null, world([], 1999)))?.text).toContain('$19.99, on sale from $29.99')
  })
  it('mobile comes from the phone stores, not from the old announcement', async () => {
    const r = await bazaarLive('is the bazaar on mobile', null, world())
    expect(r?.text).toContain('Phones: out now, on the iPhone and iPad App Store since Nov 24, 2026 (free download) and on Google Play for Android (free download)')
    resetBazaarLive()
    expect((await bazaarLive('is the bazaar on mobile', null, world(['itunes', 'play.google'])))?.name).toBe('bazaarNote')
  })
  it('dead game asks get the player count', async () => {
    expect((await bazaarLive('is the bazaar dead', null, world()))?.plain).toBe('3,141 people are playing The Bazaar on Steam right now (Steam only, phones are not counted)')
  })
  it('no price without the store: the ask goes to web search', async () => {
    expect(await bazaarLive('how much is the bazaar', null, world(['store.steampowered.com/api']))).toBeNull()
    expect(await bazaarLive('how much is the bazaar', null, world([], null))).toBeNull()
    expect(await bazaarLive('will bazaar come to switch', null, world(['steampowered']))).toBeNull()
  })
  it('an unannounced hero is said to be unannounced; a word nobody wrote about goes to web search', async () => {
    expect((await bazaarLive('when is the next bazaar hero', null, world()))?.text).toContain('not announced there')
    expect((await bazaarLive('when is the next bazaar season', null, world()))?.text).toContain('Season 21 Rollover (listed there as coming in the next patch, not out that day)')
    expect((await bazaarLive('can you rent heroes in the bazaar', null, world()))?.text).toContain('what renting costs is not stated')
    const r = await bazaarLive('will the bazaar come to switch', null, world())
    expect([r?.name, r?.text.includes('on Google Play')]).toEqual(['bazaarNote', true])
  })
  it('only asks about the bazaar as a product', () => {
    for (const q of ['is the bazaar free', 'is mak free', 'when is the next hero', 'is this game dead', 'when does the new season start', 'does bazaar have achievements']) expect([q, bazaarTopics(q).length > 0]).toEqual([q, true])
    for (const q of ['how much is stardew valley', 'is poe2 free', 'what does mak do', 'when is the next season of severance', 'whats good on dooley', 'is minecraft dead', 'the bazaar is fun', 'how much damage does fang do']) expect([q, bazaarTopics(q).length]).toEqual([q, 0])
    // on another game's stream "next season" is that game's
    expect(bazaarTopics('when is the next season', 'Path of Exile 2')).toEqual([])
  })
})
