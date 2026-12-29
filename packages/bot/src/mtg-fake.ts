// a small stand-in for scryfall, for tests: its real matching rules (exact words, one typo,
// a unique partial, 404 for anything with extra words in it) over a handful of real printings.
import { distance, norm } from './mtg-sets'

export const SETS = [
  ['lea', 'Limited Edition Alpha'], ['leg', 'Legends'], ['drk', 'The Dark'], ['ice', 'Ice Age'], ['all', 'Alliances'], ['hml', 'Homelands'],
  ['tmp', 'Tempest'], ['usg', "Urza's Saga"], ['exo', 'Exodus'], ['jud', 'Judgment'], ['mrd', 'Mirrodin'], ['mbs', 'Mirrodin Besieged'],
  ['dom', 'Dominaria'], ['dmr', 'Dominaria Remastered'], ['ema', 'Eternal Masters'], ['2xm', 'Double Masters'], ['mh1', 'Modern Horizons'],
  ['mh2', 'Modern Horizons 2'], ['neo', 'Kamigawa: Neon Dynasty'], ['fin', 'Final Fantasy'], ['ltr', 'The Lord of the Rings: Tales of Middle-earth'],
  ['ths', 'Theros'], ['one', 'Phyrexia: All Will Be One'], ['stx', 'Strixhaven: School of Mages'], ['trk', 'Star Trek'],
].map(([code, name]) => ({ code, name }))

type Row = [name: string, set: string, number: string, rarity: string, released: string, usd: string | null, foil?: string | null]
// the first row of a name is the printing scryfall returns when no set is given
const ROWS: Row[] = [
  ['Force of Will', 'dmr', '50', 'mythic', '2023-01-13', '61.59', '61.87'], ['Force of Will', 'all', '28', 'uncommon', '1996-06-10', '69.81'],
  ['Force of Will', 'ema', '49', 'mythic', '2016-06-10', '63.20', '149.57'], ['Force of Will', '2xm', '51', 'mythic', '2020-08-07', '59.97', '99.02'],
  ['Wasteland', 'ema', '248', 'rare', '2016-06-10', '22.51'], ['Wasteland', 'tmp', '330', 'uncommon', '1997-10-14', '25.10'],
  ['Mana Drain', 'leg', '65', 'uncommon', '1994-06-01', '200.00'], ['Black Lotus', 'lea', '232', 'rare', '1993-08-05', null],
  ["Urza's Saga", 'mh2', '259', 'rare', '2021-06-18', '41.95'], ['Ragavan, Nimble Pilferer', 'mh2', '138', 'mythic', '2021-06-18', '38.00'],
  ['Go for the Throat', 'mbs', '43', 'uncommon', '2011-02-04', '1.50'], ['Price of Progress', 'exo', '95', 'uncommon', '1998-06-15', '8.71'],
  ['The One Ring', 'ltr', '246', 'mythic', '2023-06-23', '115.79'], ['Tempest Djinn', 'dom', '68', 'rare', '2018-04-27', '0.40'],
  ['Boseiju, Who Endures', 'neo', '266', 'rare', '2022-02-18', '30.00'], ['Cloud, Midgar Mercenary', 'fin', '10', 'mythic', '2025-06-13', '20.00'],
  ['Dark Ritual', 'ice', '120', 'common', '1995-06-03', '2.00'], ['Maze of Ith', 'drk', '114', 'uncommon', '1994-08-01', '30.50'],
  ['Opt', 'dom', '60', 'common', '2018-04-27', '0.10'], ['Counterspell', 'ice', '64', 'common', '1995-06-03', '1.90'],
  ['Peace in Our Time', 'trk', '27', 'rare', '2026-11-13', '0.33', '0.72'],
]

const card = ([name, set, number, rarity, released, usd, foil]: Row) => ({
  object: 'card', name, set, set_name: SETS.find((s) => s.code === set)!.name, collector_number: number, rarity, released_at: released,
  type_line: 'Card', mana_cost: '{1}{U}', oracle_text: 'Some rules text.', artist: 'Some Artist', legalities: { legacy: 'legal', vintage: 'restricted', modern: 'not_legal' },
  prices: { usd, usd_foil: foil ?? null, usd_etched: null },
})

/** fetch for scryfall urls; `calls` records the paths asked for */
export function fakeScryfall() {
  const calls: string[] = []
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const f = (async (url: string) => {
    const u = new URL(String(url))
    calls.push(decodeURIComponent(u.pathname + u.search))
    if (u.pathname === '/sets') return json({ data: SETS })
    if (u.pathname === '/cards/search') {
      const name = /!"([^"]+)"/.exec(u.searchParams.get('q')!)![1]
      const data = ROWS.filter((r) => r[0] === name).sort((a, b) => a[4].localeCompare(b[4])).map(card)
      return data.length ? json({ data, has_more: false }) : json({}, 404)
    }
    const q = norm(u.searchParams.get('fuzzy')!)
    const pool = ROWS.filter((r) => !u.searchParams.get('set') || r[1] === u.searchParams.get('set'))
    const by = (t: (n: string) => boolean) => { const hits = pool.filter((r) => t(norm(r[0]))); return new Set(hits.map((r) => r[0])).size === 1 ? hits[0] : undefined }
    const hit = by((n) => n === q) ?? by((n) => q.split(' ').every((w) => ` ${n} `.includes(` ${w} `))) ?? by((n) => distance(n, q) <= 1)
    return hit ? json(card(hit)) : json({ object: 'error', code: 'not_found' }, 404)
  }) as unknown as typeof fetch
  return { f, calls }
}
