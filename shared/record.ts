/**
 * A game, kept whole: who sat down, the seed, and every move in order. The engine is exact about chance (the dice,
 * the deals and the draws all come from the seed), so playing the moves back gives the whole table again at every
 * step: the board, every hand, every card. A record is a few kilobytes; everything else can be worked out from it.
 */
import { apply, newGame, type Action, type GameState } from './engine.ts'

export type RecordedSeat = { name: string; /** 'human', or a bot's kind ('expert/steady', 'guided', …) */ kind: string }
/** a move: who made it, what it was, and (training games) a mark on a move tried to see what it leads to:
 *  1 a move picked at random, 2 the network's favourite where it wasn't sure */
export type Step = [number, Action] | [number, Action, number]
export type GameRecord = {
  v: 1
  mode: 'base' | 'knights'
  seed: number
  /** as they sat down (the deal shuffles them into turn order: player i of the game has the id `s<k>` of seat k) */
  seats: RecordedSeat[]
  steps: Step[]
  /** the winner's place in turn order, or null if the game was left unfinished */
  winner: number | null
  turns: number
  /** the chance generator's position at the end: played back, the record must arrive at the same */
  check: number
  at?: string
  /** where it was played ('site', 'league', …) and by which build */
  src?: string
  build?: string
}

export function startRecord(mode: 'base' | 'knights', seed: number, seats: RecordedSeat[], src?: string): GameRecord {
  return { v: 1, mode, seed, seats, steps: [], winner: null, turns: 0, check: 0, ...(src ? { src } : {}) }
}

/** the game a record starts from (the same deal as when it was played) */
export function dealt(rec: GameRecord): GameState {
  return newGame(rec.seats.map((s, k) => ({ id: `s${k}`, name: s.name })), rec.seed, { knights: rec.mode === 'knights' })
}

/** note the end of the game on its record */
export function closeRecord(rec: GameRecord, s: GameState): GameRecord {
  rec.winner = s.phase.kind === 'over' ? s.phase.winner : null
  rec.turns = s.turn
  rec.check = s.rng
  return rec
}

/** which seat (as they sat down) plays place p in turn order */
export const seatOf = (s: GameState, p: number): number => Number(s.players[p].id.slice(1))

/**
 * Play a record back. `visit` sees every move with the table before and after it. Throws if a move is refused or
 * the game doesn't end where the record says (the rules have changed since, or the record is damaged).
 */
export function replay(rec: GameRecord, visit?: (before: GameState, p: number, a: Action, after: GameState, i: number, mark: number) => void): GameState {
  let s = dealt(rec)
  rec.steps.forEach(([p, a, mark], i) => {
    const r = apply(s, p, a)
    if (!r.ok) throw new Error(`move ${i} (${a.type} by ${p}) refused: ${r.error}`)
    visit?.(s, p, a, r.state, i, mark ?? 0)
    s = r.state
  })
  if (s.rng !== rec.check || s.turn !== rec.turns) throw new Error('the record does not play back to its own ending')
  return s
}
