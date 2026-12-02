/**
 * The arena: is the bot as it stands stronger than it was? `npx tsx train/arena.ts [seeds] [base|knights] [ref] [level]`
 * e.g. `npx tsx train/arena.ts 400 knights HEAD expert`.
 *
 * The bot in the working tree (the challenger) plays the bot as it was at a git ref (the baseline: `shared/bot.ts`
 * at that ref, on today's rules). Each seed is one board and one run of dice, played four times: the challenger in
 * each seat in turn, three baselines in the others. So a fair share is 25%, and nobody is helped by going first or
 * by a kind board. The answer is the challenger's share of the games won, with its 95% interval: stronger only
 * if the whole interval is above 25%.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
import { apply, newGame, viewFor, type GameState } from '../shared/engine.ts'

type Bot = typeof import('../shared/bot.ts')

function rng(seed: number) {
  let t = seed
  return () => {
    t = (t + 0x6d2b79f5) | 0
    let x = Math.imul(t ^ (t >>> 15), t | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

/** one game: the challenger in place `at` of the four, baselines in the rest. Who won (true: the challenger), and each side's points */
function play(now: Bot, was: Bot, level: string, seed: number, at: number, knights: boolean): { won: boolean | null; turns: number; mine: number; theirs: number } {
  const n = 4
  const bots = Array.from({ length: n }, (_, i) => (i === at ? now : was))
  const brains = bots.map((b) => b.brain(level as never, 'steady'))
  let s: GameState = newGame(bots.map((_, i) => ({ id: `p${i}`, name: i === at ? 'now' : 'was' })), seed, { knights })
  // (each seat its own run of chances, so one bot's choices don't shift another's luck)
  const rnd = bots.map((_, i) => rng(seed * 31 + i * 7 + 1))
  for (let steps = 0; steps < 20000 && s.phase.kind !== 'over'; steps++) {
    let moved = false
    for (let p = 0; p < n && !moved; p++) {
      const a = bots[p].botAction(viewFor(s, p) as never, p, rnd[p], brains[p])
      if (!a) continue
      const r = apply(s, p, a)
      // (a sneak can't start while another, hidden from us, is under way: that's a pass)
      if (!r.ok && a.type === 'snatch') continue
      if (!r.ok) throw new Error(`${p === at ? 'challenger' : 'baseline'}: ${JSON.stringify(a)} in ${s.phase.kind}: ${r.error}`)
      s = r.state
      moved = true
    }
    if (!moved && s.snatch) {
      const r = apply(s, s.snatch.thief, { type: 'snatchEnd' })
      if (!r.ok) throw new Error(r.error)
      s = r.state
      moved = true
    }
    if (!moved) throw new Error(`stuck in ${s.phase.kind}`)
  }
  const pts = s.players.map((_, i) => viewFor(s, i).players[i].points ?? 0)
  const theirs = pts.reduce((sum, x, i) => sum + (i === at ? 0 : x), 0) / (n - 1)
  if (s.phase.kind !== 'over') return { won: null, turns: s.turn, mine: pts[at], theirs }
  return { won: s.phase.winner === at, turns: s.turn, mine: pts[at], theirs }
}

/** the 95% interval of a share (Wilson's) */
export function interval(wins: number, games: number): [number, number] {
  if (!games) return [0, 1]
  const z = 1.96
  const p = wins / games
  const d = 1 + (z * z) / games
  const mid = (p + (z * z) / (2 * games)) / d
  const half = (z * Math.sqrt((p * (1 - p)) / games + (z * z) / (4 * games * games))) / d
  return [mid - half, mid + half]
}

// (the baseline: the old bot's file, its imports pointed back at today's rules)
const BASELINE = fileURLToPath(new URL('./baseline/bot.ts', import.meta.url))

if (process.argv[1]?.endsWith('arena.ts')) {
  const args = process.argv.slice(2)
  const part = args.indexOf('--part')
  if (part >= 0) {
    // one worker: its share of the seeds, a line of numbers back
    const [seeds, mode, level, k, of] = [Number(args[0]), args[1], args[3], Number(args[part + 1]), Number(args[part + 2])]
    const [now, was] = await Promise.all([import('../shared/bot.ts'), import(BASELINE)])
    const t = { wins: 0, games: 0, stalls: 0, turns: 0, mine: 0, theirs: 0, bySeat: [0, 0, 0, 0] }
    for (let g = k; g < seeds; g += of)
      for (let at = 0; at < 4; at++) {
        const r = play(now, was as Bot, level, 9000 + g, at, mode === 'knights')
        if (r.won === null) t.stalls++
        else {
          t.games++
          if (r.won) (t.wins++, t.bySeat[at]++)
        }
        t.turns += r.turns
        t.mine += r.mine
        t.theirs += r.theirs
      }
    process.stdout.write(JSON.stringify(t) + '\n')
  } else {
    const [seeds = '200', mode = 'knights', ref = 'HEAD', level = 'expert'] = args
    const old = execFileSync('git', ['show', `${ref}:shared/bot.ts`], { cwd: fileURLToPath(new URL('..', import.meta.url)), maxBuffer: 1 << 26 }).toString()
    mkdirSync(fileURLToPath(new URL('./baseline/', import.meta.url)), { recursive: true })
    writeFileSync(BASELINE, old.replace(/from '\.\//g, "from '../../shared/"))
    const n = Math.max(1, Math.min(cpus().length, Number(seeds)))
    const t0 = Date.now()
    const parts = await Promise.all(
      Array.from(
        { length: n },
        (_, k) =>
          new Promise<{ wins: number; games: number; stalls: number; turns: number; mine: number; theirs: number; bySeat: number[] }>((done, fail) => {
            const ch = spawn(process.execPath, [...process.execArgv, process.argv[1], seeds, mode, ref, level, '--part', String(k), String(n)], { stdio: ['ignore', 'pipe', 'inherit'] })
            let out = ''
            ch.stdout.on('data', (d: unknown) => (out += String(d)))
            ch.on('close', (code: number) => (code === 0 ? done(JSON.parse(out.trim().split('\n').pop()!)) : fail(new Error(`a worker stopped (${code})`))))
          }),
      ),
    )
    const t = parts.reduce((a, b) => ({ wins: a.wins + b.wins, games: a.games + b.games, stalls: a.stalls + b.stalls, turns: a.turns + b.turns, mine: a.mine + b.mine, theirs: a.theirs + b.theirs, bySeat: a.bySeat.map((x, i) => x + b.bySeat[i]) }))
    const all = t.games + t.stalls
    const [lo, hi] = interval(t.wins, t.games)
    const pct = (x: number) => `${(x * 100).toFixed(1)}%`
    console.log(`${mode}, ${level}: the bot now against the bot at ${ref}, ${seeds} boards x 4 seats = ${all} games (${((Date.now() - t0) / 1000).toFixed(0)} s)`)
    console.log(`  wins ${t.wins} of ${t.games}: ${pct(t.wins / Math.max(1, t.games))} (95%: ${pct(lo)} to ${pct(hi)}; even is 25.0%)`)
    console.log(`  points a game: ${(t.mine / all).toFixed(2)} against ${(t.theirs / all).toFixed(2)}; ${(t.turns / all).toFixed(0)} turns a game; ${t.stalls} unfinished; wins by seat ${t.bySeat.join(' ')}`)
    console.log(`  ${lo > 0.25 ? 'STRONGER' : hi < 0.25 ? 'WEAKER' : 'no difference shown'}`)
    process.exit(0)
  }
}
