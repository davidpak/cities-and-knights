/**
 * Positions to learn from, out of games already on record: `npx tsx train/encode-games.ts <out.bin> <games.jsonl.gz>
 * [more files] [--keep 40] [--workers n]`. Each game is played back (shared/record.ts) and its positions written as
 * train/games.ts writes them. So when what the network sees changes, the games don't have to be played again.
 * Base games that were finished only.
 */
import { fork } from 'node:child_process'
import { appendFileSync, closeSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { replay, type GameRecord } from '../shared/record.ts'
import { victoryPoints, type GameState } from '../shared/engine.ts'
import { mulberry, positions, RECORD, thin } from './games.ts'
import { FEATURES } from './encode.ts'

const flag = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}
const self = fileURLToPath(import.meta.url)

if (process.argv[2] === '--worker') {
  const [, , , out, k, n, keep, ...files] = process.argv
  const fd = openSync(out, 'w')
  const rec = new Uint8Array(RECORD)
  const tally = { games: 0, samples: 0, failed: 0 }
  let i = 0
  for (const f of files)
    for (const line of (f.endsWith('.gz') ? gunzipSync(readFileSync(f)) : readFileSync(f)).toString().split('\n')) {
      if (!line || i++ % Number(n) !== Number(k)) continue
      const g = JSON.parse(line) as GameRecord
      if (g.mode !== 'base' || g.winner === null) continue
      const taken: { x: Uint8Array; p: number; odd: boolean }[] = []
      let end: GameState
      try {
        end = replay(g, (before, p, a, after, _i, mark) => {
          for (const x of positions(before, p, a, after)) taken.push({ x, p, odd: mark > 0 })
        })
      } catch {
        tally.failed++
        continue
      }
      const players = g.seats.length
      for (const t of thin(taken, Number(keep), mulberry(g.seed * 131 + 7))) {
        rec.set(t.x)
        rec[FEATURES] = (g.winner + players - t.p) % players
        rec[FEATURES + 1] = players
        for (let k = 0; k < 4; k++) rec[FEATURES + 2 + k] = k < players ? victoryPoints(end, (t.p + k) % players) : 0
        writeSync(fd, rec)
        tally.samples++
      }
      tally.games++
    }
  closeSync(fd)
  process.send!(tally)
  process.exit(0)
} else if (process.argv[1]?.endsWith('encode-games.ts')) {
  const [out, ...files] = process.argv.slice(2).filter((x, i, all) => !x.startsWith('--') && !all[i - 1]?.startsWith('--'))
  const workers = Number(flag('workers', String(availableParallelism())))
  const t0 = Date.now()
  type Tally = { games: number; samples: number; failed: number }
  const jobs = Array.from(
    { length: workers },
    (_, k) =>
      new Promise<Tally>((resolve, reject) => {
        const child = fork(self, ['--worker', `${out}.${k}`, String(k), String(workers), flag('keep', '40'), ...files], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
        child.on('message', (m) => resolve(m as Tally))
        child.on('error', reject)
        child.on('exit', (code) => code !== 0 && reject(new Error(`worker exited ${code}`)))
      }),
  )
  Promise.all(jobs).then((ts) => {
    rmSync(out, { force: true })
    ts.forEach((_, k) => {
      appendFileSync(out, readFileSync(`${out}.${k}`))
      rmSync(`${out}.${k}`)
    })
    const sum = (f: (t: Tally) => number) => ts.reduce((a, t) => a + f(t), 0)
    process.stdout.write(JSON.stringify({ games: sum((t) => t.games), samples: sum((t) => t.samples), failed: sum((t) => t.failed), secs: (Date.now() - t0) / 1000 }) + '\n')
  })
}
