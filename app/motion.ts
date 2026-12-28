/**
 * Working out what moved between two ticks, so items slide instead of
 * teleporting.
 *
 * The simulator is discrete and authoritative: one snapshot per tick, knowing
 * nothing about animation. This module is pure presentation — it compares two
 * consecutive snapshots and infers which item went where. It decides nothing;
 * if it inferred wrongly the factory would still run and score identically,
 * only the pixels would lie.
 *
 * Two cases have to come out right, and naive nearest-item matching gets both
 * wrong. A moving train keeps every cell occupied, so matching each item to
 * the nearest one of its type reports the whole line as stationary. And a
 * *jammed* belt looks identical to a moving one under that rule, which would
 * animate flow through a deadlock — actively lying about the thing §8 says
 * must stay visible. So movement is derived from the topology instead, in the
 * order the phases of §6 allow it: an item advances only if the slot ahead
 * genuinely freed up in time.
 */

import {
  DIRECTIONS,
  neighbourOf,
  opposite,
  type BuildingSnapshot,
  type Direction,
  type ItemType,
  type Snapshot,
} from '@factory/sim'

/**
 * Where an item sits. No direction means the middle of the cell — a conveyor's
 * cargo. A direction means the buffer drawn just inside that edge.
 */
export interface Anchor {
  readonly x: number
  readonly y: number
  readonly dir?: Direction
}

export interface Transit {
  /** Stable within a tick, so React keeps one element while it moves. */
  readonly key: string
  readonly type: ItemType
  /** Null when the item is new — emitted, or produced by a machine. */
  readonly from: Anchor | null
  /**
   * Slots passed through between the two ends, in order. For an item that was
   * pulled in and eaten on the same tick, the last one is the machine's mouth.
   */
  readonly via: readonly Anchor[]
  /** Null when the item left — delivered, or consumed by a machine. */
  readonly to: Anchor | null
}

export const slotKey = (a: Anchor): string => `${a.x},${a.y}${a.dir ? `:${a.dir}` : ''}`

function parseSlot(key: string): Anchor {
  const [cell, dir] = key.split(':')
  const [x, y] = cell.split(',').map(Number)
  return dir === undefined ? { x, y } : { x, y, dir: dir as Direction }
}

/** Every filled slot in a snapshot, keyed by position. */
export function occupancyOf(snapshot: Snapshot): Map<string, ItemType> {
  const filled = new Map<string, ItemType>()
  for (const b of snapshot.buildings) {
    if (b.item !== null) filled.set(slotKey({ x: b.x, y: b.y }), b.item)

    for (const dir of DIRECTIONS) {
      const held = b.inputs[dir]
      if (held !== undefined && held !== null) filled.set(slotKey({ x: b.x, y: b.y, dir }), held)
    }

    if (b.output !== null && b.outPorts.length > 0) {
      filled.set(slotKey({ x: b.x, y: b.y, dir: b.outPorts[0] }), b.output)
    }
  }
  return filled
}

/**
 * The phases of §6 in which an item can change slot, by their number there.
 *
 * One tick can handle the same item several times over: a machine pushes it
 * onto a belt (2), the belt advances it one cell (3), the next machine pulls it
 * in (4), and a splitter passes it to its output or a press eats it (6). So
 * there is no fixed number of cells an item may cross. What limits it is that
 * phases only run forwards, and that is what this module follows.
 */
const SINK = 1
const PUSH = 2
const BELT = 3
const PULL = 4
const TRANSFER = 6

/** What became of one item over the tick. */
interface Fate {
  /** Slots passed through on the way, ending at a machine's mouth if eaten. */
  readonly via: readonly string[]
  /** Where it is now, or null if it was delivered or eaten. */
  readonly to: string | null
  /** The phase it left its first slot in; Infinity if it never did. */
  readonly left: number
}

/** Whether a machine took a fresh set of inputs into a job this tick. */
function startedJob(before: BuildingSnapshot, now: BuildingSnapshot | undefined): boolean {
  if (now === undefined || now.job === null) return false
  // A new job, or a timer that jumped back up under a finished one.
  return before.job === null || now.job.timer > before.job.timer
}

const outputSlot = (b: BuildingSnapshot): string => slotKey({ x: b.x, y: b.y, dir: b.outPorts[0] })

/**
 * Pair up the items in two snapshots.
 *
 * Each item is walked forward through the slots the phases could have carried
 * it into, and ends at the furthest one that now holds its type and that no
 * item ahead of it has taken. Whatever is ahead is settled first, so an item
 * can only enter a slot whose occupant really left it in time. That is what
 * keeps a train sliding together and a jam standing still.
 */
export function deriveTransits(previous: Snapshot | null, current: Snapshot): Transit[] {
  const after = occupancyOf(current)
  if (previous === null) {
    return [...after].map(([key, type]) => ({ key, type, from: null, via: [], to: parseSlot(key) }))
  }

  const before = occupancyOf(previous)
  const cells = new Map(previous.buildings.map((b) => [`${b.x},${b.y}`, b]))
  const nowByCell = new Map(current.buildings.map((b) => [`${b.x},${b.y}`, b]))
  const started = new Set(
    previous.buildings
      .filter((b) => startedJob(b, nowByCell.get(`${b.x},${b.y}`)))
      .map((b) => `${b.x},${b.y}`),
  )

  const fates = new Map<string, Fate>()
  const claimed = new Set<string>()
  const settling = new Set<string>()

  /** The buildings this one can hand to, honouring §4's mutual-facing rule. */
  const ahead = (b: BuildingSnapshot): Array<{ building: BuildingSnapshot; slot: string }> =>
    b.outPorts.flatMap((dir) => {
      const n = neighbourOf(b.x, b.y, dir)
      const building = cells.get(`${n.x},${n.y}`)
      if (!building || !building.inPorts.includes(opposite(dir))) return []
      const slot =
        building.type === 'conveyor'
          ? slotKey({ x: n.x, y: n.y })
          : slotKey({ x: n.x, y: n.y, dir: opposite(dir) })
      return [{ building, slot }]
    })

  /** Whether an item could enter `slot` during `phase`. */
  const open = (slot: string, phase: number): boolean => {
    if (before.has(slot)) {
      // Met again while still being settled: a belt loop with no gap in it,
      // which §7 says does not move.
      if (settling.has(slot)) return false
      if (settle(slot).left > phase) return false
    }
    // One item to a slot. Only a merger lets two compete for the same one.
    return !claimed.has(slot)
  }

  /**
   * Whether the item in this merger input could be the one that went through.
   *
   * §9 takes from the input `next` points at if that one holds anything, and
   * only otherwise from the other. The flag moves in phase 6 alone, so the
   * previous snapshot still shows the value that decided it.
   */
  const mergerTook = (b: BuildingSnapshot, entry: string): boolean => {
    const favoured = b.inPorts[b.next]
    const slot = slotKey({ x: b.x, y: b.y, dir: favoured })
    if (entry === slot) return true
    // The other input went through only if its buffer is now empty...
    if (!after.has(entry)) return true
    // ...or if a source touching it filled it again at the end of the tick. Then
    // the favoured input has to be settled first, to see whether it had anything.
    const feeder = (dir: Direction): BuildingSnapshot | undefined => {
      const n = neighbourOf(b.x, b.y, dir)
      const from = cells.get(`${n.x},${n.y}`)
      return from?.outPorts.includes(opposite(dir)) ? from : undefined
    }
    if (feeder(parseSlot(entry).dir as Direction)?.type !== 'source') return false
    if (before.has(slot)) return false
    let from = feeder(favoured)
    for (let hop = 0; hop < 3 && from !== undefined; hop += 1) {
      const held = from.type === 'conveyor' ? slotKey({ x: from.x, y: from.y }) : from.type === 'source' ? '' : outputSlot(from)
      if (before.has(held) && !settling.has(held)) settle(held)
      if (from.type !== 'conveyor') break
      const n = neighbourOf(from.x, from.y, from.inPorts[0])
      const behind = cells.get(`${n.x},${n.y}`)
      from = behind?.outPorts.includes(opposite(from.inPorts[0])) ? behind : undefined
    }
    return true
  }

  const settle = (origin: string): Fate => {
    const known = fates.get(origin)
    if (known !== undefined) return known
    settling.add(origin)

    const type = before.get(origin) as ItemType
    const start = cells.get(origin.split(':')[0]) as BuildingSnapshot
    let best: Fate | null = null

    const reach = (path: readonly string[], left: number, eaten: boolean): void => {
      const to = path[path.length - 1]
      if (!eaten && after.get(to) !== type) return
      if (best !== null && best.via.length + (best.to === null ? 0 : 1) >= path.length) return
      best = eaten ? { via: path, to: null, left } : { via: path.slice(0, -1), to, left }
    }

    /** Settle into a machine's or sink's buffer, and go through it if it can. */
    const enter = (b: BuildingSnapshot, path: readonly string[], left: number): void => {
      if (started.has(`${b.x},${b.y}`)) return reach(path, left, true)
      reach(path, left, false)
      if (b.type === 'splitter' || b.type === 'merger') transfer(b, path, left)
    }

    const transfer = (b: BuildingSnapshot, path: readonly string[], left: number): void => {
      if (b.type === 'merger' && !mergerTook(b, path[path.length - 1] ?? origin)) return
      const slot = outputSlot(b)
      if (open(slot, TRANSFER)) reach([...path, slot], Math.min(left, TRANSFER), false)
    }

    /** Off the end of a belt cell: one belt step at most, then a pull. */
    const ride = (b: BuildingSnapshot, path: readonly string[], left: number, stepped: boolean): void => {
      for (const next of ahead(b)) {
        const phase = next.building.type === 'conveyor' ? BELT : PULL
        if (phase === BELT && stepped) continue
        if (!open(next.slot, phase)) continue
        const on = [...path, next.slot]
        if (phase === PULL) {
          enter(next.building, on, Math.min(left, PULL))
        } else {
          reach(on, Math.min(left, BELT), false)
          ride(next.building, on, Math.min(left, BELT), true)
        }
      }
    }

    if (start.type === 'conveyor') {
      ride(start, [], Infinity, false)
    } else if (start.type === 'sink') {
      best = { via: [], to: null, left: SINK }
    } else if (start.outPorts.length > 0 && origin === outputSlot(start)) {
      for (const next of ahead(start)) {
        if (!open(next.slot, PUSH)) continue
        if (next.building.type === 'conveyor') {
          reach([next.slot], PUSH, false)
          ride(next.building, [next.slot], PUSH, false)
        } else {
          enter(next.building, [next.slot], PUSH)
        }
      }
    } else if (start.type === 'splitter' || start.type === 'merger') {
      transfer(start, [], Infinity)
    } else if (started.has(`${start.x},${start.y}`)) {
      best = { via: [], to: null, left: TRANSFER }
    }

    // Nowhere it could have gone, so it is still where it was.
    const fate: Fate = best ?? { via: [], to: origin, left: Infinity }
    if (fate.to !== null) claimed.add(fate.to)
    fates.set(origin, fate)
    settling.delete(origin)
    return fate
  }

  const transits: Transit[] = []
  for (const [origin, type] of before) {
    const { via, to } = settle(origin)
    transits.push({
      key: to ?? `gone:${origin}`,
      type,
      from: parseSlot(origin),
      via: via.map(parseSlot),
      to: to === null ? null : parseSlot(to),
    })
  }

  // Whatever nobody moved into is new: emitted by a source, or made by a machine.
  for (const [key, type] of after) {
    if (!claimed.has(key)) transits.push({ key, type, from: null, via: [], to: parseSlot(key) })
  }

  return transits
}

/** Ease-out, so an item settles into a cell rather than stopping dead. */
export function ease(t: number): number {
  const clamped = Math.min(1, Math.max(0, t))
  return 1 - (1 - clamped) * (1 - clamped)
}

/** Straight-line interpolation between two points. */
export function lerpPoint(
  a: { x: number; y: number },
  b: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  const e = ease(t)
  return { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e }
}

/**
 * Along a run of points at an even speed, eased over the whole run. An item
 * that crosses several cells in a tick follows its belts round their corners.
 */
export function lerpPath(
  points: ReadonlyArray<{ x: number; y: number }>,
  t: number,
): { x: number; y: number } {
  if (points.length === 2) return lerpPoint(points[0], points[1], t)
  let remaining = ease(t) * pathLength(points)
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]
    const b = points[i]
    const span = Math.hypot(b.x - a.x, b.y - a.y)
    if (remaining < span) {
      const u = remaining / span
      return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }
    }
    remaining -= span
  }
  return points[points.length - 1]
}

export function pathLength(points: ReadonlyArray<{ x: number; y: number }>): number {
  let total = 0
  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  }
  return total
}

/**
 * The expanding ring drawn when something lands in a sink: it grows outward
 * and fades to nothing by the end of the tick.
 */
export function pulseGeometry(cellWidth: number, t: number): { size: number; opacity: number } {
  const clamped = Math.min(1, Math.max(0, t))
  return { size: cellWidth * (0.45 + clamped * 0.85), opacity: (1 - clamped) * 0.85 }
}

export interface Delivery {
  readonly key: string
  readonly type: ItemType
  readonly at: Anchor
}

/**
 * What was delivered on the tick between these two snapshots, and at which
 * sink.
 *
 * This one needs no guessing. §6 phase 1 consumes *every* filled sink buffer
 * at the top of the tick, so anything sitting in a sink at the end of the
 * previous snapshot was delivered at the start of this one. The global
 * `delivered` counter cannot say which sink it happened at; the buffers can.
 */
export function deliveriesBetween(previous: Snapshot | null, current: Snapshot): Delivery[] {
  if (previous === null) return []
  void current

  const landed: Delivery[] = []
  for (const b of previous.buildings) {
    if (b.type !== 'sink') continue
    for (const dir of DIRECTIONS) {
      const held = b.inputs[dir]
      if (held === undefined || held === null) continue
      landed.push({ key: `${b.x},${b.y}:${dir}`, type: held, at: { x: b.x, y: b.y } })
    }
  }
  return landed
}

/**
 * How far through its job a machine is, 0 to 1, or null when idle.
 *
 * The timer rests at 0 while a finished product waits for somewhere to go
 * (§6 phase 5), so a stalled machine reads as a full ring rather than an empty
 * one — which is the state §8 wants a player to notice.
 */
export function jobProgress(building: BuildingSnapshot, duration: number): number | null {
  if (building.job === null) return null
  if (duration <= 0) return 1
  return Math.min(1, Math.max(0, (duration - building.job.timer) / duration))
}
