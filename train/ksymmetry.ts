// Writes the board's twelve symmetries as maps over the expansion network's inputs, for the learner
// (sim/ksymmetry.json): npx tsx train/ksymmetry.ts. Checked here against the encoder itself: real positions from
// the middle of a game, turned piece by piece, must encode to the mapped inputs.
import { writeFileSync } from 'node:fs'
import { botAction, brain } from '../shared/bot.ts'
import { apply, newGame, viewFor, type GameState } from '../shared/engine.ts'
import { boardSyms, inputMap, kencode, KFEATURES, turned } from './knights.ts'

const syms = boardSyms()
const maps = syms.map(inputMap)
let st: GameState = newGame([0, 1, 2, 3].map((i) => ({ id: `p${i}`, name: `p${i}` })), 31, { knights: true })
let t = 1
const rnd = () => (t = (t * 16807) % 2147483647) / 2147483647
const B = brain('expert')
const x = new Float32Array(KFEATURES)
const y = new Float32Array(KFEATURES)
let checked = 0
for (let steps = 0; steps < 20000 && st.phase.kind !== 'over'; steps++) {
  for (let p = 0; p < 4; p++) {
    const a = botAction(viewFor(st, p), p, rnd, B)
    const r = a && apply(st, p, a)
    if (r && r.ok) {
      st = r.state
      break
    }
  }
  if (steps % 97 !== 0) continue
  const me = steps % 4
  kencode(st, me, x)
  for (let i = 0; i < KFEATURES; i++) if (!(x[i] >= 0 && x[i] <= 1)) throw new Error(`input ${i} is ${x[i]}: out of range`)
  syms.forEach((s, k) => {
    kencode(turned(st, s), me, y)
    for (let i = 0; i < KFEATURES; i++) if (y[i] !== x[maps[k][i]]) throw new Error(`symmetry ${k}: input ${i} differs`)
  })
  checked++
}
if (!checked || !Object.keys(st.x?.knights ?? {}).length) throw new Error('no position to check with')
writeFileSync(new URL('../sim/ksymmetry.json', import.meta.url), JSON.stringify(maps))
console.log(maps.length, 'symmetries of', KFEATURES, 'inputs, checked against the encoder on', checked, 'positions')
