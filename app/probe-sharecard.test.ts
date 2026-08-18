/** TEMPORARY audit probe. Delete when done. */
import { describe, expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { DEFAULT_SEARCH_LIMITS, solve } from '@factory/gen'
import { costOf, createWorld, snapshot, stateKey, step, type Level, type Solution } from '@factory/sim'

import { pool, puzzleFor } from './daily'
import { statusAfterStep } from './run'
import { shareText, scoreLine, PLAY_URL } from './share'
import { deliveryTrace, TRACE_WIDTH } from './trace'
import type { Result } from './history'

const OUT = 'C:/Users/Bagus/AppData/Local/Temp/claude/sharecard-probe.json'

function play(level: Level, solution: Solution) {
  const built = createWorld(level, solution)
  if (!built.ok) throw new Error('no world: ' + built.errors.map((e) => e.message).join(';'))
  const world = built.world
  const deliveredAt: number[] = []
  for (;;) {
    const before = stateKey(world)
    const deliveredBefore = world.delivered.get(level.target.type) ?? 0
    step(world)
    const deliveredNow = world.delivered.get(level.target.type) ?? 0
    for (let i = deliveredBefore; i < deliveredNow; i += 1) deliveredAt.push(world.tickCount)
    const outcome = statusAfterStep({
      delivered: world.delivered.get(level.target.type) ?? 0,
      target: level.target.count,
      tickCount: world.tickCount,
      maxTicks: level.max_ticks,
      stalled: stateKey(world) === before,
    })
    if (outcome !== 'running') {
      snapshot(world)
      return { outcome, ticks: world.tickCount, cost: costOf(solution), deliveredAt }
    }
  }
}

const LIMIT = Number(process.env.PROBE_LIMIT ?? '8')
const START = Number(process.env.PROBE_START ?? '0')

describe('share card over the real pool', () => {
  it('solves and cards every level in the slice', () => {
    const rows: any[] = []
    const t0 = Date.now()
    for (let i = START; i < Math.min(pool.length, START + LIMIT); i += 1) {
      const day = i + 1
      const level = puzzleFor(day)
      const outcome = solve(level, day, { ...DEFAULT_SEARCH_LIMITS, timeoutMs: 30_000 })
      if (outcome.cheapest === null) {
        rows.push({ day, id: level.id, unsolved: true })
        continue
      }
      const played = play(level, outcome.cheapest.solution)
      const result: Result = {
        day,
        levelId: level.id,
        par: level.par,
        cost: played.cost,
        ticks: played.ticks,
        deliveredAt: played.deliveredAt,
      }
      const counts: Record<string, number> = {}
      for (const p of outcome.cheapest.solution.placements) counts[p.type] = (counts[p.type] ?? 0) + 1
      rows.push({
        day,
        id: level.id,
        grid: `${level.grid.width}x${level.grid.height}`,
        sources: level.sources.length,
        emits: level.sources.map((s) => s.emits),
        target: level.target.type,
        par: level.par,
        cost: played.cost,
        ticks: played.ticks,
        outcome: played.outcome,
        deliveredAt: played.deliveredAt,
        shape: counts,
        trace: deliveryTrace(played.deliveredAt, played.ticks),
        card: shareText(result, 3),
        card1: shareText(result, 1),
        score: scoreLine(result),
      })
    }
    writeFileSync(OUT.replace('.json', `-${START}.json`), JSON.stringify({ ms: Date.now() - t0, rows }, null, 1))
    expect(rows.length).toBeGreaterThan(0)
  }, 3_600_000)
})
