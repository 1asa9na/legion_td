/**
 * Read-only tick notes for the browser debug app.
 * Targeting and movement write the same decisions they already made; this file
 * does not choose targets or move units.
 */
import type { AggroStrategy } from "./aggro.js";

export type DebugUnitKind = "fighter" | "creep" | "king";

export interface AggressorNote {
  id: number;
  dist: number;
}

export interface UnitTickDebug {
  id: number;
  kind: DebugUnitKind;
  /** Strategy that set the target this tick. `none` if the unit has no target. */
  strategy: AggroStrategy | "nearest" | "none";
  targetId: number | null;
  targetBefore: number | null;
  shot: boolean;
  /** An enemy currently has this unit as its target. */
  inAggro: boolean;
  aggressorIds: number[];
  aggressors: AggressorNote[];
  acquire: number | null;
  nearestTowerId: number | null;
  nearestTowerDist: number | null;
  canHitNearest: boolean | null;
  canHitTarget: boolean | null;
  waypoint: number | null;
  pathGoalX: number | null;
  pathGoalY: number | null;
  distToGoal: number | null;
  nearGoal: boolean | null;
  lineOpen: boolean | null;
  flowX: number | null;
  flowY: number | null;
  inGate: boolean | null;
  dxRoadCenter: number | null;
  dxRoadEdge: number | null;
  finite: boolean;
}

export interface TowerCellDebug {
  id: number;
  owner: number;
  col: number;
  row: number;
}

export interface MatchDebug {
  tick: number;
  units: UnitTickDebug[];
  towerCells: TowerCellDebug[];
  nonFinite: string[];
}

interface TickBag {
  strategies: Map<number, AggroStrategy | "nearest">;
  shots: Set<number>;
  paths: Map<number, { waypoint: number; x: number; y: number }>;
  targetsBefore: Map<number, number | null>;
}

const bags = new WeakMap<object, TickBag>();

export function emptyDebug(): MatchDebug {
  return { tick: 0, units: [], towerCells: [], nonFinite: [] };
}

export function beginTickDebug(match: object): void {
  bags.set(match, {
    strategies: new Map(),
    shots: new Set(),
    paths: new Map(),
    targetsBefore: new Map(),
  });
}

export function noteTargetBefore(match: object, id: number, targetId: number | null): void {
  bags.get(match)?.targetsBefore.set(id, targetId);
}

export function tickStrategies(match: object): Map<number, AggroStrategy | "nearest"> {
  const bag = bags.get(match);
  if (!bag) {
    beginTickDebug(match);
    return bags.get(match)!.strategies;
  }
  return bag.strategies;
}

export function noteShot(match: object, id: number): void {
  bags.get(match)?.shots.add(id);
}

export function notePath(match: object, id: number, waypoint: number, x: number, y: number): void {
  bags.get(match)?.paths.set(id, { waypoint, x, y });
}

export function takeTickBag(match: object): TickBag {
  return (
    bags.get(match) ?? {
      strategies: new Map(),
      shots: new Set(),
      paths: new Map(),
      targetsBefore: new Map(),
    }
  );
}
