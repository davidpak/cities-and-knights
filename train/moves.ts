/**
 * Which moves win? Every recorded game (shared/record.ts) is played back; at each move a player chose, the network
 * says what that player's chance of winning was just before it, and the record says whether they won. A kind of
 * move that keeps doing better than expected is a good one; worse, a poor one.
 *
 *   npx tsx train/moves.ts <net> <games.jsonl.gz> [more files] [--workers n] [--min 150]
 *
 * For each kind of move, three columns: when the player chose it themselves, when it was a move picked at random
 * (training games try those to see what they lead to), and when it was the network's favourite tried against
 * Expert's choice. Each shows how many player-games made such a move, how often they won, and the lift: wins above
 * what the network expected before the move, with a 95% range. Moves by one player in one game share an ending,
 * and the ranges allow for that.
 *
 * Base game only for now (the network reads base-game positions).
 */
import { fork } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { type Action, type GameState } from '../shared/engine.ts'
import { replay, type GameRecord } from '../shared/record.ts'
import { encode, FEATURES } from './encode.ts'
import { gameFromState, handSize, settlementSpots, victoryPoints, has, Topo, PIPS, RES, COST_CITY, COST_SETTLEMENT, VERTS, type Game } from './game.ts'
import { forward, loadNet, softmax, type Net } from './net.ts'

const pipsAt = (g: Game, v: number) => Topo.vertHexes[v].reduce((n, h) => n + PIPS[g.number[h]], 0)
const bucket = (n: number) => (n <= 7 ? 'up to 7 pips' : n <= 9 ? '8 or 9 pips' : n <= 11 ? '10 or 11 pips' : '12 pips or more')
const stage = (pts: number) => (pts <= 4 ? 'at 4 points or fewer' : pts <= 7 ? 'at 5 to 7 points' : 'at 8 points or more')
/** who leads among the others (points showing), if anyone is ahead of the rest */
function leader(g: Game, p: number): number {
  let best = -1
  let top = -1
  g.players.forEach((_, i) => {
    const v = victoryPoints(g, i, false)
    if (i !== p && v > top) (top = v), (best = i)
  })
  return best
}

const X = new Float32Array(FEATURES)
/** player `who`'s chance of winning, as the network reads the position from `viewer`'s side. The network learned
 *  positions as seen by whoever had just moved, so that is the side to read from: it says everyone's chances. */
function chance(net: Net, g: Game, viewer: number, who: number): number {
  encode(g, viewer, 0, X)
  const n = g.players.length
  return softmax(forward(net, X), n)[(who + n - viewer) % n]
}
/** the moves that are a player's own choice of position (as train/games.ts keeps them) */
const CHOICES = new Set(['buildSettlement', 'buildRoad', 'buildCity', 'roll', 'discard', 'moveRobber', 'steal', 'buyCard', 'playKnight', 'playRoadBuilding', 'playYearOfPlenty', 'playMonopoly', 'bankTrade', 'confirmTrade', 'endTurn'])

/** the kind of move this is, for counting (null: not a choice worth counting) */
function kind(before: GameState, g: Game, p: number, a: Action, after: GameState): string | null {
  const setup = before.phase.kind === 'setup'
  switch (a.type) {
    case 'buildSettlement':
      return `${setup ? 'Opening settlement' : 'Settlement'}: ${bucket(pipsAt(g, a.vertex))}`
    case 'buildCity':
      return `City: ${bucket(pipsAt(g, a.vertex))}`
    case 'buildRoad':
      if (setup || before.phase.kind === 'roadBuilding') return null
      return after.longestRoad === p && before.longestRoad !== p ? 'Road that takes Longest Road' : 'Road'
    case 'buyCard':
      return `Card bought ${stage(victoryPoints(g, p, false))}`
    case 'playKnight':
      return before.phase.kind === 'roll' ? 'Knight played before rolling' : 'Knight played after rolling'
    case 'playMonopoly':
      return 'Monopoly played'
    case 'playYearOfPlenty':
      return 'Two cards from the bank played'
    case 'playRoadBuilding':
      return 'Two free roads played'
    case 'moveRobber': {
      const there = Topo.hexVertices[a.hex].map((v) => g.owner[v]).filter((o) => o >= 0 && o !== p)
      if (!there.length) return 'Robber on a tile nobody else is on'
      return there.includes(leader(g, p)) ? 'Robber on the leader' : 'Robber on someone who is not leading'
    }
    case 'bankTrade': {
      const i = (RES as readonly string[]).indexOf(a.give)
      return i < 0 ? null : `Bank trade ${before.players[p].hand[RES[i]] - after.players[p].hand[RES[i]]} for 1`
    }
    case 'confirmTrade':
      return a.with === leader(g, p) ? 'Trade with the leader' : 'Trade with someone who is not leading'
    case 'endTurn': {
      const me = g.players[p]
      if (handSize(g, p) >= 8) return 'Turn ended holding 8 cards or more'
      if (me.cities > 0 && has(me.hand, COST_CITY) && Array.from({ length: VERTS }, (_, v) => v).some((v) => g.owner[v] === p && g.kind[v] === 1)) return 'Turn ended with a city affordable'
      if (me.settlements > 0 && has(me.hand, COST_SETTLEMENT) && settlementSpots(g, p).length) return 'Turn ended with a settlement affordable'
      return 'Turn ended (nothing left to build)'
    }
    default:
      return null
  }
}

/** per kind and mark: player-games, moves, moves by the eventual winner, the lift summed over moves, and what the
 *  range needs (moves by one player in one game share an ending, so they are summed as one before squaring) */
type Row = { n: number; moves: number; won: number; lift: number; ss: number; sn: number; nn: number }
type Table = Record<string, [Row, Row, Row]>
const row = (): Row => ({ n: 0, moves: 0, won: 0, lift: 0, ss: 0, sn: 0, nn: 0 })

function study(net: ReturnType<typeof loadNet>, recs: GameRecord[]): { table: Table; games: number; failed: number } {
  const table: Table = {}
  let games = 0
  let failed = 0
  for (const rec of recs) {
    if (rec.mode !== 'base' || rec.winner === null) continue
    // (this game's moves, gathered by kind, mark and player: they share one ending)
    const here = new Map<string, { n: number; lift: number }>()
    // (whoever last chose a move: the side the network reads the next position from)
    let last = -1
    try {
      replay(rec, (before, p, a, after, _i, mark) => {
        const viewer = last
        if (CHOICES.has(a.type)) last = p
        if (before.phase.kind === 'discard' ? true : before.current !== p) return
        const g = gameFromState(before)
        const k = kind(before, g, p, a, after)
        if (!k) return
        const key = `${k}|${mark}|${p}`
        const c = here.get(key) ?? { n: 0, lift: 0 }
        c.n++
        c.lift += (rec.winner === p ? 1 : 0) - (viewer < 0 ? 1 / g.players.length : chance(net, g, viewer, p))
        here.set(key, c)
      })
    } catch {
      failed++
      continue
    }
    games++
    for (const [key, c] of here) {
      const [k, mark, p] = key.split('|')
      const r = ((table[k] ??= [row(), row(), row()])[Number(mark)] ??= row())
      r.n++
      r.moves += c.n
      r.won += rec.winner === Number(p) ? c.n : 0
      r.lift += c.lift
      r.ss += c.lift * c.lift
      r.sn += c.lift * c.n
      r.nn += c.n * c.n
    }
  }
  return { table, games, failed }
}

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}
const self = fileURLToPath(import.meta.url)

if (process.argv[2] === '--worker') {
  const [, , , netPath, k, n, ...files] = process.argv
  const net = loadNet(netPath)
  const recs: GameRecord[] = []
  let i = 0
  for (const f of files)
    for (const line of (f.endsWith('.gz') ? gunzipSync(readFileSync(f)) : readFileSync(f)).toString().split('\n')) {
      if (!line) continue
      if (i++ % Number(n) === Number(k)) recs.push(JSON.parse(line))
    }
  process.send!(study(net, recs))
  process.exit(0)
} else if (process.argv[1]?.endsWith('moves.ts')) {
  const args = process.argv.slice(2).filter((x, i, all) => !x.startsWith('--') && !all[i - 1]?.startsWith('--'))
  const [netPath, ...files] = args
  const workers = Number(flag('workers', String(availableParallelism())))
  const min = Number(flag('min', '150'))
  const jobs = Array.from(
    { length: workers },
    (_, k) =>
      new Promise<ReturnType<typeof study>>((resolve, reject) => {
        const child = fork(self, ['--worker', netPath, String(k), String(workers), ...files], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
        child.on('message', (m) => resolve(m as ReturnType<typeof study>))
        child.on('error', reject)
        child.on('exit', (code) => code !== 0 && reject(new Error(`worker exited ${code}`)))
      }),
  )
  Promise.all(jobs).then((parts) => {
    const table: Table = {}
    for (const part of parts)
      for (const [k, rows] of Object.entries(part.table)) {
        const t = (table[k] ??= [row(), row(), row()])
        rows.forEach((r, i) => r && (Object.keys(r) as (keyof Row)[]).forEach((f) => (t[i][f] += r[f])))
      }
    const games = parts.reduce((n, x) => n + x.games, 0)
    const failed = parts.reduce((n, x) => n + x.failed, 0)
    const cell = (r: Row) => {
      if (r.n < min) return null
      const mean = r.lift / r.moves
      const se = Math.sqrt(Math.max(r.ss - 2 * mean * r.sn + mean * mean * r.nn, 0)) / r.moves
      return { n: r.n, moves: r.moves, won: r.won / r.moves, lift: mean, lo: mean - 1.96 * se, hi: mean + 1.96 * se }
    }
    const out = Object.entries(table)
      .map(([k, rows]) => ({ kind: k, chosen: cell(rows[0]), random: cell(rows[1]), favourite: cell(rows[2]) }))
      .filter((x) => x.chosen || x.random || x.favourite)
      .sort((a, b) => a.kind.localeCompare(b.kind))
    const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`
    const show = (c: ReturnType<typeof cell>) => (c ? `${String(c.n).padStart(6)} ${(c.won * 100).toFixed(0).padStart(3)}% ${pct(c.lift).padStart(6)} (${pct(c.lo)} to ${pct(c.hi)})`.padEnd(40) : ''.padEnd(40))
    console.error(`${games} games played back${failed ? `, ${failed} would not play back` : ''}. Each column: player-games, won, lift in points (95% range)`)
    console.error(`${'move'.padEnd(40)} ${'chosen'.padEnd(40)} ${'picked at random'.padEnd(40)} network's favourite`)
    for (const x of out) console.error(`${x.kind.padEnd(40)} ${show(x.chosen)} ${show(x.random)} ${show(x.favourite)}`)
    process.stdout.write(JSON.stringify({ games, failed, moves: out }) + '\n')
  })
}
