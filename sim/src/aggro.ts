/**
 * Aggression strategies. A unit takes the first strategy that yields a living
 * target in the same arena. The order is the behaviour:
 *
 * 1. `hold` — keep the current target while it lives in this arena, even outside acquire.
 * 2. `retaliate` — if an enemy has this unit as its target and this unit has none, take that enemy.
 * 3. `acquire` — nearest enemy inside this unit's acquire range.
 * 4. `signal` — an ally that an enemy is targeting passes its own target to allies
 *    within the call radius that still have no target. One hop per tick: a unit
 *    that received a signal does not pass it on until the next tick.
 *
 * A creep that an enemy currently holds as a target skips hold: it takes the
 * nearest tower on its lane with no acquire radius. The sim does not store a
 * hit apart from that targeting flag.
 *
 * Acquire stays limited to the unit's own lane. Hold, retaliation, and the signal
 * keep a target the unit already has a reason to fight.
 */

export const AGGRO_STRATEGIES = ["hold", "retaliate", "acquire", "signal"] as const;

export type AggroStrategy = (typeof AGGRO_STRATEGIES)[number];

/**
 * `war3mapMisc.txt` sets `CallForHelp=900.0`. The map script does not define the
 * rule; this number is the only radius the map files give for a call.
 */
export const DEFAULT_CALL_RADIUS = 900;

export interface SignalUnit {
  id: number;
  x: number;
  y: number;
  arena: string;
  /** Fighters signal the same owner. Creeps signal the same lane. */
  side: number;
}

/**
 * Strategy `signal`. `targets` is unit id → target id after hold, retaliation, and acquire.
 * `aggroed` is the units an enemy currently has as a target.
 * Returns listener id → target id. Nearest source wins; ties go to the lower id.
 */
export function signalTargets(
  units: readonly SignalUnit[],
  targets: ReadonlyMap<number, number>,
  aggroed: ReadonlySet<number>,
  radius: number,
): Map<number, number> {
  const heard = new Map<number, number>();
  if (radius <= 0 || aggroed.size === 0) return heard;
  const limit = radius * radius;
  for (const unit of units) {
    if (targets.has(unit.id)) continue;
    let sourceId = -1;
    let bestDistance = limit;
    for (const source of units) {
      if (!aggroed.has(source.id) || !targets.has(source.id)) continue;
      if (source.arena !== unit.arena || source.side !== unit.side) continue;
      const dx = unit.x - source.x;
      const dy = unit.y - source.y;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance || (distance === bestDistance && (sourceId === -1 || source.id < sourceId))) {
        sourceId = source.id;
        bestDistance = distance;
      }
    }
    const target = sourceId === -1 ? undefined : targets.get(sourceId);
    if (target !== undefined) heard.set(unit.id, target);
  }
  return heard;
}
