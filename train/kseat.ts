/**
 * The expansion's guided seat: Expert chooses, the network looks over its shoulder (as train/seat.ts does for the
 * base game). Where the network sees another move better by more than a margin, the turn is rehearsed to its end
 * both ways (Expert playing the rest), and the better ending decides.
 */
import { botAction, brain } from '../shared/bot.ts'
import { apply, glance, type Action, type GameState } from '../shared/engine.ts'
import { blind, choices, CHOICE_TYPES, kencode, KFEATURES } from './knights.ts'
import { value, type Net } from './net.ts'

const expert = brain('expert')
const X = new Float32Array(KFEATURES)

/** how good the table is for p: 1 or 0 once the game is over, else the network's chance */
export function kval(net: Net, s: GameState, p: number): number {
  if (s.phase.kind === 'over') return s.phase.winner === p ? 1 : 0
  kencode(s, p, X)
  return value(net, X, s.players.length)
}

/** the moves in a turn that wait on someone else, or on a moment (a rehearsal of the turn stops short of them) */
const WAITS = new Set(['offerTrade', 'cancelOffer', 'confirmTrade', 'acceptOffer', 'declineOffer', 'counter', 'snatch', 'catch', 'payback'])

/** the table once p's turn is done, Expert playing the rest of it from `s` (reached by move `a`). Moves whose
 *  outcome p couldn't know are left out: the rehearsal must not see what the player can't. */
function turnOut(s: GameState, p: number, a: Action): GameState {
  for (let i = 0; i < 24 && a.type !== 'endTurn' && s.phase.kind !== 'over' && s.current === p; i++) {
    let b = botAction(glance(s, p), p, () => 0.5, expert)
    if (!b || WAITS.has(b.type) || blind(s, b)) {
      if (s.phase.kind !== 'main') break
      b = { type: 'endTurn' }
    }
    const r = apply(s, p, b)
    if (!r.ok) break
    s = r.state
    if (b.type === 'endTurn') break
  }
  return s
}

/** how often the network has had its way this turn (it stops at a dozen: a turn must end) */
export type KMemo = { turn: number; n: number }
export const kmemo = (): KMemo => ({ turn: -1, n: 0 })
const OVERRULES_A_TURN = 12

/** Expert's move, or the network's where it sees one better by more than `margin` (`out.swapped` says which) */
export function kguided(net: Net, s: GameState, p: number, rnd: () => number, margin: number, m: KMemo, out?: { swapped: boolean }): Action | null {
  if (out) out.swapped = false
  const a = botAction(glance(s, p), p, rnd, expert)
  if (!a || !CHOICE_TYPES.has(a.type) || s.offers.length || s.snatch || blind(s, a)) return a
  if (m.turn !== s.turn) (m.turn = s.turn), (m.n = 0)
  if (m.n >= OVERRULES_A_TURN) return a
  const first = apply(s, p, a)
  if (!first.ok) return a
  const mine = kval(net, first.state, p)
  const key = JSON.stringify(a)
  const better: { b: Action; v: number; s: GameState }[] = []
  for (const b of choices(s, p)) {
    if (blind(s, b) || JSON.stringify(b) === key) continue
    const r = apply(s, p, b)
    if (!r.ok) continue
    const v = kval(net, r.state, p)
    if (v > mine + margin) better.push({ b, v, s: r.state })
  }
  if (!better.length) return a
  let best = kval(net, turnOut(first.state, p, a), p) + margin
  let move = a
  for (const c of better.sort((x, y) => y.v - x.v).slice(0, 3)) {
    const v = kval(net, turnOut(c.s, p, c.b), p)
    if (v > best) {
      best = v
      move = c.b
    }
  }
  if (move !== a) {
    m.n++
    if (out) out.swapped = true
  }
  return move
}
