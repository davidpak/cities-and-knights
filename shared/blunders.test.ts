/**
 * The blunder file: moves no bot above Easy may ever make. Each one was seen at the table (or found by looking for
 * a choice left to chance), and stays here for good. Positions come from real bot games, stopped midway.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TOPO } from './board.ts'
import { botAction, brain } from './bot.ts'
import { apply, newGame, viewFor, type GameEvent, type GameState } from './engine.ts'
import { type Progress } from './rules.ts'

function rng(seed: number) {
  let t = seed
  return () => {
    t = (t + 0x6d2b79f5) | 0
    let x = Math.imul(t ^ (t >>> 15), t | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}
const PIPS: Record<number, number> = { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 8: 5, 9: 4, 10: 3, 11: 2, 12: 1 }
const B = brain('expert', 'steady')

/** an expansion game between experts, stopped at someone's turn: after the roll (`main`) or before it (`roll`) */
function midgame(seed: number, turn: number, at: 'main' | 'roll'): GameState {
  let s = newGame([0, 1, 2, 3].map((i) => ({ id: `p${i}`, name: `p${i}` })), seed, { knights: true })
  const rnd = rng(seed)
  for (let steps = 0; steps < 20000 && s.phase.kind !== 'over'; steps++) {
    if (s.turn >= turn && s.phase.kind === at && !s.offers.length && !s.snatch) return s
    let moved = false
    for (let p = 0; p < 4 && !moved; p++) {
      const a = botAction(viewFor(s, p), p, rnd, B)
      if (!a) continue
      const r = apply(s, p, a)
      if (!r.ok && a.type === 'snatch') continue
      assert.ok(r.ok, r.ok ? '' : r.error)
      s = r.state
      moved = true
    }
    if (!moved && s.snatch) s = (apply(s, s.snatch.thief, { type: 'snatchEnd' }) as { state: GameState }).state
  }
  throw new Error('the game ended first')
}

/** the one to move holds just this card: what they do with it (their moves until the card is spent or they turn to something else) */
function withCard(s0: GameState, card: Progress): { s: GameState; before: GameState; events: GameEvent[]; played: boolean } {
  let s = structuredClone(s0)
  const p = s.current
  s.players[p].progress = [{ card, turn: 0 }]
  const before = structuredClone(s)
  const n0 = s.eventCount
  const rnd = rng(7)
  let played = false
  for (let i = 0; i < 6; i++) {
    const a = botAction(viewFor(s, p), p, rnd, B)
    if (!a || (a.type !== 'playProgress' && a.type !== 'pick' && a.type !== 'cancelPick')) break
    if (a.type === 'playProgress' && a.card !== card) break
    const r = apply(s, p, a)
    assert.ok(r.ok, r.ok ? '' : `${JSON.stringify(a)}: ${r.error}`)
    s = r.state
    played = true
    if (s.phase.kind !== 'pick') break
  }
  return { s, before, events: s.events.filter((e) => e.n >= n0), played }
}

/** each player's production in pips (the robber's tile counted too: a swap outlasts it) */
const pipsBy = (s: GameState) =>
  s.players.map((_, i) =>
    Object.entries(s.buildings).reduce((n, [v, b]) => n + (b.owner !== i ? 0 : TOPO.vertices[Number(v)].hexes.reduce((k, h) => k + (PIPS[s.tiles[h].number ?? 0] ?? 0), 0) * (b.kind === 'city' ? 2 : 1)), 0),
  )

const SEEDS = [11, 12, 13, 14, 15, 16, 17, 18]

test('the number swap: never two tokens the same, never one that helps nobody but the others', () => {
  let swaps = 0
  for (const seed of SEEDS) {
    const { s, before, events } = withCard(midgame(seed, 24, 'main'), 'surveyor')
    const sw = events.find((e) => e.k === 'swap') as Extract<GameEvent, { k: 'swap' }> | undefined
    assert.equal(s.phase.kind, 'main', 'the card is finished with, or put back')
    if (!sw) continue
    swaps++
    assert.notEqual(before.tiles[sw.a].number, before.tiles[sw.b].number, `seed ${seed}: swapped ${before.tiles[sw.a].number} with ${before.tiles[sw.b].number}`)
    const p = before.current
    const was = pipsBy(before)
    const is = pipsBy(s)
    const mine = is[p] - was[p]
    const theirs = is.reduce((n, x, i) => n + (i === p ? 0 : x - was[i]), 0)
    assert.ok(mine > 0 || theirs < 0, `seed ${seed}: the swap gained us ${mine} pips and them ${theirs}`)
    assert.ok(mine * 3 - theirs > 0, `seed ${seed}: the swap gained us ${mine} pips and them ${theirs}`)
  }
  assert.ok(swaps >= 4, `the card is used when it helps (${swaps} of ${SEEDS.length} positions)`)
})

test('the envoy: never takes up a road of our own', () => {
  let cuts = 0
  for (const seed of SEEDS) {
    const { s, before, events } = withCard(midgame(seed, 24, 'main'), 'envoy')
    assert.equal(s.phase.kind, 'main')
    const cut = events.find((e) => e.k === 'unroad') as Extract<GameEvent, { k: 'unroad' }> | undefined
    if (!cut) continue
    cuts++
    assert.notEqual(cut.owner, before.current, `seed ${seed}: removed its own road`)
  }
  assert.ok(cuts >= 2, `the card is used when someone else has an open road (${cuts})`)
})

test('the roll of our choosing: played before the roll, on a number that pays us', () => {
  let chosen = 0
  for (const seed of SEEDS) {
    const { s, before, events, played } = withCard(midgame(seed, 24, 'roll'), 'augury')
    const p = before.current
    // (which numbers would bring us anything)
    const pays = new Set<number>()
    for (const [v, b] of Object.entries(before.buildings)) if (b.owner === p) for (const h of TOPO.vertices[Number(v)].hexes) if (before.robber !== h && before.tiles[h].number) pays.add(before.tiles[h].number!)
    if (!pays.size) continue
    assert.ok(played, `seed ${seed}: the card was kept back`)
    const roll = events.find((e) => e.k === 'roll') as Extract<GameEvent, { k: 'roll' }>
    assert.ok(roll && pays.has(roll.dice[0] + roll.dice[1]), `seed ${seed}: chose ${roll && roll.dice[0] + roll.dice[1]}, which brings us nothing`)
    assert.notEqual(s.phase.kind, 'pick')
    chosen++
  }
  assert.ok(chosen >= 6)
})

test('the mason: the wall goes round the city that makes the most', () => {
  let walls = 0
  for (const seed of SEEDS) {
    const s0 = midgame(seed, 40, 'main')
    const p = s0.current
    const open = Object.entries(s0.buildings).filter(([v, b]) => b.owner === p && b.kind === 'city' && s0.x!.walls[Number(v)] === undefined).map(([v]) => Number(v))
    if (open.length < 2 || s0.players[p].pieces.wall === 0) continue
    const { events } = withCard(s0, 'mason')
    const wall = events.find((e) => e.k === 'wall') as Extract<GameEvent, { k: 'wall' }> | undefined
    assert.ok(wall, `seed ${seed}: no wall built`)
    const worth = (v: number) => TOPO.vertices[v].hexes.reduce((k, h) => k + (PIPS[s0.tiles[h].number ?? 0] ?? 0), 0)
    assert.equal(worth(wall.at), Math.max(...open.map(worth)), `seed ${seed}`)
    walls++
  }
  assert.ok(walls >= 1, 'some position had two cities to choose between')
})

test('the spy: takes the best card they hold, not any card', () => {
  for (const seed of SEEDS.slice(0, 4)) {
    const s0 = structuredClone(midgame(seed, 24, 'main'))
    const p = s0.current
    s0.players.forEach((pl, i) => (pl.progress = i === p ? [] : i === (p + 1) % 4 ? [{ card: 'scaffold', turn: 0 }, { card: 'trader', turn: 0 }, { card: 'charter', turn: 0 }] : []))
    const { s, played } = withCard(s0, 'spy')
    assert.ok(played)
    assert.ok(s.players[p].progress.some((m) => m.card === 'trader') || s.x!.merchant?.owner === p, `seed ${seed}: took ${JSON.stringify(s.players[p].progress)}`)
  }
})
