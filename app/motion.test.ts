/**
 * Deriving movement between two ticks.
 *
 * The two failure modes that matter are a moving train rendering as
 * stationary, and — much worse — a jammed belt rendering as flowing. The
 * second would animate motion through a deadlock, hiding the very thing the
 * spec insists a player must be able to see. Snapshots come from the real
 * simulator, so these are tested against what the engine actually produces.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SEARCH_LIMITS, solve } from '@factory/gen'
import {
  DIRECTIONS,
  createWorld,
  neighbourOf,
  seedItems,
  snapshot,
  stateKey,
  step,
  type Level,
  type Placement,
  type PosTuple,
  type Rotation,
  type Snapshot,
} from '@factory/sim'

import { puzzleFor } from './daily'
import {
  deliveriesBetween,
  deriveTransits,
  ease,
  jobProgress,
  lerpPath,
  lerpPoint,
  occupancyOf,
  pulseGeometry,
  slotKey,
} from './motion'

function build(level: Level, placements: Placement[]) {
  const made = createWorld(level, { level_id: level.id, placements })
  if (!made.ok) throw new Error(made.errors.map((e) => e.message).join('\n'))
  return made.world
}

const baseLevel = (overrides: Partial<Level> = {}): Level => ({
  id: 'motion-test',
  grid: { width: 7, height: 7 },
  sources: [],
  sinks: [],
  target: { type: 'widget', count: 5 },
  max_ticks: 300,
  available: ['conveyor', 'splitter', 'press', 'assembler'],
  recipes: {},
  par: 0,
  ...overrides,
})

const belts = (x: number, y: number, n: number): Placement[] =>
  Array.from({ length: n }, (_, i) => ({ type: 'conveyor', pos: [x + i, y], in: 'W', out: 'E' }))

const moved = (t: ReturnType<typeof deriveTransits>[number]) =>
  t.from !== null && t.to !== null && slotKey(t.from) !== slotKey(t.to)

describe('occupancyOf', () => {
  it('finds cargo on belts and items in buffers', () => {
    const level = baseLevel({
      sources: [{ pos: [0, 3], rotation: 0, emits: 'circle' }],
      recipes: { press: { circle: 'disc' } },
    })
    const world = build(level, [{ type: 'conveyor', pos: [1, 3], in: 'W', out: 'E' }, { type: 'press', pos: [2, 3], rotation: 0 }])
    for (let i = 0; i < 3; i += 1) step(world)

    const filled = occupancyOf(snapshot(world))
    // Something on the belt, and something in the press's west input buffer.
    expect(filled.size).toBeGreaterThan(0)
    expect([...filled.keys()].some((k) => k.includes(':'))).toBe(true)
  })
})

describe('a moving train', () => {
  it('slides every item forward rather than reporting them all as held', () => {
    const world = build(baseLevel(), belts(0, 0, 6))
    // Identical types on purpose: this is the case where matching an item to
    // the nearest one of its kind would call the whole line stationary.
    seedItems(world, [0, 1, 2, 3, 4].map((x) => ({ pos: [x, 0] as [number, number], item: 'ore' })))

    const before = snapshot(world)
    step(world)
    const transits = deriveTransits(before, snapshot(world))

    const movers = transits.filter(moved)
    expect(movers).toHaveLength(5)
    for (const t of movers) {
      expect(t.to!.x).toBe(t.from!.x + 1)
      expect(t.to!.y).toBe(t.from!.y)
    }
  })
})

describe('a jammed belt', () => {
  it('shows nothing moving, so a deadlock never looks like flow', () => {
    // A dead-end run, filled solid. Nothing can advance.
    const world = build(baseLevel(), belts(0, 0, 4))
    seedItems(world, [0, 1, 2, 3].map((x) => ({ pos: [x, 0] as [number, number], item: 'ore' })))

    const before = snapshot(world)
    step(world)
    const transits = deriveTransits(before, snapshot(world))

    expect(transits.filter(moved)).toHaveLength(0)
    expect(transits).toHaveLength(4)
    for (const t of transits) expect(slotKey(t.from!)).toBe(slotKey(t.to!))
  })

  it('still shows the front of a partly blocked line moving', () => {
    // Gap at the front only: the leading item advances, the rest cannot.
    const world = build(baseLevel(), belts(0, 0, 5))
    seedItems(world, [0, 1, 2].map((x) => ({ pos: [x, 0] as [number, number], item: 'ore' })))

    const before = snapshot(world)
    step(world)
    const transits = deriveTransits(before, snapshot(world))
    // All three can shuffle forward, because each vacates in turn.
    expect(transits.filter(moved).length).toBeGreaterThan(0)
  })
})

describe('items entering and leaving', () => {
  it('fades in an emitted item rather than sliding it from nowhere', () => {
    const level = baseLevel({ sources: [{ pos: [0, 3], rotation: 0, emits: 'circle' }] })
    const world = build(level, belts(1, 3, 2))

    const before = snapshot(world)
    step(world)
    const transits = deriveTransits(before, snapshot(world))

    const arrival = transits.find((t) => t.to !== null && t.to.x === 1 && t.to.y === 3)
    expect(arrival?.from).toBeNull()
  })

  it('fades out a delivered item', () => {
    // No source, one seeded item: the sink consumes it and nothing refills the
    // buffer, so the disappearance is unambiguous. With a source running, the
    // buffer is emptied and refilled on the same tick and the two items are
    // indistinguishable — which is invisible on screen and not worth chasing.
    const level = baseLevel({ sinks: [{ pos: [3, 3], rotation: 0 }], target: { type: 'ore', count: 5 } })
    const world = build(level, belts(1, 3, 2))
    seedItems(world, [{ pos: [2, 3], item: 'ore' }])

    step(world) // the sink pulls it into its input buffer
    const before = snapshot(world)
    step(world) // and consumes it

    const transits = deriveTransits(before, snapshot(world))
    expect(transits.some((t) => t.to === null && t.type === 'ore')).toBe(true)
  })

  it('treats the very first snapshot as everything fading in', () => {
    const world = build(baseLevel(), belts(0, 0, 3))
    seedItems(world, [{ pos: [0, 0], item: 'ore' }])
    const transits = deriveTransits(null, snapshot(world))
    expect(transits).toHaveLength(1)
    expect(transits[0].from).toBeNull()
  })
})

describe('a saturated line feeding a sink', () => {
  it('keeps flowing, because the sink frees its buffer every tick', () => {
    // The ordinary steady state: source emitting, every belt cell full, sink
    // eating one per tick. Nothing ahead ever *looks* empty, so this is the
    // case that renders frozen unless consumption counts as freeing a slot.
    const level = baseLevel({
      sources: [{ pos: [0, 3], rotation: 0, emits: 'circle' }],
      sinks: [{ pos: [5, 3], rotation: 0 }],
      target: { type: 'circle', count: 99 },
    })
    const world = build(level, belts(1, 3, 4))
    for (let i = 0; i < 12; i += 1) step(world)

    const before = snapshot(world)
    step(world)
    const transits = deriveTransits(before, snapshot(world))

    // The two snapshots are occupancy-identical — every slot filled before is
    // filled after — and yet every item on the line moved.
    expect([...occupancyOf(before).keys()].sort()).toEqual([...occupancyOf(snapshot(world)).keys()].sort())
    expect(transits.filter(moved).length).toBeGreaterThanOrEqual(3)
  })
})

describe('an item handled by several phases in one tick', () => {
  const press = (x: number): Placement => ({ type: 'press', pos: [x, 3], rotation: 0 })
  const discs = (overrides: Partial<Level> = {}) =>
    baseLevel({
      sources: [{ pos: [0, 3], rotation: 0, emits: 'circle' }],
      recipes: { press: { circle: 'disc' } },
      ...overrides,
    })

  it('carries a product from a press, along two belts and through a splitter', () => {
    // §6: pushed in phase 2, advanced in 3, pulled in 4, transferred in 6 —
    // four handovers on one tick. Stopping the search at two drew this as one
    // disc shrinking away at the press and another popping up at the splitter.
    const world = build(discs(), [...belts(1, 3, 1), press(2), ...belts(3, 3, 2), { type: 'splitter', pos: [5, 3], rotation: 0 }])
    for (let i = 0; i < 20; i += 1) {
      const before = snapshot(world)
      step(world)
      const after = snapshot(world)
      const pressBefore = before.buildings.find((b) => b.type === 'press')
      const splitterBefore = before.buildings.find((b) => b.type === 'splitter')
      const splitterAfter = after.buildings.find((b) => b.type === 'splitter')
      if (pressBefore?.output !== 'disc' || splitterBefore?.output != null || splitterAfter?.output !== 'disc') continue

      const disc = deriveTransits(before, after).find((t) => t.from !== null && t.from.x === 2 && t.from.dir === 'E')
      expect(disc?.to).toMatchObject({ x: 5, y: 3 })
      // And it goes by way of the belts rather than cutting across the board.
      expect(disc?.via.map(slotKey)).toEqual(['3,3', '4,3', '5,3:W'])
      return
    }
    throw new Error('the press never handed over to the splitter')
  })

  // Both inputs lead to one output. No pool solution uses a merger, so these are
  // the only hand-built boards here where two items compete for a slot. The
  // second has a source right against the merger, refilling its buffer at the
  // end of the tick, so the buffer alone cannot say whether its item went.
  it.each([
    [
      'two belts',
      [{ pos: [0, 2], rotation: 0, emits: 'ore' }, { pos: [0, 4], rotation: 0, emits: 'ore' }],
      [...belts(1, 4, 2), { type: 'conveyor', pos: [3, 4], in: 'W', out: 'NE' }],
    ],
    [
      'a belt and a source beside it',
      // One cell further on, so that the belt's first item arrives on a tick
      // when it is that side's turn while the source's item is already waiting.
      [{ pos: [1, 2], rotation: 0, emits: 'ore' }, { pos: [3, 4], rotation: 300, emits: 'ore' }],
      [],
    ],
  ] as Array<[string, Level['sources'], Placement[]]>)('lets one item at a time through a merger fed by %s', (_, sources, lower) => {
    const world = build(baseLevel({ sources, available: ['conveyor', 'merger'] }), [
      ...belts(sources[0].pos[0] + 1, 2, 2 - sources[0].pos[0]),
      { type: 'conveyor', pos: [3, 2], in: 'W', out: 'SE' },
      ...lower,
      { type: 'merger', pos: [3, 3], rotation: 0 },
      ...belts(4, 3, 3),
    ])
    let competed = 0
    for (let i = 0; i < 20; i += 1) {
      const before = snapshot(world)
      step(world)
      const after = snapshot(world)
      expectNothingLost(before, after, `tick ${after.tick}`)
      const waiting = before.buildings.find((b) => b.type === 'merger')!
      if (Object.values(waiting.inputs).filter((held) => held != null).length === 2) competed += 1
    }
    expect(competed).toBeGreaterThan(0)
  })

  it('shows an idle press eating what it pulls, not a belt standing still', () => {
    // Pulled in phase 4, eaten in phase 6. The buffer is empty before and after
    // and the belt is full before and after, so nothing *looks* different.
    const world = build(discs(), [...belts(1, 3, 1), press(2)])
    let before = snapshot(world)
    while (before.buildings.find((b) => b.type === 'press')?.job === null) {
      expect(before.tick).toBeLessThan(20)
      const next = (step(world), snapshot(world))
      if (next.buildings.find((b) => b.type === 'press')?.job !== null) {
        const eaten = deriveTransits(before, next).filter((t) => t.to === null)
        expect(eaten).toHaveLength(1)
        expect(eaten[0].from).toEqual({ x: 1, y: 3 })
        expect(eaten[0].via.map(slotKey)).toEqual(['2,3:W'])
        return
      }
      before = next
    }
  })
})

/**
 * The engine is the authority on how many items come and go, and where. So: an
 * item may only appear where a source or a recipe machine makes one, and may
 * only vanish into a sink or a job. Anything else is the renderer destroying an
 * item in one place and inventing it in another, which §8 says never happens.
 */
function expectNothingLost(before: Snapshot, after: Snapshot, where: string) {
  const transits = deriveTransits(before, after)

  // Every item in both snapshots is accounted for exactly once.
  const listed = (filled: Map<string, string>) => [...filled].map(([slot, type]) => `${slot}=${type}`).sort()
  const froms = transits.flatMap((t) => (t.from ? [`${slotKey(t.from)}=${t.type}`] : []))
  const tos = transits.flatMap((t) => (t.to ? [`${slotKey(t.to)}=${t.type}`] : []))
  expect(froms.sort(), where).toEqual(listed(occupancyOf(before)))
  expect(tos.sort(), where).toEqual(listed(occupancyOf(after)))
  expect(new Set(transits.map((t) => t.key)).size, where).toBe(transits.length)

  const births = new Set<string>()
  for (const b of after.buildings) {
    if (b.type === 'press' || b.type === 'assembler') births.add(slotKey({ x: b.x, y: b.y, dir: b.outPorts[0] }))
    if (b.type === 'source') {
      const n = neighbourOf(b.x, b.y, b.outPorts[0])
      births.add(`${n.x},${n.y}`)
    }
  }
  const typeAt = new Map<string, string>(before.buildings.map((b) => [`${b.x},${b.y}`, b.type]))
  for (const t of transits) {
    if (t.from === null && t.to !== null) {
      const known = births.has(slotKey(t.to)) || births.has(`${t.to.x},${t.to.y}`)
      expect(known, `${where}: ${t.type} from nowhere at ${slotKey(t.to)}`).toBe(true)
    }
    if (t.to === null && t.from !== null) {
      const end = t.via.at(-1) ?? t.from
      const eater = typeAt.get(`${end.x},${end.y}`)
      expect(['sink', 'press', 'assembler'], `${where}: ${t.type} lost at ${slotKey(end)}`).toContain(eater)
    }
  }
}

describe('never invents an item, and never loses one', () => {
  it('on real puzzles', () => {
    let watched = 0
    const levels = new Set<string>()
    for (const day of [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 200]) {
      const level = puzzleFor(day)
      const best = solve(level, day, { ...DEFAULT_SEARCH_LIMITS, timeoutMs: 30_000 }).cheapest
      if (best === null) continue
      const world = build(level, [...best.solution.placements])
      levels.add(level.id)

      let before = snapshot(world)
      while ((world.delivered.get(level.target.type) ?? 0) < level.target.count) {
        expect(world.tickCount).toBeLessThan(level.max_ticks)
        step(world)
        const after = snapshot(world)
        expectNothingLost(before, after, `${level.id} tick ${after.tick}`)
        before = after
        watched += 1
      }
    }
    expect(levels.size).toBeGreaterThan(8)
    expect(watched).toBeGreaterThan(150)
  }, 120_000)

  it('on boards no solver would build', () => {
    // The planner never uses a merger and never puts a source against a machine,
    // so the pool cannot reach those hand-overs. A player can. Full 4x4 boards
    // from a fixed seed, so a failure is the same failure every time.
    let seed = 12345
    const roll = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return (seed >> 8) % n
    }
    const rotation = () => (roll(6) * 60) as Rotation
    let merged = 0

    for (let board = 0; board < 1500; board += 1) {
      const cells = Array.from({ length: 16 }, (_, i): PosTuple => [i % 4, Math.floor(i / 4)])
      for (let i = cells.length - 1; i > 0; i -= 1) {
        const j = roll(i + 1)
        ;[cells[i], cells[j]] = [cells[j], cells[i]]
      }
      const level = baseLevel({
        grid: { width: 4, height: 4 },
        sources: [0, 1, 2].map(() => ({ pos: cells.pop()!, rotation: rotation(), emits: roll(3) === 0 ? 'b' : 'a' })),
        sinks: [{ pos: cells.pop()!, rotation: rotation() }],
        available: ['conveyor', 'splitter', 'merger', 'press', 'assembler'],
        recipes: { press: { a: 'b', b: 'a' }, assembler: [{ in: ['a', 'b'], out: 'a' }, { in: ['a', 'a'], out: 'b' }] },
      })
      const placements = cells.map((pos): Placement => {
        const pick = roll(10)
        if (pick >= 5) {
          return { type: (['merger', 'merger', 'splitter', 'press', 'assembler'] as const)[pick - 5], pos, rotation: rotation() }
        }
        const into = roll(6)
        return { type: 'conveyor', pos, in: DIRECTIONS[into], out: DIRECTIONS[(into + 2 + roll(3)) % 6] }
      })

      const world = build(level, placements)
      let before = snapshot(world)
      for (let tick = 0; tick < 12; tick += 1) {
        const state = stateKey(world)
        step(world)
        const after = snapshot(world)
        expectNothingLost(before, after, `board ${board} tick ${after.tick}`)
        merged += after.buildings.filter((b, i) => b.type === 'merger' && b.next !== before.buildings[i].next).length
        if (stateKey(world) === state) break
        before = after
      }
    }
    expect(merged).toBeGreaterThan(50)
  }, 60_000)
})

describe('deliveriesBetween', () => {
  const lineToSink = () => {
    const level = baseLevel({
      sources: [{ pos: [0, 3], rotation: 0, emits: 'circle' }],
      sinks: [{ pos: [4, 3], rotation: 0 }],
      target: { type: 'circle', count: 99 },
    })
    return build(level, belts(1, 3, 3))
  }

  it('reports nothing before anything has arrived', () => {
    const world = lineToSink()
    const before = snapshot(world)
    step(world)
    expect(deliveriesBetween(before, snapshot(world))).toEqual([])
  })

  it('reports a delivery at the sink that took it', () => {
    const world = lineToSink()
    // §14 case 1: the first item is counted on tick 4, so it sits in the sink
    // buffer at the end of tick 3.
    for (let i = 0; i < 3; i += 1) step(world)

    const before = snapshot(world)
    step(world)
    const landed = deliveriesBetween(before, snapshot(world))

    expect(landed).toHaveLength(1)
    expect(landed[0].type).toBe('circle')
    expect(landed[0].at).toEqual({ x: 4, y: 3 })
  })

  it('agrees with the engine own delivered counter, tick after tick', () => {
    // The counter is the authority on how many landed; the buffers are the
    // only thing that knows where. They must never disagree.
    const world = lineToSink()
    let before = snapshot(world)

    for (let tick = 0; tick < 12; tick += 1) {
      step(world)
      const after = snapshot(world)
      const counted = (after.delivered['circle'] ?? 0) - (before.delivered['circle'] ?? 0)
      expect(deliveriesBetween(before, after)).toHaveLength(counted)
      before = after
    }
  })

  it('still fires while the sink is being refilled every tick', () => {
    // The case the item tween cannot show: buffer emptied and refilled on the
    // same tick, so occupancy never changes and nothing appears to happen.
    const world = lineToSink()
    for (let i = 0; i < 6; i += 1) step(world)

    const before = snapshot(world)
    step(world)
    expect(before.buildings.find((b) => b.type === 'sink')?.inputs['W']).toBe('circle')
    expect(deliveriesBetween(before, snapshot(world))).toHaveLength(1)
  })
})

describe('the tween itself', () => {
  it('starts at the source and lands exactly on the target', () => {
    const a = { x: 10, y: 20 }
    const b = { x: 110, y: 220 }
    expect(lerpPoint(a, b, 0)).toEqual(a)
    expect(lerpPoint(a, b, 1)).toEqual(b)
  })

  it('follows the belts round a corner instead of cutting across', () => {
    const corner = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]
    expect(lerpPath(corner, 0)).toEqual({ x: 0, y: 0 })
    expect(lerpPath(corner, 1)).toEqual({ x: 100, y: 100 })
    for (const t of [0.1, 0.25, 0.4, 0.6, 0.9]) {
      const { x, y } = lerpPath(corner, t)
      expect(x === 100 || y === 0, `off the path at ${t}`).toBe(true)
    }
    // Two points is the ordinary single-cell move and must not change.
    expect(lerpPath([corner[0], corner[2]], 0.3)).toEqual(lerpPoint(corner[0], corner[2], 0.3))
    expect(lerpPath([corner[1]], 0.3)).toEqual(corner[1])
  })

  it('eases out, so it covers more ground early than late', () => {
    const first = ease(0.25) - ease(0)
    const last = ease(1) - ease(0.75)
    expect(first).toBeGreaterThan(last)
  })

  it('never overshoots, whatever it is handed', () => {
    for (const t of [-5, -0.1, 0, 0.5, 1, 1.4, 99]) {
      expect(ease(t)).toBeGreaterThanOrEqual(0)
      expect(ease(t)).toBeLessThanOrEqual(1)
    }
  })

  it('grows the delivery ring outward and fades it to nothing', () => {
    const start = pulseGeometry(60, 0)
    const end = pulseGeometry(60, 1)
    expect(end.size).toBeGreaterThan(start.size)
    expect(start.opacity).toBeGreaterThan(0)
    expect(end.opacity).toBe(0)
  })
})

describe('jobProgress', () => {
  const machine = (timer: number | null) =>
    ({ job: timer === null ? null : { timer, product: 'disc' } }) as never

  it('is null while idle', () => {
    expect(jobProgress(machine(null), 2)).toBeNull()
  })

  it('fills as the timer counts down', () => {
    expect(jobProgress(machine(2), 2)).toBe(0)
    expect(jobProgress(machine(1), 2)).toBe(0.5)
    expect(jobProgress(machine(0), 2)).toBe(1)
  })

  it('reads full for a finished job still waiting to hand over', () => {
    // §6 phase 5 leaves the timer at 0 while the output buffer is blocked, and
    // a held machine should look done rather than idle.
    expect(jobProgress(machine(0), 2)).toBe(1)
  })
})
