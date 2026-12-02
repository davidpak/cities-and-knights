// Writes the board's twelve symmetries (six turns, each also mirrored) as maps over the network's inputs, for the
// learner: npx tsx sim/export-symmetry.ts. A position turned or mirrored is the same position, so each one learned
// from can be seen twelve ways. Checked here against the encoder itself: a real position, turned, encodes to the map.
import { writeFileSync } from 'node:fs'
import { TOPO } from '../shared/board.ts'
import { botAction, brain } from '../shared/bot.ts'
import { apply, newGame, viewFor, type GameState } from '../shared/engine.ts'
import { encode, FEATURES } from '../train/encode.ts'
import { gameFromState, HEXES, VERTS, EDGES, NO, type Game } from '../train/game.ts'

const HEX_F = 8
const VERT_F = 15
const EDGE_F = 4

type Sym = { hex: number[]; vert: number[]; edge: number[] }
const find = (pts: { x: number; y: number }[], x: number, y: number) => {
  const i = pts.findIndex((p) => Math.hypot(p.x - x, p.y - y) < 1e-6)
  if (i < 0) throw new Error('the board is not symmetric about its middle')
  return i
}
const syms: Sym[] = []
for (const mirror of [false, true])
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3
    const turn = (p: { x: number; y: number }) => {
      const x = mirror ? -p.x : p.x
      return [x * Math.cos(a) - p.y * Math.sin(a), x * Math.sin(a) + p.y * Math.cos(a)] as const
    }
    syms.push({
      hex: TOPO.hexes.map((h) => find(TOPO.hexes, ...turn(h))),
      vert: TOPO.vertices.map((v) => find(TOPO.vertices, ...turn(v))),
      edge: TOPO.edges.map((e) => find(TOPO.edges, ...turn(e))),
    })
  }

/** for each input of the turned position, the input of the original it comes from */
const maps = syms.map((s) => {
  const from = Array.from({ length: FEATURES }, (_, i) => i)
  let o = 0
  for (let h = 0; h < HEXES; h++) for (let f = 0; f < HEX_F; f++) from[o + s.hex[h] * HEX_F + f] = o + h * HEX_F + f
  o += HEXES * HEX_F
  for (let v = 0; v < VERTS; v++) for (let f = 0; f < VERT_F; f++) from[o + s.vert[v] * VERT_F + f] = o + v * VERT_F + f
  o += VERTS * VERT_F
  for (let e = 0; e < EDGES; e++) for (let f = 0; f < EDGE_F; f++) from[o + s.edge[e] * EDGE_F + f] = o + e * EDGE_F + f
  return from
})

// the check: a real position from the middle of a game, turned piece by piece, must encode to the mapped inputs
const turned = (g: Game, s: Sym): Game => {
  const put = <T>(xs: T[], to: number[]) => {
    const out = xs.slice()
    xs.forEach((x, i) => (out[to[i]] = x))
    return out
  }
  return { ...g, terrain: put(g.terrain, s.hex), number: put(g.number, s.hex), owner: put(g.owner, s.vert), kind: put(g.kind, s.vert), road: put(g.road, s.edge), robber: s.hex[g.robber], harbors: g.harbors.map(([e, k]) => [s.edge[e], k] as [number, number]) }
}
let st: GameState = newGame([0, 1, 2, 3].map((i) => ({ id: `p${i}`, name: `p${i}` })), 31)
let t = 1
const rnd = () => (t = (t * 16807) % 2147483647) / 2147483647
const B = brain('expert')
for (let steps = 0; steps < 3000 && st.turn < 30; steps++)
  for (let p = 0; p < 4; p++) {
    const a = botAction(viewFor(st, p), p, rnd, B)
    const r = a && apply(st, p, a)
    if (r && r.ok) {
      st = r.state
      break
    }
  }
const g = gameFromState(st)
if (!g.road.some((x) => x !== NO)) throw new Error('no position to check with')
const x = new Float32Array(FEATURES)
const y = new Float32Array(FEATURES)
encode(g, 1, 0, x)
syms.forEach((s, k) => {
  encode(turned(g, s), 1, 0, y)
  for (let i = 0; i < FEATURES; i++) if (y[i] !== x[maps[k][i]]) throw new Error(`symmetry ${k}: input ${i} differs`)
})
writeFileSync(new URL('./symmetry.json', import.meta.url), JSON.stringify(maps))
console.log(maps.length, 'symmetries of', FEATURES, 'inputs, checked against the encoder')
