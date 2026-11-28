import { king, mech, type Tower } from "@legion/content";
import {
  canHit,
  CELL_SIZE,
  LANE_SLOTS,
  LEFT_LANE,
  towerPosition,
  type CreepState,
  type MatchState,
  type Side,
  type TowerState,
} from "@legion/sim";

export interface Point {
  x: number;
  y: number;
}

export const TOKEN_PX = 44;
export const VIEW_PAD = 16;
/** Pixels per world unit while the camera follows the fight. */
export const FIGHT_SCALE = 0.5;
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 3;
const MIN_BODY_PX = 6;

export interface Cell {
  slot: number;
  side: Side;
}

export interface Frame {
  scale: number;
  centerX: number;
  centerY: number;
  originX: number;
  originY: number;
}

export interface FighterMark {
  id: number;
  x: number;
  y: number;
  collision: number;
  range: number;
  acquire: number;
  cooldownMs: number;
  fighting: boolean;
}

export interface SendLock {
  key: string;
  tick: number;
}

/**
 * Fit the lane, plus one cell of margin, into the canvas.
 * insetTop and insetBottom keep the spawn and the king clear of the HTML bars.
 * World y grows upward.
 */
export function fitLane(
  width: number,
  height: number,
  path: readonly Point[] = LEFT_LANE,
  cellSize = CELL_SIZE,
  pad = VIEW_PAD,
  insetTop = 0,
  insetBottom = 0,
): Frame {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of path) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  minX -= cellSize;
  minY -= cellSize;
  maxX += cellSize;
  maxY += cellSize;
  const worldW = Math.max(maxX - minX, 1);
  const worldH = Math.max(maxY - minY, 1);
  const innerW = Math.max(width - pad * 2, 1);
  const innerH = Math.max(height - insetTop - insetBottom - pad * 2, 1);
  const scale = Math.min(innerW / worldW, innerH / worldH);
  return {
    scale,
    centerX: minX,
    centerY: maxY,
    originX: pad,
    originY: insetTop + pad,
  };
}

/** Follow one world point. zoom 1 is FIGHT_SCALE, about half a pixel per unit. */
export function focusFrame(
  width: number,
  height: number,
  center: Point,
  zoom = 1,
  insetTop = 0,
  insetBottom = 0,
): Frame {
  const scale = FIGHT_SCALE * Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
  return {
    scale,
    centerX: center.x,
    centerY: center.y,
    originX: width / 2,
    originY: insetTop + Math.max(height - insetTop - insetBottom, 0) / 2,
  };
}

export function project(frame: Frame, point: Point): Point {
  return {
    x: frame.originX + (point.x - frame.centerX) * frame.scale,
    y: frame.originY - (point.y - frame.centerY) * frame.scale,
  };
}

export function screenToWorld(frame: Frame, point: Point): Point {
  return {
    x: frame.centerX + (point.x - frame.originX) / frame.scale,
    y: frame.centerY - (point.y - frame.originY) / frame.scale,
  };
}

export function bodyRadius(collision: number, scale: number, minPx = MIN_BODY_PX): number {
  return Math.max(collision * scale, minPx);
}

export function creepPoint(previous: Point | undefined, next: Point, t: number): Point {
  if (!previous) return next;
  const clamped = Math.min(1, Math.max(0, t));
  return {
    x: previous.x + (next.x - previous.x) * clamped,
    y: previous.y + (next.y - previous.y) * clamped,
  };
}

/** The creep furthest down the lane is the one the fight camera follows. */
export function leadCreep(creeps: readonly CreepState[]): CreepState | undefined {
  let best: CreepState | undefined;
  for (const creep of creeps) {
    if (creep.hp <= 0) continue;
    if (!best || creep.distance > best.distance || (creep.distance === best.distance && creep.id < best.id)) {
      best = creep;
    }
  }
  return best;
}

export function watchPoint(state: MatchState | null): Point {
  const lead = state ? leadCreep(state.creeps) : undefined;
  if (lead) return { x: lead.x, y: lead.y };
  return towerPosition(LEFT_LANE, 5, "north");
}

export function towerMark(tower: TowerState): FighterMark | undefined {
  const definition = towerByFighter(tower.fighterId);
  if (!definition) return undefined;
  const at = towerPosition(LEFT_LANE, tower.slot, tower.side);
  return {
    id: tower.id,
    x: at.x,
    y: at.y,
    collision: definition.stats.collision,
    range: definition.stats.range,
    acquire: definition.stats.acquire,
    cooldownMs: tower.cooldownMs,
    fighting: tower.fighting && tower.hp > 0,
  };
}

export function kingMark(kingHp: number, cooldownMs: number): FighterMark {
  const at = LEFT_LANE[LEFT_LANE.length - 1];
  return {
    id: 0,
    x: at.x,
    y: at.y,
    collision: king.stats.collision,
    range: king.stats.range,
    acquire: king.stats.acquire,
    cooldownMs,
    fighting: kingHp > 0,
  };
}

export function nearestCreep(
  from: { x: number; y: number; acquire: number },
  creeps: readonly CreepState[],
): CreepState | undefined {
  let best: CreepState | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const creep of creeps) {
    if (creep.hp <= 0) continue;
    if (!canHit(from.x, from.y, from.acquire, creep.x, creep.y, creep.collision)) continue;
    const dx = from.x - creep.x;
    const dy = from.y - creep.y;
    const distance = dx * dx + dy * dy;
    if (!best || distance < bestDistance || (distance === bestDistance && creep.id < best.id)) {
      best = creep;
      bestDistance = distance;
    }
  }
  return best;
}

export function creepHolding(creep: CreepState, fighters: readonly FighterMark[]): boolean {
  let best: FighterMark | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const fighter of fighters) {
    if (!fighter.fighting) continue;
    if (!canHit(creep.x, creep.y, creep.acquire, fighter.x, fighter.y, fighter.collision)) continue;
    const dx = creep.x - fighter.x;
    const dy = creep.y - fighter.y;
    const distance = dx * dx + dy * dy;
    if (!best || distance < bestDistance || (distance === bestDistance && fighter.id < best.id)) {
      best = fighter;
      bestDistance = distance;
    }
  }
  return best !== undefined && canHit(creep.x, creep.y, creep.range, best.x, best.y, best.collision);
}

export const CREEP_MOVING = 0xf4f1e6;
export const CREEP_HOLDING = 0xf0d78c;
export const CREEP_LEAKED = 0x8a5a4a;

export function creepTint(creep: CreepState, holding: boolean): number {
  if (creep.leaked) return CREEP_LEAKED;
  return holding ? CREEP_HOLDING : CREEP_MOVING;
}

export function shotFired(previousMs: number | undefined, nextMs: number): boolean {
  return previousMs !== undefined && nextMs > previousMs;
}

export function rootTowers(towers: readonly Tower[] = mech.towers): Tower[] {
  const upgraded = new Set(towers.flatMap((tower) => tower.upgradesTo));
  return towers.filter((tower) => !upgraded.has(tower.fighterId));
}

export function towerByFighter(fighterId: string, towers: readonly Tower[] = mech.towers): Tower | undefined {
  return towers.find((tower) => tower.fighterId === fighterId);
}

export function chainRoot(fighterId: string, towers: readonly Tower[] = mech.towers): Tower | undefined {
  const parent = new Map<string, Tower>();
  for (const tower of towers) {
    for (const next of tower.upgradesTo) parent.set(next, tower);
  }
  let current = towerByFighter(fighterId, towers);
  const seen = new Set<string>();
  while (current && parent.has(current.fighterId) && !seen.has(current.fighterId)) {
    seen.add(current.fighterId);
    current = parent.get(current.fighterId);
  }
  return current;
}

const CHAIN_COLOR: Record<string, number> = {
  Peewee: 0xd8c39a,
  Infantry: 0x8aa0b4,
  Captain: 0x6ea86a,
  Tempest: 0xe08a3c,
  Cyborg: 0x8a6bb5,
  Neotank: 0xb5523a,
};

export function chainColor(fighterId: string, towers: readonly Tower[] = mech.towers): number {
  const root = chainRoot(fighterId, towers);
  return CHAIN_COLOR[root?.name ?? ""] ?? 0xe7e4d8;
}

/** Full list value while the tower is fresh, half after a round. Nothing during combat. */
export function sellPayout(value: number, sellGold: number, fresh: boolean, phase: "prepare" | "combat"): number | null {
  if (phase === "combat") return null;
  return fresh ? value : sellGold;
}

export function buildCommand(fighterId: string, slot: number, side: Side) {
  return { type: "build" as const, fighterId, slot, side };
}

export function prepareSeconds(prepareMs: number): number {
  return Math.ceil(prepareMs / 1000);
}

export function refusalText(reason: string | undefined): string {
  switch (reason) {
    case "gold":
      return "не хватает золота";
    case "occupied":
      return "клетка занята";
    case "root":
      return "сначала базовая башня";
    case "path":
      return "нет такого апгрейда";
    case "round":
      return "продажа после волны";
    case "ended":
      return "матч закончен";
    default:
      return "не вышло";
  }
}

export function cells(path: readonly Point[] = LEFT_LANE, slots = LANE_SLOTS, cellSize = CELL_SIZE): { cell: Cell; at: Point }[] {
  const placed: { cell: Cell; at: Point }[] = [];
  for (let slot = 0; slot < slots; slot += 1) {
    for (const side of ["north", "south"] as const) {
      placed.push({ cell: { slot, side }, at: towerPosition(path, slot, side, cellSize) });
    }
  }
  return placed;
}

export function nearestCell(x: number, y: number, frame: Frame, path: readonly Point[] = LEFT_LANE): Cell {
  const placed = cells(path);
  let best = placed[0];
  let bestDistance = Infinity;
  for (const item of placed) {
    const screen = project(frame, item.at);
    const dx = screen.x - x;
    const dy = screen.y - y;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      best = item;
      bestDistance = distance;
    }
  }
  return best.cell;
}

/** Same button stays quiet until the report or a later snapshot. A different button may go out. */
export function lockSend(lock: SendLock | null, key: string, tick: number): SendLock | null {
  if (lock?.key === key) return null;
  return { key, tick };
}

export function unlockSend(lock: SendLock | null, stateTick: number | null, report: boolean): SendLock | null {
  if (!lock) return null;
  if (report || (stateTick !== null && stateTick > lock.tick)) return null;
  return lock;
}
