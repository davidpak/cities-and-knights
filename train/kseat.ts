/**
 * The expansion's guided seat: Expert chooses, the network looks over its shoulder (as train/seat.ts does for the
 * base game). Where the network sees another move better by more than a margin, the turn is rehearsed to its end
 * both ways (Expert playing the rest), and the better ending decides.
 */
import { botAction, brain, type Brain } from '../shared/bot.ts'
import { apply, glance, isRequest, victoryPoints, winPoints, type Action, type GameState } from '../shared/engine.ts'
import { GOODS, emptyHand, handSize, hasAll, type Good, type Hand } from '../shared/rules.ts'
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

/** how often the network has had its way this turn (it stops at a dozen: a turn must end), and the swaps it has
 *  put to the table */
export type KMemo = { turn: number; n: number; asked: string[]; looked: string }
export const kmemo = (): KMemo => ({ turn: -1, n: 0, asked: [], looked: '' })
const OVERRULES_A_TURN = 12
const OFFERS_A_TURN = 3

/**
 * How much say the network has in a guided seat, each a chance of winning it must see before overruling Expert
 * (below zero: no say in that):
 *   margin   its own moves
 *   answers  yes or no to a plain offer
 *   offers   offers of its own
 *   discard  which cards go to a seven
 * Written `margin:answers:offers:discard`, the later ones left out when unused ("0.02", "0.02:0.004:0.008:0.004").
 * `most`: how many offers of its own it may make in a turn (three, unless said: fewer at a table with people).
 */
export type KSay = { margin: number; answers: number; offers: number; discard: number; most?: number }
export function ksay(spec: string | number): KSay {
  const [margin = 0.02, answers = -1, offers = -1, discard = -1] = String(spec).split(':').filter((x) => x !== '').map(Number)
  return { margin, answers, offers, discard }
}

/** the table with some hands changed (the rest is shared with `s`, and only read) */
function withHands(s: GameState, hands: Record<number, Hand>): GameState {
  return { ...s, players: s.players.map((pl, i) => (hands[i] ? { ...pl, hand: hands[i] } : pl)) }
}

/**
 * Expert's answer to an offer, unless the network sees it otherwise by more than `by`: a yes that would leave us
 * worse off becomes a no, and a no to cards that would leave us better off becomes a yes (never to someone about
 * to win). Plain offers only: requests and wildcards stay Expert's.
 */
function answer(net: Net, s: GameState, p: number, a: Action & { type: 'acceptOffer' | 'declineOffer' }, by: number): Action {
  const o = s.offers.find((x) => x.id === a.id)
  if (!o || o.any || o.counters || isRequest(o) || !hasAll(s.players[p].hand, o.get)) return a
  const mine = { ...s.players[p].hand }
  const theirs = { ...s.players[o.from].hand }
  for (const g of GOODS) {
    const d = o.give[g] - o.get[g]
    mine[g] += d
    theirs[g] -= d
  }
  const gain = kval(net, withHands(s, { [p]: mine, [o.from]: theirs }), p) - kval(net, s, p)
  let b: Action = a
  if (a.type === 'acceptOffer' && gain < -by) b = { type: 'declineOffer', id: o.id }
  if (a.type === 'declineOffer' && gain > by && victoryPoints(s, o.from, false) < winPoints(s) - 2) b = { type: 'acceptOffer', id: o.id }
  return b !== a && apply(s, p, b).ok ? b : a
}

/** Expert's discard, unless the network's own (a card at a time, each the one it misses least) leaves a table
 *  that looks better by more than `by` */
function discard(net: Net, s: GameState, p: number, a: Action & { type: 'discard' }, by: number): Action {
  const first = apply(s, p, a)
  if (!first.ok) return a
  const hand = { ...s.players[p].hand }
  const cards = emptyHand()
  for (let n = handSize(a.cards); n > 0; n--) {
    let best = -1
    let drop: Good | null = null
    for (const g of GOODS) {
      if (hand[g] <= 0) continue
      hand[g]--
      const v = kval(net, withHands(s, { [p]: hand }), p)
      hand[g]++
      if (v > best) (best = v), (drop = g)
    }
    if (!drop) return a
    hand[drop]--
    cards[drop]++
  }
  const b: Action = { type: 'discard', cards }
  const r = apply(s, p, b)
  return r.ok && kval(net, r.state, p) > kval(net, first.state, p) + by ? b : a
}

/**
 * An offer of the network's own, before Expert's move: a card (or two) for one, put to the table when the hand
 * after it looks better than the hand now by more than `by`. A few a turn, never the same one twice; Expert settles
 * it with whoever says yes.
 */
function swap(net: Net, s: GameState, p: number, m: KMemo, by: number, most = OFFERS_A_TURN): Action | null {
  if (m.asked.length >= most) return null
  const hand = s.players[p].hand
  // (looked at already, with this hand and these offers made: nothing new to find)
  const sig = `${s.turn}:${GOODS.map((g) => hand[g]).join()}:${m.asked.length}`
  if (m.looked === sig) return null
  m.looked = sig
  if (!s.players.some((pl, i) => i !== p && handSize(pl.hand) > 0)) return null
  let best = kval(net, s, p) + by
  let pick: { give: Good; n: number; get: Good } | null = null
  for (const give of GOODS)
    for (const n of [1, 2]) {
      if (hand[give] < n) continue
      for (const get of GOODS) {
        if (get === give || m.asked.includes(`${give}${n}${get}`)) continue
        const v = kval(net, withHands(s, { [p]: { ...hand, [give]: hand[give] - n, [get]: hand[get] + 1 } }), p)
        if (v > best) (best = v), (pick = { give, n, get })
      }
    }
  if (!pick) return null
  m.asked.push(`${pick.give}${pick.n}${pick.get}`)
  const o: Action = { type: 'offerTrade', give: { ...emptyHand(), [pick.give]: pick.n }, get: { ...emptyHand(), [pick.get]: 1 } }
  return apply(s, p, o).ok ? o : null
}

/** Expert's move, or the network's where it sees one better by more than its say (`out.swapped`: one of Expert's
 *  own moves was overruled). `mind`: the Expert whose move it is (its own memory and manner, at a table on the
 *  site); rehearsals use a plain one. */
export function kguided(net: Net, s: GameState, p: number, rnd: () => number, say: KSay, m: KMemo, out?: { swapped: boolean }, mind: Brain = expert): Action | null {
  const { margin } = say
  if (out) out.swapped = false
  const a = botAction(glance(s, p), p, rnd, mind)
  if (m.turn !== s.turn) (m.turn = s.turn), (m.n = 0), (m.asked = []), (m.looked = '')
  if (say.answers >= 0 && a && (a.type === 'acceptOffer' || a.type === 'declineOffer')) return answer(net, s, p, a, say.answers)
  if (say.discard >= 0 && a?.type === 'discard') return discard(net, s, p, a, say.discard)
  if (say.offers >= 0 && a && CHOICE_TYPES.has(a.type) && s.phase.kind === 'main' && s.current === p && !s.offers.length && !s.snatch) {
    const o = swap(net, s, p, m, say.offers, say.most)
    if (o) return o
  }
  if (!a || !CHOICE_TYPES.has(a.type) || s.offers.length || s.snatch || blind(s, a)) return a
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
