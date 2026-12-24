// a small stand-in for Steam's store, for tests: search by words, prices in cents, and no price
// on a free or unreleased title, the way the real one answers (checked against it 2026-12-24).
type Row = [id: number, name: string, initial: number | null, final: number | null, flags?: { free?: true; soon?: true; type?: string; tags?: string }]
const ROWS: Row[] = [
  [550, 'Left 4 Dead 2', 999, 199, { tags: 'l4d2' }], [1174581, 'Dying Light - Left 4 Dead 2 Weapon Pack', null, null, { tags: 'l4d2' }],
  [413150, 'Stardew Valley', 1499, 899], [440820, 'Stardew Valley Soundtrack', 499, 299],
  [427520, 'Factorio', 3500, 3500], [645390, 'Factorio: Space Age', 3500, 3500],
  [1245620, 'ELDEN RING', 5999, 3899], [2622380, 'ELDEN RING NIGHTREIGN', 3999, 2799],
  [250900, 'The Binding of Isaac: Rebirth', 1499, 494], [730, 'Counter-Strike 2', null, null, { free: true, tags: 'cs2' }],
  [3240220, 'Grand Theft Auto V Enhanced', 2999, 1499, { tags: 'gta 5' }], [1174180, 'Red Dead Redemption 2', 5999, 1499],
  [670870, 'Half-Life: A Place in the West - Chapter 3', 99, 69, { tags: 'half life 3' }], [945360, 'Among Us', 499, 299],
  [289070, "Sid Meier’s Civilization® VI", 5999, 599, { tags: 'civ 6' }], [292030, 'The Witcher 3: Wild Hunt — Remastered', 4999, 1999],
  [1672970, 'Minecraft Dungeons II', 2999, 2009], [1422450, 'Deadlock', null, null, { soon: true }],
  [94174, 'DARK SOULS III Deluxe Edition', 8498, 8498, { type: 'sub', tags: 'dark souls 3 deluxe edition' }], [1091500, 'Cyberpunk 2077', 5999, 1799],
  [4421760, 'Divine Orbit', 249, 249],
]
const norm = (s: string) => s.toLowerCase().replace(/[’'®]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** fetch for store.steampowered.com urls; `calls` records the paths asked for. `down` = Steam answers 503 */
export function fakeSteam(down = false) {
  const calls: string[] = []
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const price = (r: Row) => (r[2] === null ? {} : { price: { currency: 'USD', initial: r[2], final: r[3] } })
  const f = (async (url: string) => {
    const u = new URL(String(url))
    calls.push(decodeURIComponent(u.pathname + u.search))
    if (down) return json({}, 503)
    if (u.pathname === '/api/storesearch/') {
      const q = norm(u.searchParams.get('term')!)
      const items = ROWS.filter((r) => q.split(' ').every((w) => norm(r[1]).includes(w)) || r[4]?.tags === q)
        .map((r) => ({ type: r[4]?.type ?? 'app', id: r[0], name: r[1], ...price(r) }))
      return json({ total: items.length, items })
    }
    const id = u.searchParams.get('appids')!
    const r = ROWS.find((x) => String(x[0]) === id)
    return json({ [id]: r ? { success: true, data: { type: 'game', name: r[1], is_free: !!r[4]?.free, release_date: { coming_soon: !!r[4]?.soon } } } : { success: false } })
  }) as unknown as typeof fetch
  return { f, calls }
}
