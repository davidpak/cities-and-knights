/**
 * The Master level: Expert with a trained network looking over its shoulder (train/seat.ts for the base game,
 * train/kseat.ts for the expansion; how they were trained is in the README). Expert chooses each move; the network
 * overrules it where it sees a clearly better one, and has a say in offers, answers and discards.
 *
 * The networks were taught on four-player games, so at a smaller table Master plays as Expert. The same if a
 * network can't be loaded.
 */
import { fileURLToPath } from 'node:url'
import type { Brain } from '../shared/bot.ts'
import type { Action, GameState } from '../shared/engine.ts'
import { kguided, kmemo, ksay, type KMemo, type KSay } from '../train/kseat.ts'
import { loadNet, type Net } from '../train/net.ts'
import { guidedMove, memo, say, type Memo, type Say } from '../train/seat.ts'

/** how much say each network has (as measured), and one offer of its own a turn: people are at the table */
const BASE: Say = { ...say('0.01:0.004:0.008:-1:0.004'), most: 1 }
const KNIGHTS: KSay = { ...ksay('0.02:0.008:0.016:0.008'), most: 1 }

const FILES = { base: 'best.net', knights: 'kbest.net' } as const
const nets: Partial<Record<keyof typeof FILES, Net | null>> = {}
function net(mode: keyof typeof FILES): Net | null {
  if (nets[mode] === undefined) {
    try {
      nets[mode] = loadNet(fileURLToPath(new URL(`../train/${FILES[mode]}`, import.meta.url)))
    } catch (e) {
      console.log(`${new Date().toISOString()} the ${mode} network could not be loaded: Master plays as Expert`, e)
      nets[mode] = null
    }
  }
  return nets[mode] ?? null
}

/** which networks are there to play with (for the server's health line) */
export const trainedReady = () => ({ base: !!net('base'), knights: !!net('knights') })

/** what a Master seat remembers through a game (plain data: it is saved with the room) */
export type Mind = { base?: Memo; knights?: KMemo }

/**
 * A Master seat's move. `undefined`: no network for this table (the caller plays Expert's move instead).
 * `dry`: only asking whether there is a move to make; nothing is remembered from it.
 */
export function trainedMove(g: GameState, p: number, rnd: () => number, b: Brain, mind: Mind, dry: boolean): Action | null | undefined {
  if (g.players.length !== 4) return undefined
  const mode = g.mode === 'knights' ? 'knights' : 'base'
  const n = net(mode)
  if (!n) return undefined
  if (mode === 'knights') {
    const m = (mind.knights ??= kmemo())
    return kguided(n, g, p, rnd, KNIGHTS, dry ? structuredClone(m) : m, undefined, b)
  }
  const m = (mind.base ??= memo())
  return guidedMove(n, g, p, rnd, dry ? structuredClone(m) : m, BASE, undefined, b)
}
