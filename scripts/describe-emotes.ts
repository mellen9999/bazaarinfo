// writes the emote glossary the bot reads: what every emote a channel's chat can type looks
// like, what that chat uses it for, and what it's NOT for — 7TV, BTTV and the channel's own
// twitch sub emotes, grounded in the last 30 days of real chat lines.
//
// run it on the box the bot runs on, from the bot's folder (it reads that folder's .env and
// the bot's chat log, and writes that folder's cache/emote-descriptions.json):
//
//   cd ~/bazaarinfo-prod
//   bun scripts/describe-emotes.ts --dry             preview: what would be described, no AI
//   bun scripts/describe-emotes.ts                   only emotes with no entry yet
//   bun scripts/describe-emotes.ts --rescan          redo every emote (about 45 min for kripp)
//   bun scripts/describe-emotes.ts --only krippPain,chud    just these
//   bun scripts/describe-emotes.ts mellen            another channel (default nl_kripp)
//   add --limit 20 to stop after 20
//
// then the running bot picks it up when the owner types `!b emote refresh` in chat
// (or on restart: systemctl --user restart bazaarinfo).

import { copyFile } from 'fs/promises'
import { join } from 'path'
import { initDb, getChatterLines, getAiSpendBySource } from '../packages/bot/src/db'
import { refreshGlobalEmotes, refreshChannelEmotes } from '../packages/bot/src/emotes'
import { from7tv, fetchBttv, fetchTwitch, mergeSources } from '../packages/bot/src/emote-sources'
import { loadDescriptionCache, getDescriptions, emoteUsage, describeEmotes } from '../packages/bot/src/emote-describe'
import { BOT_LOGINS } from '../packages/bot/src/hslogs'
import { EMOTE_MODEL } from '../packages/bot/src/models'

const USAGE_DAYS = 30
// $ per million tokens, for the end-of-run estimate — only for the default model
const PRICE: Record<string, { in: number; out: number }> = { 'claude-opus-5-5': { in: 4, out: 20 } }

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag)
  return i > 0 ? process.argv[i + 1] : undefined
}

function die(msg: string): never {
  console.error(msg)
  process.exit(1)
}

async function appToken(clientId: string, secret: string): Promise<string> {
  const res = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: clientId, client_secret: secret, grant_type: 'client_credentials' }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) die(`twitch login failed (${res.status}) — check TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET in .env`)
  return ((await res.json()) as { access_token: string }).access_token
}

async function twitchId(login: string, token: string, clientId: string): Promise<string> {
  const res = await fetch(`https://api.twitch.tv/helix/users?login=${encodeURIComponent(login)}`, {
    headers: { Authorization: `Bearer ${token}`, 'Client-Id': clientId },
    signal: AbortSignal.timeout(10_000),
  })
  const id = res.ok ? ((await res.json()) as { data?: { id: string }[] }).data?.[0]?.id : undefined
  return id ?? die(`no twitch channel called "${login}"`)
}

function spent(): { input: number; output: number } {
  const row = getAiSpendBySource().find((r) => r.source === 'emote-describe')
  return { input: (row?.input_tokens ?? 0) + (row?.cache_read_tokens ?? 0) + (row?.cache_write_tokens ?? 0), output: row?.output_tokens ?? 0 }
}

async function main() {
  const channel = (process.argv.slice(2).find((a, i, all) => !a.startsWith('--') && !['--only', '--limit'].includes(all[i - 1] ?? '')) ?? 'nl_kripp').toLowerCase()
  const dry = process.argv.includes('--dry')
  const force = process.argv.includes('--rescan') || process.argv.includes('--only')
  const only = arg('--only')?.split(',').map((s) => s.trim()).filter(Boolean)
  const limit = arg('--limit') ? Number(arg('--limit')) : undefined
  if (limit !== undefined && !(limit > 0)) die('--limit needs a number above 0')

  const clientId = process.env.TWITCH_CLIENT_ID ?? ''
  const secret = process.env.TWITCH_CLIENT_SECRET ?? ''
  if (!clientId || !secret) die('run this from the bot folder (cd ~/bazaarinfo-prod) — its .env has the twitch keys')
  if (!dry && !process.env.ANTHROPIC_API_KEY) die('ANTHROPIC_API_KEY missing from .env')

  initDb()
  await loadDescriptionCache()
  const token = await appToken(clientId, secret)
  const id = await twitchId(channel, token, clientId)

  console.log(`fetching #${channel} emotes...`)
  const [globals, sevenTv, bttv, twitch] = await Promise.all([
    refreshGlobalEmotes(), refreshChannelEmotes(channel, id), fetchBttv(id), fetchTwitch(id, token, clientId),
  ])
  console.log(`7tv channel ${sevenTv.length}, 7tv global ${globals.length}, bttv ${bttv.length}, twitch ${twitch.length}`)
  let sources = mergeSources(sevenTv.map(from7tv), globals.map(from7tv), bttv, twitch)
  if (only) {
    const missing = only.filter((n) => !sources.some((s) => s.name === n))
    if (missing.length) console.log(`not in #${channel}'s emotes, skipped: ${missing.join(' ')}`)
    sources = sources.filter((s) => only.includes(s.name))
  }

  const lines = getChatterLines(channel, USAGE_DAYS, [process.env.TWITCH_USERNAME ?? '', ...BOT_LOGINS])
  console.log(`${lines.length} chat lines from the last ${USAGE_DAYS} days`)
  const usage = emoteUsage(lines, sources.map((s) => s.name))
  const items = sources.map((s) => ({ ...s, usage: usage.get(s.name) }))
  const have = getDescriptions()
  const todo = items.filter((e) => force || !have[e.name]?.desc)
  console.log(`${items.length} emotes, ${items.length - items.filter((e) => !have[e.name]?.desc).length} already described, ${todo.length} to ${force ? 're' : ''}describe`)

  if (dry) {
    const shown = todo.sort((a, b) => (b.usage?.count ?? 0) - (a.usage?.count ?? 0)).slice(0, limit ?? 40)
    for (const e of shown) {
      console.log(`\n${e.name}  (${e.src}${e.animated ? ', animated' : ''}${e.overlay ? ', overlay' : ''}) used in ${e.usage?.count ?? 0} lines`)
      for (const l of e.usage?.samples ?? []) console.log(`   ${l}`)
      if (have[e.name]) console.log(`   now: ${JSON.stringify(have[e.name])}`)
    }
    return
  }
  if (todo.length === 0) return console.log('nothing to do')

  // a rescan rewrites entries in place — keep the old file to diff or roll back
  const cacheFile = join(import.meta.dir, '..', 'cache', 'emote-descriptions.json')
  if (force && (await Bun.file(cacheFile).exists())) {
    const backup = cacheFile.replace(/\.json$/, `.${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.bak.json`)
    await copyFile(cacheFile, backup)
    console.log(`backup: ${backup}`)
  }

  const before = spent()
  const started = Date.now()
  const r = await describeEmotes(items, {
    channel,
    force,
    limit,
    onBatch: (done, total) => {
      const mins = ((Date.now() - started) / 60_000).toFixed(1)
      console.log(`${done}/${total} done (${mins} min)`)
    },
  })
  const after = spent()
  const tokIn = after.input - before.input
  const tokOut = after.output - before.output
  const price = PRICE[EMOTE_MODEL]
  const cost = price ? ` ≈ $${((tokIn * price.in + tokOut * price.out) / 1e6).toFixed(2)}` : ''
  console.log(`\ndone: ${r.described.length} described, ${r.failed.length} failed — ${tokIn} in / ${tokOut} out tokens${cost}`)
  if (r.failed.length) console.log(`failed (kept their old entry): ${r.failed.join(' ')}`)
  console.log('live bot: type `!b emote refresh` in chat to load it')
}

main().catch((e) => die(`describe failed: ${e instanceof Error ? e.stack : e}`))
