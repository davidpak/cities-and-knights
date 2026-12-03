/**
 * Training, left to run: `npx tsx train/league.ts` (stop it any time; started again, it carries on where it was).
 *
 * The player being trained is today's Expert with a network looking over its shoulder (train/seat.ts): Expert
 * chooses, and the network overrules it only where it sees a move clearly better. So it starts level with Expert,
 * and each thing the network learns can only be shown by beating it. The network has a say in its own moves, in
 * trades (answering offers, making its own) and in what it discards (`--say`).
 *
 * Generation 0 learns from Expert alone: thousands of Expert games on the real engine, each position kept with who
 * went on to win (and a few moves made at random, to see what the others lead to). Every generation after that:
 *   1. play: the trained player sits in one to four seats, Expert in the rest; now and then the network's favourite
 *      move is tried even where it isn't sure, which is how it finds out whether it was right
 *   2. learn: a new network is taught from nothing on every game so far, each position turned and mirrored, eight
 *      passes on a fixed curve of rates; the one kept is the best at games held back from it. (Carrying the last network on with the new
 *      games added was tried first: after a while it found nothing to improve and handed back the network it was
 *      given. And the games are what it is short of: the same network taught on 97,000 games beat one taught on
 *      the newest 38,000, so none are thrown away.) It learns who won and, in equal part, each seat's share of the
 *      final points: a win is one bit a game, the points say how close everyone came
 *   3. measure: one seat against three Experts, every seat over the same boards and dice, on boards never played
 *      before. A fair share is 25%.
 *   4. compare: the best so far plays the same boards. One reading is partly luck, and the best was picked for a
 *      good one, so it is never held to that: every reading it has had counts (`pool`). The newcomer is kept unless
 *      it is clearly worse than that, and becomes the best if it did better on these boards
 * The best network so far is always `best.net`. With LAB_URL and LAB_TOKEN set, each generation goes to the lab.
 * A generation takes hours; what it has done is noted step by step (`g<n>.stage.json`), so one that was stopped
 * part-way carries on from its last finished step.
 *
 *   --dir sim/runs/league   --first 20000 (generation 0's games)   --games 20000 (each generation after)
 *   --eval 3200   --window 0 (learn from the last n generations; 0: all)   --explore 0.03   --say 0.01:0.004:0.008:-1:0.004   --points 0.5   --hidden 512   --gens 1000   --until (a step to stop after)   --workers (all cores)
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}
const dir = resolve(root, flag('dir', 'sim/runs/league'))
const FIRST = Number(flag('first', '20000'))
const GAMES = Number(flag('games', '20000'))
const EVAL = Number(flag('eval', '3200'))
const WINDOW = Number(flag('window', '0'))
const EXPLORE = flag('explore', '0.03')
/** how much say the network has in its seat (train/seat.ts, `say`): its own moves, answers to offers, offers of
 *  its own, (calling off a swap: none), discards */
const SAY = flag('say', '0.01:0.004:0.008:-1:0.004')
const POINTS = flag('points', '0.5')
/** the width of the network */
const HIDDEN = flag('hidden', '512')
/** how it is taught: the rate up, then down a fixed curve over eight passes, at twice the rate used before and with
 *  no pull on the weights. (Halving the rate each time the held-back games stopped improving froze it by the
 *  third pass: the same 117,000 games taught this way predict unseen games at 1.054 where they gave 1.067.) */
const RECIPE = ['--schedule', 'cosine', '--epochs', flag('passes', '8'), '--lr', flag('lr', '0.0006'), '--l2', '0']
const GENS = Number(flag('gens', '1000'))
/** stop once this step of a generation is done (played, learned, m, ref): for running a generation in parts */
const UNTIL = flag('until', '')
const WORKERS = flag('workers', String(availableParallelism()))

type Gen = {
  gen: number
  at: string
  /** games and positions learned from, so far */
  games: number
  positions: number
  loss: number
  /** how well it predicts games held back from it (1.386 is guessing) */
  holdout: number
  /** against three Experts: games won, played, the share and its 90% range */
  w: number
  n: number
  share: number
  lo: number
  hi: number
  kept: boolean
  best: boolean
  /** in its own training games: wins for each fair win (1 is level with the table it sat at) */
  atTable: number | null
  gamesPerSec: number
  margin?: number
  say?: string
}
type State = { gens: Gen[]; /** the best's games against three Experts, over every time it was measured */ pool?: { w: number; n: number; say?: string } }

const statePath = join(dir, 'league.json')
const file = (name: string) => join(dir, name)
const load = (): State => (existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { gens: [] })
function save(s: State) {
  writeFileSync(statePath + '.tmp', JSON.stringify(s, null, 1))
  renameSync(statePath + '.tmp', statePath)
}

/** run a step of ours, and read the JSON line it ends with */
function run(cmd: string, args: string[], cwd: string): Record<string, number> {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 26, shell: process.platform === 'win32' })
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 4).join(' ')} failed`)
  const line = r.stdout.trim().split('\n').reverse().find((l) => l.trim().startsWith('{'))
  if (!line) throw new Error(`${cmd}: no result`)
  return JSON.parse(line)
}
const tsx = (script: string, args: string[]) => run(process.execPath, ['--import', 'tsx', join(here, script), ...args], root)
const learn = (args: string[]) => run('cargo', ['run', '--release', '--quiet', '--bin', 'learn', '--', ...args], join(root, 'sim'))

/** a share of four-player games won, as a rating gap over the other three (Bradley-Terry, on the chess scale) */
const rating = (share: number) => {
  const s = Math.min(Math.max(share, 0.001), 0.999)
  return 400 * Math.log10((3 * s) / (1 - s))
}

async function report(s: State, step: string, rate: number) {
  const url = process.env.LAB_URL
  if (!url) return
  const last = s.gens[s.gens.length - 1]
  const body = {
    league: {
      generations: s.gens,
      live: { step, gamesPerSec: rate, totalGames: last?.games ?? 0, positions: last?.positions ?? 0, generation: s.gens.length },
    },
  }
  try {
    // (the lab keeps one status: ours goes in beside whatever is there)
    const now = await (await fetch(`${url}/api/lab`)).json().catch(() => ({}))
    const res = await fetch(`${url}/api/lab`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.LAB_TOKEN ?? ''}` }, body: JSON.stringify({ ...now, ...body }) })
    if (!res.ok) console.error(`(lab report failed: ${res.status})`)
  } catch (e) {
    console.error(`(lab report failed: ${e})`)
  }
}

async function main() {
  mkdirSync(dir, { recursive: true })
  const s = load()
  console.log(`league in ${dir}: ${s.gens.length} generations so far, ${WORKERS} workers`)
  for (let k = 0; k < GENS; k++) {
    const gen = s.gens.length
    const prev = s.gens[gen - 1]
    const data = file(`g${gen}.bin`)
    const cand = file(`g${gen}.net`)
    const latest = file('latest.net')
    // (what this generation has done already, if it was stopped part-way)
    const stagePath = file(`g${gen}.stage.json`)
    const stage: Record<string, Record<string, number>> = existsSync(stagePath) ? JSON.parse(readFileSync(stagePath, 'utf8')) : {}
    const step = (name: string, f: () => Record<string, number>) => {
      if (!stage[name]) {
        stage[name] = f()
        writeFileSync(stagePath, JSON.stringify(stage))
        if (name === UNTIL) process.exit(0)
      }
      return stage[name]
    }
    // ---- 1. play
    const n = gen === 0 ? FIRST : GAMES
    await report(s, gen === 0 ? `Generation 0: ${n} games between Experts` : `Generation ${gen}: ${n} games, the trained player among Experts`, prev?.gamesPerSec ?? 0)
    const played = step('played', () => tsx('games.ts', [data, String(n), String(1000003 * (gen + 1)), '--explore', EXPLORE, '--workers', WORKERS, '--keep', '40', ...(gen === 0 ? [] : ['--net', latest, '--seats', 'mix', '--guided', SAY])]))
    console.log(`gen ${gen}: ${played.games} games in ${played.secs.toFixed(0)}s (${played.gamesPerSec.toFixed(1)}/s), ${played.samples} positions${gen ? `, the trained player won ${played.netWins} where ${played.netFair.toFixed(0)} was its fair share` : ''}`)
    // ---- 2. learn (the newest file last: part of it is held back to test on)
    await report(s, `Generation ${gen}: learning`, played.gamesPerSec)
    const from = WINDOW > 0 ? Math.max(1, gen - WINDOW + 1) : 1
    const files = [file('g0.bin'), ...Array.from({ length: Math.max(0, gen - from + 1) }, (_, i) => file(`g${from + i}.bin`))].filter((f, i, a) => existsSync(f) && a.indexOf(f) === i)
    const learned = step('learned', () => learn(['--data', files.join(','), '--out', cand, '--points', POINTS, '--hidden', HIDDEN, ...RECIPE]))
    console.log(`  learned from ${learned.samples} positions in ${(learned.secs / 60).toFixed(0)} min: loss on unseen games ${learned.holdout.toFixed(3)}`)
    // ---- 3. measure, on boards kept for this generation alone
    await report(s, `Generation ${gen}: against three Experts`, played.gamesPerSec)
    const boards = String(424242 + gen * 100003)
    const m = step('m', () => tsx('vs-expert.ts', [cand, String(EVAL), boards, WORKERS, `guided:${SAY}`]))
    // ---- 4. compare with the best so far, on the same boards
    const top = s.gens.filter((g) => g.best).pop()
    let ref: Record<string, number> | null = null
    if (top) {
      ref = step('ref', () => tsx('vs-expert.ts', [file('best.net'), String(EVAL), boards, WORKERS, `guided:${SAY}`]))
      // (readings taken with a different say in the seat don't count towards this one)
      if (s.pool && (s.pool.say ?? String(top.margin ?? '')) !== SAY) s.pool = { w: 0, n: 0, say: SAY }
      const pool = (s.pool ??= { w: top.w, n: top.n, say: SAY })
      pool.w += ref.w
      pool.n += ref.n
    }
    const pooled = s.pool ? s.pool.w / s.pool.n : 0
    const kept = !top || m.hi >= pooled
    const best = !ref || m.share > ref.share
    if (kept) copyFileSync(cand, latest)
    if (best) copyFileSync(cand, file('best.net'))
    if (best) for (const g of s.gens) g.best = false
    if (best) s.pool = { w: m.w, n: m.n, say: SAY }
    console.log(`  against three Experts: ${m.w}/${m.n} = ${(m.share * 100).toFixed(1)}% (90%: ${(m.lo * 100).toFixed(1)}–${(m.hi * 100).toFixed(1)})${ref ? `; the best so far (generation ${top!.gen}) on the same boards ${(ref.share * 100).toFixed(1)}%, over all its games ${(pooled * 100).toFixed(1)}%` : ''}${best ? ' · the new best' : kept ? '' : ' · set aside'}`)
    s.gens.push({
      gen,
      at: new Date().toISOString(),
      games: (prev?.games ?? 0) + played.games,
      positions: (prev?.positions ?? 0) + played.samples,
      loss: learned.loss,
      holdout: learned.holdout,
      w: m.w,
      n: m.n,
      share: m.share,
      lo: m.lo,
      hi: m.hi,
      kept,
      best,
      atTable: gen && played.netFair ? played.netWins / played.netFair : null,
      gamesPerSec: played.gamesPerSec,
      margin: Number(SAY.split(':')[0]),
      say: SAY,
    })
    save(s)
    rmSync(stagePath, { force: true })
    // (with a window: old games and networks no longer learned from are gone, but generation 0's stay)
    const old = WINDOW > 0 ? gen - WINDOW : 0
    if (old >= 1) {
      rmSync(file(`g${old}.bin`), { force: true })
      if (!s.gens[old].best) rmSync(file(`g${old}.net`), { force: true })
    }
    await report(s, `Generation ${gen} done: ${(m.share * 100).toFixed(1)}% against three Experts (rating ${rating(m.share) >= 0 ? '+' : ''}${rating(m.share).toFixed(0)})`, played.gamesPerSec)
  }
}

if (process.argv[1]?.endsWith('league.ts')) {
  // (cargo builds the learner once, up front, so a build error shows before an hour of games)
  execFileSync('cargo', ['build', '--release', '--quiet', '--bin', 'learn'], { cwd: join(root, 'sim'), stdio: 'inherit', shell: process.platform === 'win32' })
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
