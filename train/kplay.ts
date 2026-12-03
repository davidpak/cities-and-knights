/**
 * The expansion's games, played on the real engine, to learn from and to measure with.
 *
 *   npx tsx train/kplay.ts games <out.bin> [games=1000] [seed=1] [--net file] [--seats 1|2|3|4|mix] [--say 0.02]
 *                                [--explore 0.02] [--keep 80] [--workers n]
 *   npx tsx train/kplay.ts vs <net> [games=400] [seed=424242] [--say 0.02] [--workers n]
 *
 * `games`: Expert in every seat, or (with --net) the guided seat of train/kseat.ts in some. Positions are kept as
 * the mover saw them, with who went on to win: the table a move left (for a move of chance, the one before it),
 * and the table as the dice left it. Now and then a player makes a move at random instead, so the network also
 * sees what the poor moves lead to. The file is a run of samples, each KFEATURES bytes (the position, quantised),
 * then the winner's seat counted from the one who sees, the number of players, and the points each seat finished
 * with: what sim/src/bin/learn.rs reads (--features, --symmetry). Beside it, `<out>.games.jsonl.gz`: every game
 * whole (shared/record.ts).
 *
 * `vs`: the guided seat against three Experts, its place rotated over the same boards and dice. A quarter of the
 * games is level. Prints {"w":wins,"n":games,"share":s,"lo":lo90,"hi":hi90,"unfinished":u}.
 */
import { fork } from 'node:child_process'
import { appendFileSync, closeSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { botAction, brain } from '../shared/bot.ts'
import { apply, glance, victoryPoints, type Action, type GameState } from '../shared/engine.ts'
import { closeRecord, dealt, seatOf, startRecord, type GameRecord } from '../shared/record.ts'
import { quantise } from './encode.ts'
import { blind, choices, CHOICE_TYPES, kencode, KFEATURES } from './knights.ts'
import { kguided, kmemo, ksay, type KSay } from './kseat.ts'
import { loadNet, type Net } from './net.ts'

const PLAYERS = 4
const expert = brain('expert')
const X = new Float32Array(KFEATURES)

function mulberry(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Taken = { x: Uint8Array; p: number; odd: boolean }
type Opts = { net: Net | null; netSeats: number[]; say: KSay; label: string; explore: number; keep: number; record: boolean }
type Played = { winner: number; points: number[]; samples: Taken[]; rec: GameRecord | null }

const seen = (s: GameState, p: number): Uint8Array => {
  kencode(s, p, X)
  return quantise(X)
}

/** one game. `netSeats` (places in turn order) are guided; the rest are Expert. */
function playGame(seed: number, o: Opts): Played {
  const none: Played = { winner: -1, points: [], samples: [], rec: null }
  const rnd = mulberry(seed * 131 + 7)
  const rec = startRecord('knights', seed, Array.from({ length: PLAYERS }, (_, i) => ({ name: `s${i}`, kind: 'expert/steady' })), 'league')
  let s: GameState = dealt(rec)
  for (const p of o.netSeats) rec.seats[seatOf(s, p)].kind = `guided:${o.label}`
  const memos = Array.from({ length: PLAYERS }, () => kmemo())
  const swap = { swapped: false }
  const taken: Taken[] = []
  for (let step = 0; step < 60000 && s.phase.kind !== 'over'; step++) {
    let moved = false
    for (let p = 0; p < PLAYERS && !moved; p++) {
      let a: Action | null
      let odd = 0
      if (!o.net || !o.netSeats.includes(p)) a = botAction(glance(s, p), p, rnd, expert)
      else {
        // (now and then the network's favourite is tried even when it isn't sure: how it finds out whether it was right)
        const trying = o.explore > 0 && rnd() < o.explore * 2
        a = kguided(o.net, s, p, rnd, trying ? { ...o.say, margin: 0 } : o.say, memos[p], swap)
        odd = trying && swap.swapped ? 2 : 0
      }
      if (!a) continue
      // now and then, something else: any legal move (more often in the opening, where one choice weighs most)
      if (!odd && o.explore > 0 && CHOICE_TYPES.has(a.type) && !blind(s, a) && !s.offers.length && !s.snatch) {
        if (rnd() < (s.phase.kind === 'setup' ? o.explore * 5 : o.explore)) {
          const legal = choices(s, p).filter((b) => !blind(s, b))
          const b = legal[Math.floor(rnd() * legal.length)]
          if (b && JSON.stringify(b) !== JSON.stringify(a) && apply(s, p, b).ok) {
            a = b
            odd = 1
          }
        }
      }
      const r = apply(s, p, a)
      if (!r.ok && a.type === 'snatch') continue
      if (!r.ok) return none
      if (o.record) {
        rec.steps.push(odd ? [p, a, odd] : [p, a])
        if (r.state.phase.kind !== 'over') {
          if (a.type === 'roll') taken.push({ x: seen(s, p), p, odd: false }, { x: seen(r.state, p), p, odd: false })
          else if (CHOICE_TYPES.has(a.type) || a.type === 'discard') taken.push({ x: seen(blind(s, a) ? s : r.state, p), p, odd: odd > 0 })
        }
      }
      s = r.state
      moved = true
    }
    if (!moved && s.snatch) {
      const r = apply(s, s.snatch.thief, { type: 'snatchEnd' })
      if (r.ok) {
        if (o.record) rec.steps.push([s.snatch.thief, { type: 'snatchEnd' }])
        s = r.state
        moved = true
      }
    }
    if (!moved) return none
  }
  if (s.phase.kind !== 'over') return none
  // a sample of the game's positions (all of them would teach it that game, not the game); the odd moves all stay
  const odd = taken.filter((t) => t.odd)
  const rest = taken.filter((t) => !t.odd)
  while (rest.length > o.keep) rest.splice(Math.floor(rnd() * rest.length), 1)
  return { winner: s.phase.winner, points: s.players.map((_, p) => victoryPoints(s, p)), samples: [...odd, ...rest], rec: closeRecord(rec, s) }
}

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}

/** Wilson 90% interval for a share of n games */
function interval(share: number, n: number): [number, number] {
  const z = 1.645
  const d = 1 + (z * z) / n
  const c = (share + (z * z) / (2 * n)) / d
  const h = (z * Math.sqrt((share * (1 - share)) / n + (z * z) / (4 * n * n))) / d
  return [Math.max(0, c - h), Math.min(1, c + h)]
}

type Tally = { games: number; unfinished: number; samples: number; w: number; n: number }
const self = fileURLToPath(import.meta.url)
const mine = /[\\/]kplay\.ts$/.test(process.argv[1] ?? '')

if (mine && process.argv[2] === '--worker') {
  // worker: --worker games|vs <out|net> <seed> <start> <end> ...flags
  const [, , , mode, target, seed, start, end] = process.argv
  const tally: Tally = { games: 0, unfinished: 0, samples: 0, w: 0, n: 0 }
  // (--say margin:answers:offers:discard, see train/kseat.ts; --margin is the old name for the first of them)
  const label = flag('say', flag('margin', '0.02'))
  const say = ksay(label)
  if (mode === 'vs') {
    const net = loadNet(target)
    for (let k = Number(start); k < Number(end); k++) {
      const g = (Number(seed) + k * 7919) | 0
      for (let rot = 0; rot < PLAYERS; rot++) {
        const r = playGame(g, { net, netSeats: [rot], say, label, explore: 0, keep: 0, record: false })
        tally.n++
        if (r.winner === rot) tally.w++
        else if (r.winner < 0) tally.unfinished++
      }
    }
  } else {
    const netPath = flag('net', '')
    const net = netPath ? loadNet(netPath) : null
    const seats = flag('seats', 'mix')
    const explore = Number(flag('explore', '0.02'))
    const keep = Number(flag('keep', '80'))
    const fd = openSync(target, 'w')
    const games = openSync(`${target}.games`, 'w')
    let lines: string[] = []
    const flush = () => {
      if (lines.length) writeSync(games, gzipSync(lines.join('')))
      lines = []
    }
    const rec = new Uint8Array(KFEATURES + 6)
    for (let k = Number(start); k < Number(end); k++) {
      const g = (Number(seed) + k * 7919) | 0
      const pick = mulberry(g * 977 + 3)
      const netSeats: number[] = []
      if (net) {
        const n = seats === 'mix' ? 1 + Math.floor(pick() * PLAYERS) : Number(seats)
        const all = [0, 1, 2, 3]
        while (netSeats.length < n) netSeats.push(all.splice(Math.floor(pick() * all.length), 1)[0])
      }
      const r = playGame(g, { net, netSeats, say, label, explore, keep, record: true })
      tally.games++
      if (r.winner < 0) {
        tally.unfinished++
        continue
      }
      for (const t of r.samples) {
        rec.set(t.x)
        rec[KFEATURES] = (r.winner + PLAYERS - t.p) % PLAYERS
        rec[KFEATURES + 1] = PLAYERS
        for (let i = 0; i < PLAYERS; i++) rec[KFEATURES + 2 + i] = r.points[(t.p + i) % PLAYERS]
        writeSync(fd, rec)
      }
      tally.samples += r.samples.length
      if (netSeats.length) {
        tally.n += netSeats.length
        if (netSeats.includes(r.winner)) tally.w++
      }
      lines.push(JSON.stringify(r.rec) + '\n')
      if (lines.length >= 200) flush()
    }
    closeSync(fd)
    flush()
    closeSync(games)
  }
  process.send!(tally)
  process.exit(0)
} else if (mine) {
  const [, , mode, target] = process.argv
  const vs = mode === 'vs'
  const games = Number(process.argv[4] ?? (vs ? 400 : 1000))
  const seed = Number(process.argv[5] ?? (vs ? 424242 : 1))
  const units = vs ? Math.max(1, Math.floor(games / PLAYERS)) : games
  const workers = Math.max(1, Math.min(Number(flag('workers', String(availableParallelism()))), units))
  const pass = process.argv.slice(6)
  const t0 = Date.now()
  const per = Math.ceil(units / workers)
  const jobs: Promise<Tally>[] = []
  const parts: string[] = []
  for (let i = 0; i < workers; i++) {
    const start = i * per
    const end = Math.min(units, start + per)
    if (start >= end) break
    const part = vs ? target : `${target}.${i}`
    if (!vs) parts.push(part)
    jobs.push(
      new Promise((resolve, reject) => {
        const child = fork(self, ['--worker', mode, part, String(seed), String(start), String(end), ...pass], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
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
      const sum = (f: (t: Tally) => number) => ts.reduce((a, t) => a + f(t), 0)
      const secs = (Date.now() - t0) / 1000
      if (vs) {
        const [w, n] = [sum((t) => t.w), sum((t) => t.n)]
        const [lo, hi] = interval(w / n, n)
        process.stderr.write(`guided vs Expert, the expansion: ${w}/${n} = ${((w / n) * 100).toFixed(1)}% (90%: ${(lo * 100).toFixed(1)}–${(hi * 100).toFixed(1)}), ${sum((t) => t.unfinished)} unfinished, ${secs.toFixed(0)} s\n`)
        process.stdout.write(JSON.stringify({ w, n, share: w / n, lo, hi, unfinished: sum((t) => t.unfinished) }) + '\n')
        return
      }
      const record = target.replace(/\.bin$/, '') + '.games.jsonl.gz'
      rmSync(target, { force: true })
      rmSync(record, { force: true })
      for (const p of parts) {
        appendFileSync(target, readFileSync(p))
        appendFileSync(record, readFileSync(`${p}.games`))
        rmSync(p)
        rmSync(`${p}.games`)
      }
      // (netWins against netFair: the guided seats' wins, and what a fair share would have been for the seats held)
      process.stdout.write(JSON.stringify({ games: sum((t) => t.games), unfinished: sum((t) => t.unfinished), samples: sum((t) => t.samples), secs, gamesPerSec: sum((t) => t.games) / secs, netWins: sum((t) => t.w), netFair: sum((t) => t.n) / PLAYERS }) + '\n')
    })
    .catch((e) => {
      process.stderr.write(`kplay failed: ${e}\n`)
      process.exit(1)
    })
}
