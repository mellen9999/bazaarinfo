// every line the dungeon ever posts. one line per call, plain enough that someone who never
// saw the game knows what happened and what to type. flavor only on highlight moments
// (special fire / boss phase / death / victory).
import type { Run, Enemy, Hero, ForkOption } from './types'
import type { TurnResult } from './combat'

// what the enemy does next + the counter, so the vote is a real read
function telegraph(e: Enemy): string {
  if (e.stunned) return 'stunned, skips its next move'
  switch (e.intent) {
    case 'heavy': return '⚠ winding up a big hit (defend parries it)'
    case 'special': return '⚠ readying something nasty (defend softens it)'
    case 'guard': return 'bracing (hits do less, it won\'t swing)'
    default: return 'attacks next'
  }
}

// the reply menu. no fleeing a boss
function choices(e: Enemy): string {
  return e.isBoss ? 'type attack, defend or special' : 'type attack, defend, special or flee'
}

function flavor(h: Hero, e: Enemy): string {
  return h.moveFlavor.replace(/\{enemy\}/g, e.name)
}

function specials(n: number): string {
  return n === 1 ? '1 special left' : `${n} specials left`
}

function heroState(h: Hero): string {
  return `hero ${Math.max(0, h.hp)}/${h.maxHp}hp${h.shield > 0 ? ` +${h.shield} shield` : ''}, ${specials(h.special)}`
}

function enemyLabel(e: Enemy): string {
  return e.isBoss ? `boss ${e.name}` : e.isElite ? `elite ${e.name}` : e.name
}

function foe(e: Enemy): string {
  return `${enemyLabel(e)} ${Math.max(0, e.hp)}hp, ${telegraph(e)}`
}

function took(n: number): string {
  return n ? `, takes ${n}` : ''
}

// the mid-fight action summary (enemy + hero both still standing)
function action(h: Hero, e: Enemy, res: TurnResult): string {
  if (res.special) {
    const f = flavor(h, e)
    if (h.specialKind === 'heal') return `✦ ${f}: heals ${res.healed}${took(res.enemyDmg)}`
    if (h.specialKind === 'guard') return `✦ ${f}: +${res.shield} shield${took(res.enemyDmg)}`
    if (h.specialKind === 'stun') return `✦ ${f}: ${res.heroDmg} dmg, ${e.name} stunned`
    return `✦ ${f}: ${res.heroDmg} dmg${took(res.enemyDmg)}`
  }
  if (res.parried) return `🛡 parried! ${e.name} staggers (next hit does extra)`
  if (res.verb === 'defend') return res.enemyDmg ? `chat defends, takes ${res.enemyDmg}` : 'chat defends, nothing lands'
  const hit = res.staggeredHit ? `chat smashes the staggered ${e.name} for ${res.heroDmg}` : `chat hits ${e.name} for ${res.heroDmg}`
  return `${hit}${took(res.enemyDmg)}`
}

export function renderRecruit(): string {
  return `⚔ the depths open: type a hero idea (anything, e.g. "angry chef"). top ideas become the hero in ~60s`
}

export function renderHeroReveal(run: Run): string {
  const h = run.hero!, e = run.enemy!
  return `⚔ ${h.title} descends: ${h.blurb}. floor 1/5: ${foe(e)}. ${choices(e)}, most votes wins`
}

// mid-fight turn (enemy alive, hero alive, no flee). includes the boss phase-shift beat.
export function renderTurn(run: Run, res: TurnResult): string {
  const h = run.hero!, e = run.enemy!
  const phase = res.bossPhase ? ` · ${e.name} ENRAGES, phase 2!` : ''
  return `depths floor ${run.floor}: ${action(h, e, res)}${phase} · ${heroState(h)} · ${foe(e)} · ${choices(e)}`
}

export function renderFloorIntro(run: Run): string {
  const e = run.enemy!
  const where = e.isBoss ? 'floor 5/5, final' : `floor ${run.floor}/5:`
  return `${where} ${foe(e)}. ${choices(e)}`
}

// fled this floor — one line that both reports the flee and introduces the next floor.
export function renderFled(run: Run, lost: number): string {
  return `🏃 chat flees (−${lost}hp). ${renderFloorIntro(run)}`
}

export function renderCleared(run: Run, downed: string): string {
  const f = run.fork ?? []
  const opts = f.map((o: ForkOption) => `${o.n}) ${o.label}`).join(' · ')
  return `${downed} falls! floor ${run.floor} cleared. type 1 or 2: ${opts}`
}

// a fork/advance outcome line: a short note + the next floor's intro (one line).
export function renderAdvance(run: Run, note: string): string {
  if (run.phase === 'over' || !run.enemy) return note
  return `${note} ${renderFloorIntro(run)}`
}

export function renderDeath(run: Run, killer: string): string {
  const h = run.hero!
  return `💀 ${h.title} falls on floor ${run.floor} to ${killer}. run over. type descend to start a new one`
}

export function renderVictory(run: Run, top: string[]): string {
  const h = run.hero!
  const credit = top.length ? `, carried by ${top.join(', ')}` : ''
  return `🏆 ${h.title} slays the boss. chat conquers the depths${credit}! type descend to go again`
}

export function renderStatus(run: Run | null, record: number): string {
  const best = record > 0 ? `deepest ever: floor ${record}` : 'no one has descended yet'
  if (!run || run.phase === 'idle' || run.phase === 'over') {
    return `the depths lie silent. type descend to start (offline only). ${best}`
  }
  if (run.phase === 'recruiting') return `the depths are picking a hero, type a hero idea. ${best}`
  const h = run.hero, e = run.enemy
  if (!h) return `the depths stir. ${best}`
  if (run.phase === 'fork') return `floor ${run.floor}: ${heroState(h)}, at a fork, type 1 or 2. ${best}`
  return `floor ${run.floor}: ${heroState(h)}${e ? ` vs ${foe(e)}. ${choices(e)}` : ''}. ${best}`
}
