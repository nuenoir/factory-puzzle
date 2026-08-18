/** TEMPORARY audit probe. Delete after use. */
import { writeFileSync, mkdirSync } from 'node:fs'
import { describe, it } from 'vitest'
import { DEFAULT_SEARCH_LIMITS, solve } from '@factory/gen'
import { createWorld, snapshot, step, type Snapshot } from '@factory/sim'

import { pool } from './daily'
import { deriveTransits, occupancyOf, slotKey } from './motion'

const OUT = 'C:/Users/Bagus/AppData/Local/Temp/claude/motion-audit'

const cellOf = (slot: string) => slot.split(':')[0]

function describeBoard(snap: Snapshot) {
  return snap.buildings.map((b) => `${b.type}@${b.x},${b.y} in=[${b.inPorts}] out=[${b.outPorts}]`)
}

describe('motion audit 2', () => {
  it('runs', { timeout: 20 * 60_000 }, () => {
    mkdirSync(OUT, { recursive: true })

    const want = new Set(['gen-643', 'gen-586', 'gen-436'])
    const dumps: Record<string, unknown> = {}

    // Aggregate: a slot whose occupant is redrawn as brand new while nothing
    // moved out of it and nothing was reported gone => the old item vanished
    // with no beat of its own, and the new one pops in on top.
    const orphaned: unknown[] = []
    let orphanCount = 0
    const orphanLevels = new Set<string>()
    let pairs = 0
    let levelsRun = 0
    const unsolved: string[] = []

    const levels = pool.filter((_, i) => i % 4 === 0).slice(0, 34)

    for (const [idx, level] of levels.entries()) {
      const outcome = solve(level, idx + 1, { ...DEFAULT_SEARCH_LIMITS, timeoutMs: 6000 })
      if (!outcome.cheapest) {
        unsolved.push(level.id)
        continue
      }
      const built = createWorld(level, outcome.cheapest.solution)
      if (!built.ok) continue
      levelsRun += 1
      const world = built.world
      const wantDump = want.has(level.id)
      const trace: unknown[] = []
      if (wantDump) {
        dumps[level.id] = {
          board: describeBoard(snapshot(world)),
          placements: outcome.cheapest.solution.placements,
          target: level.target,
          recipes: level.recipes,
          trace,
        }
      }

      let previous = snapshot(world)
      for (let t = 0; t < level.max_ticks; t += 1) {
        step(world)
        const current = snapshot(world)
        const transits = deriveTransits(previous, current)
        pairs += 1

        const before = occupancyOf(previous)
        const after = occupancyOf(current)
        const byCellPrev = new Map(previous.buildings.map((b) => [`${b.x},${b.y}`, b]))

        const fromSlots = new Set<string>()
        for (const tr of transits) if (tr.from !== null) fromSlots.add(slotKey(tr.from))

        for (const tr of transits) {
          if (tr.from !== null || tr.to === null) continue
          const k = slotKey(tr.to)
          const wasThere = before.get(k)
          if (wasThere === undefined) continue // genuinely new arrival, fine
          if (fromSlots.has(k)) continue // the old occupant got its own transit
          orphanCount += 1
          orphanLevels.add(level.id)
          if (orphaned.length < 30) {
            orphaned.push({
              level: level.id,
              tick: current.tick,
              slot: k,
              buildingType: byCellPrev.get(cellOf(k))?.type,
              wasThere,
              nowThere: after.get(k),
            })
          }
        }

        if (wantDump && current.tick <= 26) {
          trace.push({
            tick: current.tick,
            before: [...before],
            after: [...after],
            delivered: current.delivered,
            transits: transits.map((tr) => ({
              key: tr.key,
              type: tr.type,
              from: tr.from ? slotKey(tr.from) : null,
              to: tr.to ? slotKey(tr.to) : null,
            })),
            jobs: current.buildings
              .filter((b) => b.job !== null || b.output !== null)
              .map((b) => ({ t: b.type, at: `${b.x},${b.y}`, job: b.job, out: b.output, next: b.next })),
          })
        }

        previous = current
        if ((world.delivered.get(level.target.type) ?? 0) >= level.target.count) break
      }
    }

    writeFileSync(
      `${OUT}/report2.json`,
      JSON.stringify(
        { levelsRun, pairs, orphanCount, orphanLevels: [...orphanLevels], orphaned, unsolved },
        null,
        2,
      ),
      'utf8',
    )
    writeFileSync(`${OUT}/dumps.json`, JSON.stringify(dumps, null, 1), 'utf8')
  })
})
