/**
 * Games to learn from, played on the real engine: today's Expert in every seat, or a network in some seats and
 * Expert in the rest. Every position a player chose is kept, as that player saw it, with who went on to win.
 * Now and then a player makes a move at random instead, so the network also sees what the poor moves lead to.
 *
 *   npx tsx train/games.ts <out.bin> [games=1000] [seed=1] [--net file] [--seats 1|2|3|4|mix] [--explore 0.02]
 *                          [--keep 60] [--workers n] [--guided 0.01]
 *
 * With --guided m the network's seats are Expert with the network looking over its shoulder (train/seat.ts); m may
 * carry more say, as in `0.01:0.004:0.008` (see `say` there).
 *
 * Beside it goes `<out>.games.jsonl.gz`: every game whole (shared/record.ts), a line each, to play back and study.
 * The file is a run of samples, each FEATURES bytes (the position, quantised), then the winner's seat counted from
 * the one who sees, the number of players, and the points each seat finished with (from the one who sees): what
 * sim/src/bin/learn.rs reads.
 */
import { fork } from 'node:child_process'
import { appendFileSync, closeSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'
import { botAction, brain } from '../shared/bot.ts'
import { apply, glance, victoryPoints, type Action, type GameState } from '../shared/engine.ts'
import { closeRecord, dealt, seatOf, startRecord, type GameRecord } from '../shared/record.ts'
import { legalMoves } from './agent.ts'
import { encode, FEATURES, quantise } from './encode.ts'
import { gameFromState } from './game.ts'
import { loadNet, type Net } from './net.ts'
import { guidedMove, memo, say, seatMove, type Say } from './seat.ts'

const PLAYERS = 4
export const RECORD = FEATURES + 6

export function mulberry(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const expert = brain('expert')
const X = new Float32Array(FEATURES)

/** the moves that are a player's own choice of position (the to and fro of an offer isn't one) */
const CHOICES = new Set(['buildSettlement', 'buildRoad', 'buildCity', 'roll', 'discard', 'moveRobber', 'steal', 'buyCard', 'playKnight', 'playRoadBuilding', 'playYearOfPlenty', 'playMonopoly', 'bankTrade', 'confirmTrade', 'endTurn'])
/** these are judged on the position before them (the dice and the stolen card are chance) */
const BEFORE = new Set(['roll', 'steal'])

/** the positions a move leaves to learn from, as the mover saw them: the one it chose (for a roll or a steal, the one
 *  before: what follows is chance), and after a roll the table as the dice left it, where the turn's choices start */
export function positions(before: GameState, p: number, a: Action, after: GameState): Uint8Array[] {
  if (!CHOICES.has(a.type) || after.phase.kind === 'over') return []
  const out: Uint8Array[] = []
  for (const s of a.type === 'roll' ? [before, after] : [BEFORE.has(a.type) ? before : after]) {
    encode(gameFromState(s), p, 0, X)
    out.push(quantise(X))
  }
  return out
}

/** a sample of a game's positions (all of them would teach it that game, not the game); the odd moves all stay */
export function thin<T extends { odd: boolean }>(taken: T[], keep: number, rnd: () => number): T[] {
  const odd = taken.filter((t) => t.odd)
  const rest = taken.filter((t) => !t.odd)
  while (rest.length > keep) rest.splice(Math.floor(rnd() * rest.length), 1)
  return [...odd, ...rest]
}

type Opts = { net: Net | null; seats: string; explore: number; keep: number; guided: Say | null }
type Taken = { x: Uint8Array; p: number; odd: boolean }

/** one game: its samples, who won, and which seats the network held */
function playGame(seed: number, o: Opts): { samples: Taken[]; winner: number; points: number[]; netSeats: number[]; rec: GameRecord | null } {
  const rnd = mulberry(seed * 131 + 7)
  // which seats the network plays
  const netSeats: number[] = []
  if (o.net) {
    const k = o.seats === 'mix' ? 1 + Math.floor(rnd() * PLAYERS) : Number(o.seats)
    const all = [0, 1, 2, 3]
    while (netSeats.length < k) netSeats.push(all.splice(Math.floor(rnd() * all.length), 1)[0])
  }
  const memos = Array.from({ length: PLAYERS }, () => memo())
  const swap = { swapped: false }
  const rec = startRecord('base', seed, Array.from({ length: PLAYERS }, (_, i) => ({ name: `s${i}`, kind: 'expert/steady' })), 'league')
  let s: GameState = dealt(rec)
  for (const p of netSeats) rec.seats[seatOf(s, p)].kind = o.guided ? `guided:${o.guided.margin}` : 'network'
  const taken: Taken[] = []
  for (let step = 0; step < 60000 && s.phase.kind !== 'over'; step++) {
    let moved = false
    // (off their turn a player has something to do only in a discard, a payback, or with an offer or a snatch open)
    const all = s.phase.kind === 'discard' || s.phase.kind === 'payback' || s.offers.length > 0 || s.snatch !== null
    for (let p = 0; p < PLAYERS && !moved; p++) {
      if (!all && p !== s.current) continue
      const isNet = netSeats.includes(p)
      let a: Action | null
      let odd = 0
      if (!isNet) a = botAction(glance(s, p), p, rnd, expert)
      else if (!o.guided) a = seatMove(o.net!, s, p, memos[p])
      else {
        // (now and then the network's favourite is tried even when it isn't sure: how it finds out whether it was right)
        const trying = rnd() < o.explore * 2
        a = guidedMove(o.net!, s, p, rnd, memos[p], trying ? { ...o.guided, margin: 0 } : o.guided, swap)
        odd = trying && swap.swapped ? 2 : 0
      }
      if (!a) continue
      // now and then, something else: any legal move (more often in the opening, where one choice weighs most)
      if (!odd && CHOICES.has(a.type) && a.type !== 'discard' && a.type !== 'confirmTrade' && !s.offers.length && s.current === p) {
        if (rnd() < (s.phase.kind === 'setup' ? o.explore * 5 : o.explore)) {
          const legal = legalMoves(gameFromState(s), p)
          const b = legal[Math.floor(rnd() * legal.length)]
          if (b && JSON.stringify(b) !== JSON.stringify(a) && apply(s, p, b).ok) {
            a = b
            odd = 1
          }
        }
      }
      const r = apply(s, p, a)
      if (!r.ok && a.type === 'snatch') continue
      if (!r.ok) return { samples: [], winner: -1, points: [], netSeats, rec: null }
      rec.steps.push(odd ? [p, a, odd] : [p, a])
      for (const x of positions(s, p, a, r.state)) taken.push({ x, p, odd: odd > 0 })
      s = r.state
      moved = true
    }
    if (!moved && s.snatch) {
      const r = apply(s, s.snatch.thief, { type: 'snatchEnd' })
      if (r.ok) {
        rec.steps.push([s.snatch.thief, { type: 'snatchEnd' }])
        s = r.state
        moved = true
      }
    }
    if (!moved) return { samples: [], winner: -1, points: [], netSeats, rec: null }
  }
  if (s.phase.kind !== 'over') return { samples: [], winner: -1, points: [], netSeats, rec: null }
  return { samples: thin(taken, o.keep, rnd), winner: s.phase.winner, points: s.players.map((_, p) => victoryPoints(s, p)), netSeats, rec: closeRecord(rec, s) }
}

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}

const self = fileURLToPath(import.meta.url)

const mine = /[\\/]games\.ts$/.test(process.argv[1] ?? '')
if (mine && process.argv[2] === '--worker') {
  // worker: --worker <out> <seed> <start> <end> ...flags
  const [, , , out, seed, start, end] = process.argv
  const netPath = flag('net', '')
  const o: Opts = { net: netPath ? loadNet(netPath) : null, seats: flag('seats', '1'), explore: Number(flag('explore', '0.02')), keep: Number(flag('keep', '60')), guided: flag('guided', '') ? say(flag('guided', '')) : null }
  const fd = openSync(out, 'w')
  // (the games themselves, whole: a line each, packed a few hundred at a time)
  const games = openSync(`${out}.games`, 'w')
  let lines: string[] = []
  const flush = () => {
    if (lines.length) writeSync(games, gzipSync(lines.join('')))
    lines = []
  }
  const tally = { games: 0, unfinished: 0, samples: 0, netGames: 0, netWins: 0, netSeats: 0 }
  const rec = new Uint8Array(RECORD)
  for (let k = Number(start); k < Number(end); k++) {
    const g = playGame((Number(seed) + k * 7919) | 0, o)
    tally.games++
    if (g.winner < 0) {
      tally.unfinished++
      continue
    }
    for (const t of g.samples) {
      rec.set(t.x)
      rec[FEATURES] = (g.winner + PLAYERS - t.p) % PLAYERS
      rec[FEATURES + 1] = PLAYERS
      for (let k = 0; k < PLAYERS; k++) rec[FEATURES + 2 + k] = g.points[(t.p + k) % PLAYERS]
      writeSync(fd, rec)
    }
    tally.samples += g.samples.length
    lines.push(JSON.stringify(g.rec) + '\n')
    if (lines.length >= 200) flush()
    if (g.netSeats.length) {
      tally.netGames++
      tally.netSeats += g.netSeats.length
      if (g.netSeats.includes(g.winner)) tally.netWins++
    }
  }
  closeSync(fd)
  flush()
  closeSync(games)
  process.send!(tally)
  process.exit(0)
} else if (mine) {
  const out = process.argv[2]
  const games = Number(process.argv[3] ?? 1000)
  const seed = Number(process.argv[4] ?? 1)
  const workers = Math.max(1, Math.min(Number(flag('workers', String(availableParallelism()))), games))
  const pass = process.argv.slice(5)
  const t0 = Date.now()
  const per = Math.ceil(games / workers)
  type Tally = { games: number; unfinished: number; samples: number; netGames: number; netWins: number; netSeats: number }
  const jobs: Promise<Tally>[] = []
  const parts: string[] = []
  for (let i = 0; i < workers; i++) {
    const start = i * per
    const end = Math.min(games, start + per)
    if (start >= end) break
    const part = `${out}.${i}`
    parts.push(part)
    jobs.push(
      new Promise((resolve, reject) => {
        const child = fork(self, ['--worker', part, String(seed), String(start), String(end), ...pass], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
        child.on('message', (m) => resolve(m as Tally))
        child.on('error', reject)
        child.on('exit', (code) => {
          if (code !== 0) reject(new Error(`worker exited ${code}`))
        })
      }),
    )
  }
  Promise.all(jobs)
    .then((ts) => {
      const record = out.replace(/\.bin$/, '') + '.games.jsonl.gz'
      rmSync(out, { force: true })
      rmSync(record, { force: true })
      for (const p of parts) {
        appendFileSync(out, readFileSync(p))
        appendFileSync(record, readFileSync(`${p}.games`))
        rmSync(p)
        rmSync(`${p}.games`)
      }
      const sum = (f: (t: Tally) => number) => ts.reduce((a, t) => a + f(t), 0)
      const secs = (Date.now() - t0) / 1000
      const netSeats = sum((t) => t.netSeats)
      const report = {
        games: sum((t) => t.games),
        unfinished: sum((t) => t.unfinished),
        samples: sum((t) => t.samples),
        secs,
        gamesPerSec: sum((t) => t.games) / secs,
        // the network's wins, and what a fair share would have been for the seats it held
        netWins: sum((t) => t.netWins),
        netFair: netSeats / PLAYERS,
        netGames: sum((t) => t.netGames),
      }
      process.stdout.write(JSON.stringify(report) + '\n')
    })
    .catch((e) => {
      process.stderr.write(`games failed: ${e}\n`)
      process.exit(1)
    })
}
