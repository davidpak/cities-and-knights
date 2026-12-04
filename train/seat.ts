/**
 * A network's seat at the real table: its move whenever it has one to make. The network itself (train/agent.ts)
 * chooses among its own moves; here it also trades with the other players, judged the same way: a trade is good
 * when the position after it looks better to the network than the position without it.
 *   - an offer to us: taken when it leaves us clearly better off (never from someone about to win)
 *   - on our turn: one card for one (then two for one) offered to the table, when holding the other card would
 *     beat the best move we have now; settled with whoever said yes and is furthest from winning
 */
import { type Action, type GameState } from '../shared/engine.ts'
import { botAction, brain, type Brain } from '../shared/bot.ts'
import { apply, glance } from '../shared/engine.ts'
import { decideV, editable, legalMoves, moveValue, val, TRADES_A_TURN } from './agent.ts'
import { gameFromState, handSize, victoryPoints, RES, WIN_POINTS } from './game.ts'
import { type Net } from './net.ts'

/** what a seat remembers through a game */
export type Memo = { trades: { turn: number; count: number }; asked: { turn: number; keys: string[] }; trading: boolean; looked?: string }
export const memo = (trading = true): Memo => ({ trades: { turn: -1, count: 0 }, asked: { turn: -1, keys: [] }, trading })

/** how much better a trade must leave us before we take one offered, or offer one (chance of winning) */
const TAKE = 0.004
const OFFER = 0.008
const OFFERS_A_TURN = 3

const count = (h: Record<string, number>, r: string) => h[r] ?? 0

export function seatMove(net: Net, s: GameState, p: number, m: Memo): Action | null {
  const ph = s.phase
  if (ph.kind === 'over') return null
  if (ph.kind === 'main') {
    // an offer waiting for our answer
    const o = s.offers.find((x) => x.from !== p && (x.to === undefined || x.to === p) && !x.accepted.includes(p) && !x.declined.includes(p))
    if (o) {
      const no: Action = { type: 'declineOffer', id: o.id }
      const giveN = RES.reduce((n, r) => n + count(o.give, r), 0)
      // (requests and wildcards: not for us yet)
      if (!m.trading || !giveN || o.any || o.counters) return no
      const g = gameFromState(s)
      if (RES.some((r, i) => g.players[p].hand[i] < count(o.get, r))) return no
      if (victoryPoints(g, o.from, false) >= WIN_POINTS - 2) return no
      const after = editable(g)
      RES.forEach((r, i) => {
        const d = count(o.give, r) - count(o.get, r)
        after.players[p].hand[i] += d
        after.players[o.from].hand[i] -= d
      })
      return val(net, after, p, 0) > val(net, g, p, 0) + TAKE ? { type: 'acceptOffer', id: o.id } : no
    }
    // our own offer: settle it, take it back, or wait for the answers
    const mine = s.offers.find((x) => x.from === p)
    if (mine) {
      if (mine.accepted.length) {
        const g = gameFromState(s)
        const who = mine.accepted.reduce((a, b) => (victoryPoints(g, b, false) < victoryPoints(g, a, false) ? b : a))
        return { type: 'confirmTrade', id: mine.id, with: who }
      }
      const asked = s.players.map((_, i) => i).filter((i) => i !== p && (mine.to === undefined || i === mine.to))
      return asked.every((i) => mine.declined.includes(i)) ? { type: 'cancelOffer', id: mine.id } : null
    }
  }
  if (ph.kind === 'discard' ? !(ph.owed[p] > 0) : s.current !== p) return null
  const { move, v } = decideV(s, p, net, m.trades)
  if (m.trading && ph.kind === 'main' && !s.offers.length) {
    if (m.asked.turn !== s.turn) m.asked = { turn: s.turn, keys: [] }
    if (m.asked.keys.length < OFFERS_A_TURN) {
      const g = gameFromState(s)
      const others = g.players.map((_, i) => i).filter((i) => i !== p && handSize(g, i) > 0)
      let best = v + OFFER
      let offer: { give: number; n: number; get: number } | null = null
      if (others.length)
        for (let give = 0; give < 5; give++)
          for (const n of [1, 2]) {
            if (g.players[p].hand[give] < n) continue
            for (let get = 0; get < 5; get++) {
              if (get === give || m.asked.keys.includes(`${give}${n}${get}`)) continue
              const after = editable(g)
              after.players[p].hand[give] -= n
              after.players[p].hand[get] += 1
              const x = val(net, after, p, 0)
              if (x > best) {
                best = x
                offer = { give, n, get }
              }
            }
          }
      if (offer) {
        m.asked.keys.push(`${offer.give}${offer.n}${offer.get}`)
        const hand = (r: number, n: number) => ({ lumber: 0, brick: 0, wool: 0, grain: 0, ore: 0, paper: 0, cloth: 0, coin: 0, [RES[r]]: n })
        return { type: 'offerTrade', give: hand(offer.give, offer.n), get: hand(offer.get, 1) }
      }
    }
  }
  if (move.type === 'bankTrade') m.trades = m.trades.turn === s.turn ? { turn: s.turn, count: m.trades.count + 1 } : { turn: s.turn, count: 1 }
  return move
}

// ---------------------------------------------------------------- Expert, with the network looking over its shoulder

const expert = brain('expert')
/** the moves the network may overrule (a player's own choice among the moves train/agent.ts knows) */
const OWN = new Set(['buildSettlement', 'buildRoad', 'buildCity', 'roll', 'moveRobber', 'buyCard', 'playKnight', 'playRoadBuilding', 'playYearOfPlenty', 'playMonopoly', 'bankTrade', 'endTurn'])

/** the moves in a turn that wait on someone else, or on a moment (a rehearsal of the turn stops short of them) */
const WAITS = new Set(['offerTrade', 'cancelOffer', 'confirmTrade', 'acceptOffer', 'declineOffer', 'counter', 'snatch', 'catch', 'payback'])

/** the table once p's turn is done, Expert playing the rest of it after move `a` (null if the engine refuses `a`) */
function turnOut(s0: GameState, p: number, a: Action): GameState | null {
  const first = apply(s0, p, a)
  if (!first.ok) return null
  let s = first.state
  for (let i = 0; i < 16 && a.type !== 'endTurn' && s.phase.kind !== 'over' && s.current === p; i++) {
    let b = botAction(glance(s, p), p, () => 0.5, expert)
    if (!b || WAITS.has(b.type)) {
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

/** how that table looks to p. A card bought on the way is counted, its kind not shown: the rehearsal drew it, but
 *  the player couldn't know which it would be. */
function outValue(net: Net, s: GameState, p: number, turn: number): number {
  const g = gameFromState(s)
  const fresh = g.players[p].cards.filter((c) => c[1] === turn).length
  if (fresh && g.phase.kind !== 'over') {
    g.players[p] = { ...g.players[p], cards: g.players[p].cards.filter((c) => c[1] !== turn) }
    g.pileLen += fresh
  }
  return val(net, g, p, fresh)
}

/**
 * How much say the network has in a guided seat, each a chance of winning it must see before overruling Expert
 * (below zero: no say in that):
 *   margin   its own moves (building, the robber, cards, the bank)
 *   answers  yes or no to a plain offer
 *   offers   offers of its own
 *   settle   calling off a swap Expert offered
 *   discard  which cards go to a seven
 * Written `margin:answers:offers:settle:discard`, the later ones left out when unused ("0.01", "0.01:0.004:0.008").
 * `most`: how many offers of its own it may make in a turn (three, unless said: fewer at a table with people).
 */
export type Say = { margin: number; answers: number; offers: number; settle: number; discard: number; most?: number }
export function say(spec: string | number): Say {
  const [margin = 0.01, answers = -1, offers = -1, settle = -1, discard = -1] = String(spec).split(':').filter((x) => x !== '').map(Number)
  return { margin, answers, offers, settle, discard }
}

/**
 * Expert's answer to an offer, unless the network sees it otherwise by more than `by` (a chance of winning): a yes
 * that would leave us worse off becomes a no, and a no to cards that would leave us better off becomes a yes (never
 * to someone about to win). Plain offers only: requests and wildcards stay Expert's.
 */
function answer(net: Net, s: GameState, p: number, a: Action & { type: 'acceptOffer' | 'declineOffer' }, by: number): Action {
  const o = s.offers.find((x) => x.id === a.id)
  if (!o || o.any || o.counters || !RES.some((r) => count(o.give, r) > 0)) return a
  const g = gameFromState(s)
  if (RES.some((r, i) => g.players[p].hand[i] < count(o.get, r))) return a
  const after = editable(g)
  RES.forEach((r, i) => {
    const d = count(o.give, r) - count(o.get, r)
    after.players[p].hand[i] += d
    after.players[o.from].hand[i] -= d
  })
  const gain = val(net, after, p, 0) - val(net, g, p, 0)
  if (a.type === 'acceptOffer') return gain < -by ? { type: 'declineOffer', id: o.id } : a
  return gain > by && victoryPoints(g, o.from, false) < WIN_POINTS - 2 ? { type: 'acceptOffer', id: o.id } : a
}

/** Expert about to settle its own offer with someone: called off when the network sees the swap leaving us worse
 *  off by more than `by` (plain offers only) */
function settle(net: Net, s: GameState, p: number, a: Action & { type: 'confirmTrade' }, by: number): Action {
  const o = s.offers.find((x) => (a.id === undefined ? x.from === p : x.id === a.id))
  if (!o || o.from !== p || o.any || o.counters || !RES.some((r) => count(o.give, r) > 0)) return a
  const g = gameFromState(s)
  const after = editable(g)
  RES.forEach((r, i) => {
    const d = count(o.get, r) - count(o.give, r)
    after.players[p].hand[i] += d
    after.players[a.with].hand[i] -= d
  })
  return val(net, after, p, 0) < val(net, g, p, 0) - by ? { type: 'cancelOffer', id: o.id } : a
}

/** Expert's discard, unless the network's own choice (a card at a time, each the one it misses least) leaves a
 *  hand that looks better by more than `by` */
function discard(net: Net, s: GameState, p: number, a: Action & { type: 'discard' }, m: Memo, by: number): Action {
  const g = gameFromState(s)
  const after = editable(g)
  RES.forEach((r, i) => {
    after.players[p].hand[i] -= count(a.cards, r)
    after.bank[i] += count(a.cards, r)
  })
  const own = decideV(s, p, net, m.trades)
  return own.move.type === 'discard' && own.v > val(net, after, p, 0) + by ? own.move : a
}

/**
 * An offer of the network's own, before Expert's move: a card (or two) for one, put to the table when the hand after
 * it looks better than the hand now by more than `by`. A few a turn, never the same one twice; Expert settles it
 * with whoever says yes.
 */
function swap(net: Net, s: GameState, p: number, m: Memo, by: number, most = OFFERS_A_TURN): Action | null {
  if (m.asked.turn !== s.turn) m.asked = { turn: s.turn, keys: [] }
  if (m.asked.keys.length >= most) return null
  const g = gameFromState(s)
  const mine = g.players[p].hand
  // (looked at already, with this hand and these offers made: nothing new to find)
  const sig = `${s.turn}:${mine.join()}:${m.asked.keys.length}`
  if (m.looked === sig) return null
  m.looked = sig
  if (!g.players.some((_, i) => i !== p && handSize(g, i) > 0)) return null
  let best = val(net, g, p, 0) + by
  let pick: { give: number; n: number; get: number } | null = null
  for (let give = 0; give < 5; give++)
    for (const n of [1, 2]) {
      if (mine[give] < n) continue
      for (let get = 0; get < 5; get++) {
        if (get === give || m.asked.keys.includes(`${give}${n}${get}`)) continue
        const after = editable(g)
        after.players[p].hand[give] -= n
        after.players[p].hand[get] += 1
        const x = val(net, after, p, 0)
        if (x > best) {
          best = x
          pick = { give, n, get }
        }
      }
    }
  if (!pick) return null
  m.asked.keys.push(`${pick.give}${pick.n}${pick.get}`)
  const hand = (r: number, n: number) => ({ lumber: 0, brick: 0, wool: 0, grain: 0, ore: 0, paper: 0, cloth: 0, coin: 0, [RES[r]]: n })
  const o: Action = { type: 'offerTrade', give: hand(pick.give, pick.n), get: hand(pick.get, 1) }
  return apply(s, p, o).ok ? o : null
}

/**
 * Today's Expert chooses; the network may overrule it. Each move the seat could make instead is judged by the
 * network, and those that look better than Expert's by more than `margin` (a chance of winning) are put to a
 * second test: the turn is rehearsed to its end both ways, Expert playing out the rest, and the two tables that
 * leaves are compared. (Judged straight after the move, ending the turn with cards in hand looked as good as
 * building with them: the network knows the end of a turn best, so that is where the comparison is made.)
 * A move is taken in Expert's place only when it wins that comparison by the margin too. With a wide margin this
 * is Expert itself; as the network learns, the margin can come down.
 * Steals and the moment to roll stay Expert's, and so do trading and discards unless `say` gives the network a
 * voice in them. `out.swapped` says whether the network overruled one of Expert's own moves.
 * `mind`: the Expert whose move it is (its own memory and manner, at a table on the site); rehearsals use a plain one.
 */
export function guidedMove(net: Net, s: GameState, p: number, rnd: () => number, m: Memo, say: Say, out?: { swapped: boolean }, mind: Brain = expert): Action | null {
  const { margin } = say
  if (out) out.swapped = false
  const a = botAction(glance(s, p), p, rnd, mind)
  if (say.answers >= 0 && a && (a.type === 'acceptOffer' || a.type === 'declineOffer')) return answer(net, s, p, a, say.answers)
  if (say.settle >= 0 && a?.type === 'confirmTrade') return settle(net, s, p, a, say.settle)
  if (say.discard >= 0 && a?.type === 'discard') return discard(net, s, p, a, m, say.discard)
  if (say.offers >= 0 && a && OWN.has(a.type) && s.phase.kind === 'main' && s.current === p && !s.offers.length && !s.snatch) {
    const o = swap(net, s, p, m, say.offers, say.most)
    if (o) return o
  }
  if (!a || !OWN.has(a.type) || s.offers.length || s.current !== p || s.snatch || s.phase.kind === 'roll') return a
  const g = gameFromState(s)
  const mine = moveValue(net, s, g, p, a)
  if (mine === null) return a
  let moves = legalMoves(g, p)
  if (m.trades.turn === s.turn && m.trades.count >= TRADES_A_TURN) moves = moves.filter((x) => x.type !== 'bankTrade')
  // the first test: better at a glance, by the margin (the best three go on)
  const key = JSON.stringify(a)
  const better: { b: Action; v: number }[] = []
  for (const b of moves) {
    if (JSON.stringify(b) === key) continue
    const v = moveValue(net, s, g, p, b)
    if (v !== null && v > mine + margin) better.push({ b, v })
  }
  let move = a
  if (better.length) {
    // the second: the turn rehearsed to its end, both ways
    const mineOut = turnOut(s, p, a)
    let best = (mineOut ? outValue(net, mineOut, p, s.turn) : mine) + margin
    for (const { b } of better.sort((x, y) => y.v - x.v).slice(0, 3)) {
      const o = turnOut(s, p, b)
      const v = o ? outValue(net, o, p, s.turn) : -1
      if (v > best) {
        best = v
        move = b
      }
    }
  }
  if (move !== a && out) out.swapped = true
  if (move.type === 'bankTrade') m.trades = m.trades.turn === s.turn ? { turn: s.turn, count: m.trades.count + 1 } : { turn: s.turn, count: 1 }
  return move
}
