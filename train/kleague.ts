/**
 * The expansion's league: generation after generation, each one games played by the newest guided player (and
 * Expert) → a network taught from nothing on every game so far → that network measured against three Experts.
 *
 *   npx tsx train/kleague.ts [--gens 1] [--games 12000] [--eval 3200] [--say 0.02] [--hidden 512] [--keep 60] [--window 0] [--play]
 *
 * Everything lives in sim/runs/knights: k<g>.bin (positions), k<g>.games.jsonl.gz (the games whole), k<g>.net,
 * and league.json, a line of numbers per generation. Generation 0 is Expert alone in every seat.
 * --say is how much say the network has in a guided seat (margin:answers:offers:discard, train/kseat.ts).
 * Stopped part-way, it picks up where it was: games already played and networks already taught are kept.
 * --window n learns from the newest n generations' games only (0: all of them; they must fit in memory at once).
 * --play stops once the games are played (a generation can then be two shorter jobs: the games, then the rest).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const DIR = fileURLToPath(new URL('../sim/runs/knights/', import.meta.url))
const SIM = fileURLToPath(new URL('../sim/', import.meta.url))
const ROOT = fileURLToPath(new URL('../', import.meta.url))

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}
const GENS = Number(flag('gens', '1'))
const GAMES = flag('games', '12000')
const EVAL = flag('eval', '3200')
const SAY = flag('say', flag('margin', '0.02'))
const HIDDEN = flag('hidden', '512')
const KEEP = flag('keep', '60')
const PLAY = process.argv.includes('--play')
const WINDOW = Number(flag('window', '0'))

type Gen = { gen: number; at: string; games: number; positions: number; holdout: number; w: number; n: number; share: number; lo: number; hi: number; margin: number; say?: string; gamesPerSec: number }
const statePath = `${DIR}league.json`
const state: { gens: Gen[] } = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { gens: [] }

/** run a command, its last line of standard output read as JSON */
function run(cmd: string, args: string[], cwd: string): Record<string, number> {
  const r = spawnSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 1 << 26 })
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed`)
  return JSON.parse(r.stdout.trim().split('\n').pop()!)
}

for (let k = 0; k < GENS; k++) {
  const g = state.gens.length
  const bin = `${DIR}k${g}.bin`
  const net = `${DIR}k${g}.net`
  console.log(`generation ${g}`)
  let rate = 0
  if (!existsSync(bin)) {
    const from = g > 0 ? ['--net', `${DIR}k${g - 1}.net`, '--seats', 'mix', '--say', SAY] : []
    const played = run('npx', ['tsx', 'train/kplay.ts', 'games', bin, GAMES, String(1 + g * 2000003), '--keep', KEEP, ...from], ROOT)
    rate = played.gamesPerSec
    console.log(`  ${played.games} games, ${played.samples} positions, ${rate.toFixed(1)} games a second` + (g > 0 ? `; the guided seats won ${played.netWins} where a fair share is ${played.netFair.toFixed(0)}` : ''))
  }
  if (PLAY) break
  const bins = Array.from({ length: g + 1 }, (_, i) => `${DIR}k${i}.bin`).filter((f) => existsSync(f)).slice(-WINDOW)
  const learned = existsSync(net) && existsSync(`${net}.json`) ? JSON.parse(readFileSync(`${net}.json`, 'utf8')) : run('target/release/learn', ['--data', bins.join(','), '--out', net, '--features', '2192', '--symmetry', 'ksymmetry.json', '--points', '0.5', '--hidden', HIDDEN, '--l2', '0', '--schedule', 'cosine', '--epochs', '8', '--lr', '0.0006'], SIM)
  writeFileSync(`${net}.json`, JSON.stringify(learned))
  console.log(`  learned from ${learned.samples} positions: loss on unseen games ${learned.holdout.toFixed(4)}`)
  const m = run('npx', ['tsx', 'train/kplay.ts', 'vs', net, EVAL, String(424242 + g * 100003), '--say', SAY], ROOT)
  state.gens.push({ gen: g, at: new Date().toISOString(), games: (state.gens[g - 1]?.games ?? 0) + Number(GAMES), positions: learned.samples, holdout: learned.holdout, w: m.w, n: m.n, share: m.share, lo: m.lo, hi: m.hi, margin: Number(SAY.split(':')[0]), say: SAY, gamesPerSec: rate })
  writeFileSync(statePath, JSON.stringify(state, null, 1))
  console.log(`  against three Experts: ${m.w}/${m.n} = ${(m.share * 100).toFixed(1)}% (90%: ${(m.lo * 100).toFixed(1)}–${(m.hi * 100).toFixed(1)})`)
}
