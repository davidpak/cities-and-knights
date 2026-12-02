/** A record plays back to the very game it was taken from, in both games. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { botAction, brain } from './bot.ts'
import { apply, viewFor, type GameState } from './engine.ts'
import { closeRecord, dealt, replay, seatOf, startRecord, type GameRecord } from './record.ts'

function played(mode: 'base' | 'knights', seed: number): { rec: GameRecord; end: GameState } {
  const rec = startRecord(mode, seed, [0, 1, 2, 3].map((i) => ({ name: `p${i}`, kind: 'expert/steady' })), 'test')
  let s = dealt(rec)
  let t = seed
  const rnd = () => (t = (t * 16807) % 2147483647) / 2147483647
  const B = brain('expert')
  for (let steps = 0; steps < 30000 && s.phase.kind !== 'over'; steps++) {
    let moved = false
    for (let p = 0; p < 4 && !moved; p++) {
      const a = botAction(viewFor(s, p), p, rnd, B)
      if (!a) continue
      const r = apply(s, p, a)
      if (!r.ok) continue
      rec.steps.push([p, a])
      s = r.state
      moved = true
    }
    if (!moved && s.snatch) {
      const a = { type: 'snatchEnd' } as const
      const r = apply(s, s.snatch.thief, a)
      assert.ok(r.ok)
      rec.steps.push([s.snatch.thief, a])
      s = r.state
      moved = true
    }
    assert.ok(moved, `stuck in ${s.phase.kind}`)
  }
  return { rec: closeRecord(rec, s), end: s }
}

for (const mode of ['base', 'knights'] as const)
  test(`a ${mode} game's record plays back to the same game`, () => {
    const { rec, end } = played(mode, 77)
    assert.equal(end.phase.kind, 'over')
    // (through text and back, as it is kept)
    const back = replay(JSON.parse(JSON.stringify(rec)) as GameRecord)
    assert.deepEqual(back.players.map((p) => p.hand), end.players.map((p) => p.hand))
    assert.deepEqual(back.buildings, end.buildings)
    assert.deepEqual(back.phase, end.phase)
    assert.equal(rec.winner, end.phase.kind === 'over' ? end.phase.winner : null)
    assert.deepEqual(back.players.map((_, p) => seatOf(back, p)).sort(), [0, 1, 2, 3])
    let seen = 0
    replay(rec, (before, p, a, after) => {
      seen++
      assert.ok(before !== after && p >= 0 && a.type)
    })
    assert.equal(seen, rec.steps.length)
    // a record that has been tampered with is caught
    const bad = JSON.parse(JSON.stringify(rec)) as GameRecord
    bad.seed += 1
    assert.throws(() => replay(bad))
  })
