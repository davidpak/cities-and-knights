/**
 * The expansion, for the learner: what the network sees of a knights game (a position from one player's side, as
 * numbers in [0, 1]), the board's twelve symmetries over those inputs, and the moves a player may choose between.
 * Read straight from the engine's state (the base game has a fast mirror of it, train/game.ts; this has none).
 * Only what the player may know goes in: their own cards, everyone else's counts.
 */
import { TOPO } from '../shared/board.ts'
import {
  activateSpots, canAct, chaseSpots, citySpots, glance, handLimit, improveCost, knightMoves, knightSpots, longestRun, pickTargets, promoteSpots, roadSpots,
  robberSpots, settlementSpots, tradeRatios, victoryPoints, wallSpots, type Action, type GameState, type Phase,
} from '../shared/engine.ts'
import { BARBARIAN_STEPS, CITY_YIELD, COST, GOODS, KNIGHT_COST, PROGRESS_CARDS, RESOURCES, TERRAINS, TRACKS, YIELD, handSize, hasAll, type Good, type Hand, type Progress } from '../shared/rules.ts'

export const HEXES = TOPO.hexes.length
export const VERTS = TOPO.vertices.length
export const EDGES = TOPO.edges.length

export const HEX_F = 6 + 1 + 1 + 4
export const VERT_F = 6 + 8 + 1 + 1 + 3 + 6
export const EDGE_F = 4
const PLAYER_F = 51
const ME_F = 8 + PROGRESS_CARDS.length + 7 + 7 + 3 + 3 + 3
const PHASES: Phase['kind'][] = ['setup', 'roll', 'discard', 'robber', 'steal', 'main', 'roadBuilding', 'pick', 'progressDiscard', 'payback', 'aqueduct', 'pillage', 'over']
const GLOBAL_F = 8 + 3 + PHASES.length + 4 + 2 + 8 + 2 + PROGRESS_CARDS.length + 1

export const KFEATURES = HEXES * HEX_F + VERTS * VERT_F + EDGES * EDGE_F + 4 * PLAYER_F + ME_F + GLOBAL_F

const PIPS: Record<number, number> = { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 8: 5, 9: 4, 10: 3, 11: 2, 12: 1 }
const HARBOR_IDX: Record<string, number> = { lumber: 0, brick: 1, wool: 2, grain: 3, ore: 4, any: 5 }
const min1 = (x: number) => Math.min(x, 1)
const short = (h: Hand, cost: Partial<Hand>) => GOODS.reduce((n, g) => n + Math.max((cost[g] ?? 0) - h[g], 0), 0)

/** the position as `me` sees it */
export function kencode(s: GameState, me: number, out: Float32Array): void {
  out.fill(0)
  const x = s.x
  if (!x) throw new Error('not a knights game')
  const n = s.players.length
  const rel = (p: number) => (p + n - me) % n
  let o = 0
  // tiles
  for (let h = 0; h < HEXES; h++) {
    const t = s.tiles[h]
    out[o + TERRAINS.indexOf(t.terrain)] = 1
    out[o + 6] = (PIPS[t.number ?? 0] ?? 0) / 5
    out[o + 7] = s.robber === h ? 1 : 0
    if (x.merchant?.hex === h) out[o + 8 + rel(x.merchant.owner)] = 1
    o += HEX_F
  }
  // corners
  const harbor = Array<number>(VERTS).fill(6)
  for (const h of s.harbors) {
    const e = TOPO.edges[h.edge]
    harbor[e.a] = harbor[e.b] = HARBOR_IDX[h.kind]
  }
  const metro: Record<number, number> = {}
  TRACKS.forEach((t, i) => {
    const v = x.metropolis[t]
    if (v !== null) metro[v] = i
  })
  for (let v = 0; v < VERTS; v++) {
    if (harbor[v] < 6) out[o + harbor[v]] = 1
    const b = s.buildings[v]
    const k = x.knights[v]
    if (b) out[o + 6 + (b.kind === 'city' ? 4 : 0) + rel(b.owner)] = 1
    else if (!k && TOPO.vertices[v].neighbors.every((u) => s.buildings[u] === undefined)) out[o + 14] = 1
    if (x.walls[v] !== undefined) out[o + 15] = 1
    if (metro[v] !== undefined) out[o + 16 + metro[v]] = 1
    if (k) {
      out[o + 19 + rel(k.owner)] = 1
      out[o + 23] = k.level / 3
      out[o + 24] = k.active ? 1 : 0
    }
    o += VERT_F
  }
  // sides
  for (let e = 0; e < EDGES; e++) {
    if (s.roads[e] !== undefined) out[o + rel(s.roads[e])] = 1
    o += EDGE_F
  }
  // what each player has on the board
  const prod = s.players.map(() => GOODS.map(() => 0))
  const cities = s.players.map(() => 0)
  const loose = s.players.map(() => 0)
  for (const [vs, b] of Object.entries(s.buildings)) {
    const v = Number(vs)
    if (b.kind === 'city') {
      cities[b.owner]++
      if (metro[v] === undefined) loose[b.owner]++
    }
    for (const h of TOPO.vertices[v].hexes) {
      const t = s.tiles[h]
      if (t.terrain === 'desert' || h === s.robber) continue
      const pp = PIPS[t.number ?? 0] ?? 0
      if (b.kind === 'city') for (const [g, k] of Object.entries(CITY_YIELD[t.terrain])) prod[b.owner][GOODS.indexOf(g as Good)] += pp * (k ?? 0)
      else prod[b.owner][GOODS.indexOf(YIELD[t.terrain])] += pp
    }
  }
  const ready = s.players.map(() => 0)
  const strength = s.players.map(() => 0)
  const count = s.players.map(() => 0)
  for (const k of Object.values(x.knights)) {
    count[k.owner]++
    strength[k.owner] += k.level
    if (k.active) ready[k.owner] += k.level
  }
  const top = Math.max(...ready)
  const least = Math.min(...ready.filter((_, p) => loose[p] > 0), 99)
  // players, me first
  for (let k = 0; k < 4; k++) {
    if (k >= n) {
      o += PLAYER_F
      continue
    }
    const p = (me + k) % n
    const pl = s.players[p]
    const size = handSize(pl.hand)
    out[o] = 1
    out[o + 1] = victoryPoints(s, p) / 13
    out[o + 2] = min1(size / 20)
    out[o + 3] = min1(pl.progress.length / 4)
    out[o + 4] = pl.pieces.road / 15
    out[o + 5] = pl.pieces.settlement / 5
    out[o + 6] = pl.pieces.city / 4
    out[o + 7] = s.longestRoad === p ? 1 : 0
    out[o + 8] = min1(longestRun(s, p) / 15)
    for (let g = 0; g < 8; g++) out[o + 9 + g] = min1(prod[p][g] / 15)
    const rt = tradeRatios(s, p)
    GOODS.forEach((g, i) => {
      out[o + 17 + i] = rt[g] === 2 ? 1 : 0
      out[o + 25 + i] = rt[g] === 3 ? 1 : 0
    })
    TRACKS.forEach((t, i) => {
      out[o + 33 + i] = x.levels[p][t] / 5
      const v = x.metropolis[t]
      out[o + 36 + i] = v !== null && s.buildings[v]?.owner === p ? 1 : 0
    })
    out[o + 39] = min1(x.defenders[p] / 3)
    out[o + 40] = min1(ready[p] / 8)
    out[o + 41] = min1(strength[p] / 8)
    out[o + 42] = count[p] / 6
    out[o + 43] = Object.values(x.walls).filter((w) => w === p).length / 3
    out[o + 44] = size > handLimit(s, p) ? 1 : 0
    out[o + 45] = x.merchant?.owner === p ? 1 : 0
    out[o + 46] = x.points[p].length / 2
    out[o + 47] = loose[p] / 4
    out[o + 48] = cities[p] / 4
    out[o + 49] = top > 0 && ready[p] === top ? 1 : 0
    out[o + 50] = loose[p] > 0 && ready[p] === least ? 1 : 0
    o += PLAYER_F
  }
  // me: my cards, and what I could do with them this moment
  const pl = s.players[me]
  const hand = pl.hand
  GOODS.forEach((g, i) => (out[o + i] = min1(hand[g] / 10)))
  o += 8
  for (const c of pl.progress) out[o + PROGRESS_CARDS.indexOf(c.card)] = min1(out[o + PROGRESS_CARDS.indexOf(c.card)] + 0.5)
  o += PROGRESS_CARDS.length
  const settle = settlementSpots({ ...s, phase: { kind: 'main' } }, me).length
  const can: [Partial<Hand>, boolean][] = [
    [COST.road, pl.pieces.road > 0],
    [COST.settlement, pl.pieces.settlement > 0 && settle > 0],
    [COST.city, pl.pieces.city > 0 && citySpots(s, me).length > 0],
    [KNIGHT_COST.knight, pl.pieces.knight[1] > 0],
    [KNIGHT_COST.promote, promoteSpots(s, me).length > 0],
    [KNIGHT_COST.activate, activateSpots(s, me).length > 0],
    [KNIGHT_COST.wall, wallSpots(s, me).length > 0],
  ]
  can.forEach(([cost, piece], i) => {
    const d = short(hand, cost)
    out[o + i] = d === 0 && piece ? 1 : 0
    out[o + 7 + i] = d / 5
  })
  o += 14
  TRACKS.forEach((t, i) => {
    const cost = improveCost(s, me, t)
    if (!cost) return
    const d = short(hand, cost)
    out[o + i] = d === 0 ? 1 : 0
    out[o + 3 + i] = d / 5
  })
  o += 6
  out[o] = Math.min(settle, 3) / 3
  out[o + 1] = Math.min(Object.entries(x.knights).filter(([v, k]) => k.owner === me && canAct(s, Number(v))).length, 3) / 3
  out[o + 2] = 'owed' in s.phase && me in s.phase.owed ? 1 : 0
  o += 3
  // the bank, the piles, the phase, whose turn, the barbarians
  GOODS.forEach((g, i) => (out[o + i] = s.bank[g] / (i < 5 ? 19 : 12)))
  o += 8
  TRACKS.forEach((t, i) => (out[o + i] = x.decks[t].length / 18))
  o += 3
  out[o + PHASES.indexOf(s.phase.kind)] = 1
  o += PHASES.length
  out[o + rel(s.current)] = 1
  o += 4
  out[o] = min1(s.turn / 200)
  out[o + 1] = s.phase.kind === 'setup' && s.phase.round === 2 ? 1 : 0
  o += 2
  const island = cities.reduce((a, b) => a + b, 0)
  const guard = ready.reduce((a, b) => a + b, 0)
  out[o] = x.barbarian / BARBARIAN_STEPS
  out[o + 1] = x.attacks === 0 ? 1 : 0
  out[o + 2] = min1(x.attacks / 5)
  out[o + 3] = island / 16
  out[o + 4] = min1(guard / 16)
  out[o + 5] = guard >= island ? 1 : 0
  out[o + 6] = x.charter?.p === me && x.charter.turn === s.turn ? 1 : 0
  out[o + 7] = x.scaffold?.p === me && x.scaffold.turn === s.turn ? 1 : 0
  o += 8
  out[o] = s.phase.kind === 'roadBuilding' ? s.phase.left / 2 : 0
  out[o + 1] = s.phase.kind === 'pick' ? min1((s.phase.step + 1) / 2) : 0
  o += 2
  if (s.phase.kind === 'pick') out[o + PROGRESS_CARDS.indexOf(s.phase.card)] = 1
  o += PROGRESS_CARDS.length
  out[o] = s.dice ? (s.dice[0] + s.dice[1] === 7 ? 1 : 0) : 0
  o += 1
  if (o !== KFEATURES) throw new Error(`kencode wrote ${o}, expected ${KFEATURES}`)
}

// ---------------------------------------------------------------- the board's symmetries

export type Sym = { hex: number[]; vert: number[]; edge: number[] }

/** the twelve ways the board maps onto itself (six turns, each also mirrored): where each tile, corner and side goes */
export function boardSyms(): Sym[] {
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
        const px = mirror ? -p.x : p.x
        return [px * Math.cos(a) - p.y * Math.sin(a), px * Math.sin(a) + p.y * Math.cos(a)] as const
      }
      syms.push({
        hex: TOPO.hexes.map((h) => find(TOPO.hexes, ...turn(h))),
        vert: TOPO.vertices.map((v) => find(TOPO.vertices, ...turn(v))),
        edge: TOPO.edges.map((e) => find(TOPO.edges, ...turn(e))),
      })
    }
  return syms
}

/** a symmetry over the network's inputs: for each input of the turned position, the input of the original it is */
export function inputMap(s: Sym): number[] {
  const from = Array.from({ length: KFEATURES }, (_, i) => i)
  let o = 0
  for (let h = 0; h < HEXES; h++) for (let f = 0; f < HEX_F; f++) from[o + s.hex[h] * HEX_F + f] = o + h * HEX_F + f
  o += HEXES * HEX_F
  for (let v = 0; v < VERTS; v++) for (let f = 0; f < VERT_F; f++) from[o + s.vert[v] * VERT_F + f] = o + v * VERT_F + f
  o += VERTS * VERT_F
  for (let e = 0; e < EDGES; e++) for (let f = 0; f < EDGE_F; f++) from[o + s.edge[e] * EDGE_F + f] = o + e * EDGE_F + f
  return from
}

/** the table turned or mirrored (to check the maps against the encoder) */
export function turned(s: GameState, m: Sym): GameState {
  const keys = <T>(r: Record<number, T>, to: number[]) => Object.fromEntries(Object.entries(r).map(([k, v]) => [to[Number(k)], v])) as Record<number, T>
  const x = s.x!
  const tiles = s.tiles.slice()
  s.tiles.forEach((t, i) => (tiles[m.hex[i]] = t))
  return {
    ...s,
    tiles,
    robber: m.hex[s.robber],
    harbors: s.harbors.map((h) => ({ ...h, edge: m.edge[h.edge] })),
    buildings: keys(s.buildings, m.vert),
    roads: keys(s.roads, m.edge),
    x: {
      ...x,
      knights: keys(x.knights, m.vert),
      walls: keys(x.walls, m.vert),
      metropolis: Object.fromEntries(TRACKS.map((t) => [t, x.metropolis[t] === null ? null : m.vert[x.metropolis[t]!]])) as typeof x.metropolis,
      merchant: x.merchant ? { ...x.merchant, hex: m.hex[x.merchant.hex] } : null,
    },
  }
}

// ---------------------------------------------------------------- the moves to choose between

/** cards whose outcome hangs on chance or on hands unseen: played by Expert's lights, never rehearsed */
const BLIND_PLAY = new Set<Progress>(['caravan', 'feast'])
// (the roll of our choosing still throws the event die)
const BLIND_PICK = new Set<Progress>(['bargain', 'sheriff', 'corner', 'guild', 'augury'])

/** a move whose result the mover can't know beforehand (the dice, a card taken unseen) */
export function blind(s: GameState, a: Action): boolean {
  if (a.type === 'roll' || a.type === 'steal' || a.type === 'snatch') return true
  if (a.type === 'playProgress') return BLIND_PLAY.has(a.card)
  if (a.type === 'pick') return s.phase.kind === 'pick' && BLIND_PICK.has(s.phase.card)
  return false
}

/** p's own choices where the game stands (not the dice, the to and fro of offers, or a discard: those have their
 *  own ways). More than the rules allow in places: the engine has the last word (`apply`). */
export function choices(s: GameState, p: number): Action[] {
  const ph = s.phase
  const out: Action[] = []
  const pl = s.players[p]
  const hand = pl.hand
  if (ph.kind === 'pillage') return (ph.owed[p] ?? []).map((vertex) => ({ type: 'pillage', vertex }))
  if (ph.kind === 'aqueduct') return ph.owed[p] ? RESOURCES.map((r) => ({ type: 'aqueduct', r })) : []
  if (ph.kind === 'progressDiscard') return ph.owed[p] ? [...new Set(pl.progress.map((c) => c.card))].map((card) => ({ type: 'discardProgress', card })) : []
  if (p !== s.current) return out
  switch (ph.kind) {
    case 'setup':
      if (ph.step === 'settlement') for (const vertex of settlementSpots(s, p)) out.push({ type: 'buildSettlement', vertex })
      else for (const edge of roadSpots(s, p)) out.push({ type: 'buildRoad', edge })
      return out
    case 'robber':
      return robberSpots(s).map((hex) => ({ type: 'moveRobber', hex }))
    case 'roadBuilding':
      return roadSpots(s, p).map((edge) => ({ type: 'buildRoad', edge }))
    case 'pick':
      return pickTargets(glance(s, p), p).map((target) => ({ type: 'pick', target }))
    case 'main': {
      if (pl.pieces.road > 0 && hasAll(hand, COST.road)) for (const edge of roadSpots(s, p)) out.push({ type: 'buildRoad', edge })
      if (pl.pieces.settlement > 0 && hasAll(hand, COST.settlement)) for (const vertex of settlementSpots(s, p)) out.push({ type: 'buildSettlement', vertex })
      if (pl.pieces.city > 0 && hasAll(hand, COST.city)) for (const vertex of citySpots(s, p)) out.push({ type: 'buildCity', vertex })
      if (pl.pieces.knight[1] > 0 && hasAll(hand, KNIGHT_COST.knight)) for (const vertex of knightSpots(s, p)) out.push({ type: 'buildKnight', vertex })
      if (hasAll(hand, KNIGHT_COST.promote)) for (const vertex of promoteSpots(s, p)) out.push({ type: 'promoteKnight', vertex })
      if (hasAll(hand, KNIGHT_COST.activate)) for (const vertex of activateSpots(s, p)) out.push({ type: 'activateKnight', vertex })
      if (hasAll(hand, KNIGHT_COST.wall)) for (const vertex of wallSpots(s, p)) out.push({ type: 'buildWall', vertex })
      for (const [vs, k] of Object.entries(s.x?.knights ?? {})) {
        const from = Number(vs)
        if (k.owner === p && canAct(s, from)) for (const to of knightMoves(s, from)) out.push({ type: 'moveKnight', from, to })
      }
      for (const from of chaseSpots(s, p)) out.push({ type: 'chaseRobber', from })
      for (const track of TRACKS) {
        const cost = improveCost(s, p, track)
        if (cost && hasAll(hand, cost)) out.push({ type: 'improve', track })
      }
      const rt = tradeRatios(s, p)
      for (const give of GOODS) if (hand[give] >= rt[give]) for (const get of GOODS) if (get !== give && s.bank[get] > 0) out.push({ type: 'bankTrade', give, get })
      for (const card of new Set(pl.progress.map((c) => c.card))) out.push({ type: 'playProgress', card })
      out.push({ type: 'endTurn' })
      return out
    }
  }
  return out
}

/** the kinds of move `choices` lists: what a guided seat may overrule, and what a game's positions are kept from */
export const CHOICE_TYPES = new Set<Action['type']>([
  'buildSettlement', 'buildRoad', 'buildCity', 'moveRobber', 'bankTrade', 'endTurn', 'buildKnight', 'promoteKnight', 'activateKnight', 'moveKnight', 'chaseRobber',
  'buildWall', 'improve', 'playProgress', 'pick', 'discardProgress', 'pillage', 'aqueduct',
])
