import { describe, expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { DEFAULT_SEARCH_LIMITS, solve } from '@factory/gen'
import {
  costOf,
  createWorld,
  snapshot,
  stateKey,
  step,
  type Level,
  type Solution,
} from '@factory/sim'

import { pool, poolDays, puzzleFor } from './daily'
import { emptyHistory, record, resultFor, stats, type History } from './history'
import { statusAfterStep, type StepOutcome } from './run'
import { shareText } from './share'

const OUT = 'C:/Users/Bagus/AppData/Local/Temp/claude/probe-refute-hist.json'

function play(level: Level, solution: Solution): { outcome: StepOutcome; ticks: number; cost: number; deliveredAt: number[] } {
  const built = createWorld(level, solution)
  if (!built.ok) throw new Error(`world would not build: ${built.errors.map((e) => e.message).join('; ')}`)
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

function solveLevel(level: Level, seed: number) {
  const outcome = solve(level, seed, { ...DEFAULT_SEARCH_LIMITS, timeoutMs: 30_000 })
  return outcome.cheapest
}

// The header line App.tsx builds at line ~356.
function scoreLabel(toPar: number): string {
  if (toPar < 0) return `${-toPar} under par`
  if (toPar === 0) return 'par'
  return `+${toPar}`
}

describe('refute: record compares cost across different levels', () => {
  it('checks the mapping is pure within the shipped pool', () => {
    const report: Record<string, unknown> = {}
    // Nothing but a pool rebuild can make day -> level move.
    const mapping: string[] = []
    for (let d = 1; d <= poolDays + 3; d += 1) mapping.push(puzzleFor(d).id)
    const again: string[] = []
    for (let d = 1; d <= poolDays + 3; d += 1) again.push(puzzleFor(d).id)
    report.mappingStable = JSON.stringify(mapping) === JSON.stringify(again)
    report.day1 = { id: pool[0].id, par: pool[0].par }
    report.day3 = { id: pool[2].id, par: pool[2].par }
    report.levelIdEverCompared = 'grep: written at App.tsx:151, parsed in history.ts, never read for a decision'
    writeFileSync(OUT.replace('.json', '-mapping.json'), JSON.stringify(report, null, 2))
    expect(report.mappingStable).toBe(true)
  })

  it('reproduces the rebuild collision with real solves', () => {
    const day = 3
    const oldLevel = puzzleFor(day) // gen-301, par 22
    const oldBest = solveLevel(oldLevel, day)
    expect(oldBest, `no solution for ${oldLevel.id}`).not.toBeNull()
    const oldPlayed = play(oldLevel, oldBest!.solution)

    // The shape a reseeded pool produces: day 3 now serves some other level.
    const newLevel = pool[0] // gen-643, par 23
    const newBest = solveLevel(newLevel, day)
    expect(newBest, `no solution for ${newLevel.id}`).not.toBeNull()
    const newPlayed = play(newLevel, newBest!.solution)

    const banked: History = record(emptyHistory, {
      day,
      levelId: oldLevel.id,
      par: oldLevel.par,
      cost: oldPlayed.cost,
      ticks: oldPlayed.ticks,
      deliveredAt: oldPlayed.deliveredAt,
    })

    const after = record(banked, {
      day,
      levelId: newLevel.id,
      par: newLevel.par,
      cost: newPlayed.cost,
      ticks: newPlayed.ticks,
      deliveredAt: newPlayed.deliveredAt,
    })

    const shown = resultFor(after, day)!
    const summary = stats(after, day)

    const report = {
      oldLevel: { id: oldLevel.id, par: oldLevel.par, cost: oldPlayed.cost, ticks: oldPlayed.ticks, outcome: oldPlayed.outcome },
      newLevel: { id: newLevel.id, par: newLevel.par, cost: newPlayed.cost, ticks: newPlayed.ticks, outcome: newPlayed.outcome },
      recordRefusedNewSolve: after === banked,
      shownAfterRebuild: shown,
      headerLine: `${summary.currentStreak} day streak · today ${scoreLabel(shown.cost - shown.par)}`,
      shareCard: shareText(shown, summary.currentStreak),
      shownBelongsToTodaysBoard: shown.levelId === newLevel.id,
      // Would the collision even bite if the new solve were cheaper?
      cheaperSolveOverwrites: record(banked, {
        day, levelId: newLevel.id, par: newLevel.par, cost: oldPlayed.cost - 1, ticks: 40, deliveredAt: [10],
      }) !== banked,
    }
    writeFileSync(OUT, JSON.stringify(report, null, 2))
    expect(shown).toBeDefined()
  })
})
