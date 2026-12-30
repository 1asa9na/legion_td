import {
  creeps as catalogCreeps,
  field as defaultField,
  king as catalogKing,
  kingUpgradeById,
  mech,
  sendById,
  STARTING_LUMBER,
  waves as catalogWaves,
  type CombatStats,
  type Creep,
  type FieldData,
  type King,
  type KingUpgradeKind,
  type Point,
  type Tower,
  type Wave,
} from "@legion/content";
import { DEFAULT_CALL_RADIUS, signalTargets, type AggroStrategy } from "./aggro.js";
import {
  beginTickDebug,
  emptyDebug,
  notePath,
  noteShot,
  noteTargetBefore,
  takeTickBag,
  tickStrategies,
  type MatchDebug,
  type UnitTickDebug,
} from "./debug.js";
import { averageDamage, canHit, shotDamage } from "./combat.js";
import { TICK_MS } from "./clock.js";
import {
  blockFootprint,
  buildFlowField,
  cellCenter,
  canPlace,
  circleOpen,
  clearBlocked,
  flowAt,
  footprintCenter,
  insideRect,
  isBlocked,
  isBuildable,
  isOpen,
  lineOpen,
  makeGrid,
  worldToCell,
  type Cell,
  type FlowField,
  type Grid,
} from "./grid.js";

export const DEFAULT_STARTING_GOLD = 100;
export const DEFAULT_STARTING_LUMBER = STARTING_LUMBER;
export const DEFAULT_KING_HP = catalogKing.stats.hp;
/** 1v1 west/east. Solo tests use one seat; the room uses two. */
export const DEFAULT_SEATS = 1;

/** Start Game hardcodes the first wait. Later rounds use the wave table. */
export const OPENING_PREPARE_MS = 90_000;

/** Spawn Creeps sets move speed to 0, then restores it after 2 seconds. */
export const SPAWN_HOLD_MS = 2_000;

/** The map warps fighters to the king every 0.6 s. */
export const WARP_CHECK_MS = 600;

export type Phase = "prepare" | "combat";
export type Outcome = "playing" | "defeated" | "cleared";
export type ArenaId = "yard" | "king";
export type FighterOrder = "held" | "advance" | "chase" | "attack" | "defend" | "dead";
export type CreepOrder = "advance" | "chase" | "attack" | "king";

export { AGGRO_STRATEGIES, DEFAULT_CALL_RADIUS } from "./aggro.js";

/** Id 0 belongs to the king, so creeps can target it with the same field. */
export const KING_ID = 0;

/** Seat index: 0 = west/P1, 1 = east opponent in 1v1. */
export type PlayerId = 0 | 1;

export interface PlayerState {
  id: PlayerId;
  gold: number;
  lumber: number;
  /** Persistent income. Sends and king upgrades raise it. Building a tower does not. */
  income: number;
  roundGold: number;
  kingHp: number;
  kingMaxHp: number;
  kingCooldownMs: number;
  kingTargetId: number | null;
  /** Purchase count only. Combat hit points and damage stay the catalog values. */
  kingHpLevel: number;
  kingAttackLevel: number;
  kingRegenLevel: number;
  /** Summon ids that spawn on this seat when the next wave starts. */
  pendingSends: string[];
}

export type Command =
  | { type: "build"; fighterId: string; col: number; row: number; player?: PlayerId }
  | { type: "upgrade"; id: number; fighterId: string; player?: PlayerId }
  | { type: "sell"; id: number; player?: PlayerId }
  | { type: "start"; player?: PlayerId }
  | { type: "send"; summonId: string; player?: PlayerId }
  | { type: "kingUpgrade"; upgradeId: string; player?: PlayerId };

export type CommandFailure =
  | "ended"
  | "gold"
  | "lumber"
  | "occupied"
  | "unknown"
  | "root"
  | "path"
  | "seat"
  | "opponent"
  | "max"
  | "missing"
  | "cell"
  | "round";

export interface CommandReport {
  ok: boolean;
  reason?: CommandFailure;
  id?: number;
}

export type MatchEvent =
  | {
      kind: "shot";
      source: "fighter" | "creep" | "king";
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      attackType: CombatStats["attackType"];
    }
  | { kind: "death"; unit: "creep" | "fighter"; id: number; x: number; y: number }
  | {
      kind: "warp";
      unit: "creep" | "fighter";
      id: number;
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
    }
  | { kind: "build"; id: number; col: number; row: number }
  | { kind: "sell"; id: number; col: number; row: number }
  | { kind: "upgrade"; id: number; fighterId: string; x: number; y: number }
  | { kind: "wave"; level: number; count: number }
  | { kind: "round"; level: number; gold: number }
  | { kind: "defeat" }
  | { kind: "clear" };

export interface TowerState {
  id: number;
  owner: PlayerId;
  fighterId: string;
  /** Top-left cell of the footprint. */
  col: number;
  row: number;
  /** Building center; fighters spawn here and return here between rounds. */
  homeX: number;
  homeY: number;
  /** The mobile fighter's position. */
  x: number;
  y: number;
  /** Collision radius of the mobile fighter. */
  collision: number;
  arena: ArenaId;
  cooldownMs: number;
  hp: number;
  maxHp: number;
  /** Built since the last round ended. Sells for the full list value. */
  fresh: boolean;
  /** A fighter exists for this building in the current round. */
  fighting: boolean;
  /** The fighter has acquired a target at least once and may move. */
  active: boolean;
  targetId: number | null;
  order: FighterOrder;
}

export interface CreepState {
  id: number;
  /** Yard and king this creep fights on. */
  lane: PlayerId;
  creepId: string;
  hp: number;
  maxHp: number;
  armor: number;
  armorType: CombatStats["armorType"];
  attackType: CombatStats["attackType"];
  damage: number;
  cooldownMs: number;
  attackMs: number;
  range: number;
  acquire: number;
  collision: number;
  moveSpeed: number;
  bounty: number;
  /** Barracks send. Bounty stays 0. */
  summoned?: boolean;
  x: number;
  y: number;
  arena: ArenaId;
  order: CreepOrder;
  targetId: number | null;
  waypoint: number;
  leaked: boolean;
  warped: boolean;
}

export interface MatchState {
  tick: number;
  phase: Phase;
  outcome: Outcome;
  waveIndex: number;
  waveLevel: number;
  prepareMs: number;
  holdMs: number;
  /** Mirror of `players[0]`. */
  gold: number;
  /** Mirror of `players[0].lumber`. */
  lumber: number;
  /** Mirror of `players[0].income`. Sends and king upgrades raise it. Building a tower does not. */
  income: number;
  roundGold: number;
  /** Mirror of `players[0]`. */
  kingHp: number;
  kingMaxHp: number;
  kingCooldownMs: number;
  kingTargetId: number | null;
  players: PlayerState[];
  towers: TowerState[];
  creeps: CreepState[];
  /** Events of the tick that just ran. The client draws shots and deaths from them. */
  events: MatchEvent[];
  nextId: number;
}

export interface MatchOptions {
  towers?: readonly Tower[];
  creeps?: Readonly<Record<string, Creep>>;
  waves?: readonly Wave[];
  king?: King;
  field?: FieldData;
  startingGold?: number;
  /** Defaults to `DEFAULT_SEATS`. Solo tests use one seat; a 1v1 room uses two. */
  seats?: 1 | 2;
  startingLumber?: number;
  openingPrepareMs?: number;
  footprint?: number;
  /** Overrides DEFAULT_CALL_RADIUS. Zero turns the neighbour signal off. */
  callRadius?: number;
}

interface YardFlows {
  spawn: FlowField;
  mid: FlowField;
  gate: FlowField;
}

interface MatchRules {
  towers: readonly Tower[];
  towerById: Map<string, Tower>;
  roots: Set<string>;
  creeps: Readonly<Record<string, Creep>>;
  waves: readonly Wave[];
  king: King;
  field: FieldData;
  footprint: number;
  callRadius: number;
  openingPrepareMs: number;
  firstPrepare: boolean;
  /** Alias of `yards[0]` for solo helpers such as `canBuildAt`. */
  yard: Grid;
  /** One pathing grid per seat. Same field geometry, separate copies. */
  yards: Grid[];
  kingGrid: Grid;
  yardFlows: YardFlows[];
  kingFlow: FlowField;
}

export interface Match {
  readonly rules: MatchRules;
  state: MatchState;
  /** Last combat tick notes. Not part of `MatchState` and not sent to the Telegram client. */
  debug: MatchDebug;
}

export type { MatchDebug, UnitTickDebug } from "./debug.js";

export function createMatch(options: MatchOptions = {}): Match {
  const towers = options.towers ?? mech.towers;
  const creeps = options.creeps ?? catalogCreeps;
  const waves = options.waves ?? catalogWaves;
  const king = options.king ?? catalogKing;
  const fieldData = options.field ?? defaultField;
  const towerById = new Map(towers.map((tower) => [tower.fighterId, tower]));
  const upgraded = new Set(towers.flatMap((tower) => tower.upgradesTo));
  for (const wave of waves) {
    if (!creeps[wave.creepId]) {
      throw new Error(`wave ${wave.level} references unknown creep ${wave.creepId}`);
    }
  }

  const seats = options.seats ?? DEFAULT_SEATS;
  const startingGold = options.startingGold ?? DEFAULT_STARTING_GOLD;
  const startingLumber = options.startingLumber ?? DEFAULT_STARTING_LUMBER;
  const roundGold = waves[0]?.endRoundGold ?? 0;
  const kingHp = king.stats.hp;
  const players: PlayerState[] = [];
  const yards: Grid[] = [];
  for (let seat = 0; seat < seats; seat += 1) {
    players.push(makePlayer(seat as PlayerId, startingGold, startingLumber, roundGold, kingHp));
    yards.push(makeGrid(fieldData.arenas.yard, fieldData.cell));
  }
  const kingGrid = makeGrid(fieldData.arenas.king, fieldData.cell);
  const match: Match = {
    rules: {
      towers,
      towerById,
      roots: new Set(towers.map((tower) => tower.fighterId).filter((id) => !upgraded.has(id))),
      creeps,
      waves,
      king,
      field: fieldData,
      footprint: options.footprint ?? fieldData.footprint,
      callRadius: options.callRadius ?? DEFAULT_CALL_RADIUS,
      openingPrepareMs: options.openingPrepareMs ?? OPENING_PREPARE_MS,
      firstPrepare: true,
      yard: yards[0],
      yards,
      kingGrid,
      yardFlows: yards.map((yard) => emptyYardFlows(yard)),
      kingFlow: buildFlowField(kingGrid, goalsFor(kingGrid, [kingPoint(fieldData)])),
    },
    debug: emptyDebug(),
    state: {
      tick: 0,
      phase: "prepare",
      outcome: waves.length === 0 ? "cleared" : "playing",
      waveIndex: 0,
      waveLevel: waves[0]?.level ?? 0,
      prepareMs: 0,
      holdMs: 0,
      gold: startingGold,
      lumber: startingLumber,
      income: 0,
      roundGold,
      kingHp,
      kingMaxHp: kingHp,
      kingCooldownMs: 0,
      kingTargetId: null,
      players,
      towers: [],
      creeps: [],
      events: [],
      nextId: 1,
    },
  };
  refreshFlows(match);
  if (match.state.outcome === "playing") beginPrepare(match);
  return match;
}

function makePlayer(
  id: PlayerId,
  gold: number,
  lumber: number,
  roundGold: number,
  kingHp: number,
): PlayerState {
  return {
    id,
    gold,
    lumber,
    income: 0,
    roundGold,
    kingHp,
    kingMaxHp: kingHp,
    kingCooldownMs: 0,
    kingTargetId: null,
    kingHpLevel: 0,
    kingAttackLevel: 0,
    kingRegenLevel: 0,
    pendingSends: [],
  };
}

/** Copies seat 0 onto the top-level gold, lumber, income, and king fields. */
function syncPrimary(state: MatchState): void {
  const primary = state.players[0];
  if (!primary) return;
  state.gold = primary.gold;
  state.lumber = primary.lumber;
  state.income = primary.income;
  state.roundGold = primary.roundGold;
  state.kingHp = primary.kingHp;
  state.kingMaxHp = primary.kingMaxHp;
  state.kingCooldownMs = primary.kingCooldownMs;
  state.kingTargetId = primary.kingTargetId;
}

function emptyYardFlows(grid: Grid): YardFlows {
  const empty = buildFlowField(grid, []);
  return { spawn: empty, mid: empty, gate: empty };
}

function goalsFor(grid: Grid, points: readonly Point[]): Cell[] {
  return points.map((point) => nearestOpenGoal(grid, point));
}

/**
 * A tower can stand on the cell a flow field wants to reach. The field then
 * routes to the closest open cell instead of going blank.
 */
function nearestOpenGoal(grid: Grid, point: Point): Cell {
  const { col, row } = worldToCell(grid, point.x, point.y);
  if (isOpen(grid, col, row)) return { col, row };
  for (let radius = 1; radius <= 12; radius += 1) {
    let best: Cell | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const candidate = { col: col + dx, row: row + dy };
        if (!isOpen(grid, candidate.col, candidate.row)) continue;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) {
          best = candidate;
          bestDistance = distance;
        }
      }
    }
    if (best) return best;
  }
  return { col, row };
}

function kingPoint(fieldData: FieldData): Point {
  return { x: fieldData.king.x, y: fieldData.king.y };
}

/** Towers block only their owner's yard. Each build or sale rebuilds that seat's flows. */
function refreshFlows(match: Match): void {
  const { rules, state } = match;
  const fieldData = rules.field;
  const gatePoint = fieldData.yardPath[fieldData.yardPath.length - 1] ?? fieldData.spawn;
  for (let seat = 0; seat < rules.yards.length; seat += 1) {
    const yard = rules.yards[seat];
    clearBlocked(yard);
    for (const tower of state.towers) {
      if (tower.owner !== seat) continue;
      blockFootprint(yard, tower.col, tower.row, rules.footprint, true);
    }
    rules.yardFlows[seat] = {
      spawn: buildFlowField(yard, goalsFor(yard, [fieldData.spawn])),
      mid: buildFlowField(yard, goalsFor(yard, [fieldData.yardPath[0] ?? fieldData.spawn])),
      gate: buildFlowField(yard, goalsFor(yard, [gatePoint])),
    };
  }
  rules.kingFlow = buildFlowField(rules.kingGrid, goalsFor(rules.kingGrid, [kingPoint(fieldData)]));
}

export function step(match: Match, commands: readonly Command[] = []): CommandReport[] {
  if (match.state.outcome !== "playing") {
    return commands.map(() => ({ ok: false, reason: "ended" as const }));
  }
  match.state.events = [];
  const reports = commands.map((command) => applyCommand(match, command));
  if (match.state.phase === "prepare") tickPrepare(match);
  else tickCombat(match);
  match.state.tick += 1;
  match.debug.tick = match.state.tick;
  return reports;
}

function beginPrepare(match: Match): void {
  const wave = match.rules.waves[match.state.waveIndex];
  match.state.phase = "prepare";
  match.state.waveLevel = wave.level;
  for (const player of match.state.players) player.roundGold = wave.endRoundGold;
  syncPrimary(match.state);
  match.state.prepareMs = match.rules.firstPrepare
    ? match.rules.openingPrepareMs
    : Math.round(wave.prepareSeconds * 1000);
  match.rules.firstPrepare = false;
  match.state.holdMs = 0;
  match.state.creeps = [];
  for (const tower of match.state.towers) resetTower(match, tower);
}

function resetTower(match: Match, tower: TowerState): void {
  const definition = match.rules.towerById.get(tower.fighterId);
  tower.fighting = false;
  tower.active = false;
  tower.order = "held";
  tower.targetId = null;
  tower.arena = "yard";
  tower.hp = definition?.stats.hp ?? tower.maxHp;
  tower.maxHp = definition?.stats.hp ?? tower.maxHp;
  tower.cooldownMs = 0;
  tower.x = tower.homeX;
  tower.y = tower.homeY;
}

function beginCombat(match: Match): void {
  match.state.phase = "combat";
  match.state.holdMs = SPAWN_HOLD_MS;
  for (const tower of match.state.towers) {
    const definition = match.rules.towerById.get(tower.fighterId);
    if (!definition) continue;
    tower.fighting = true;
    tower.active = false;
    tower.order = "held";
    tower.targetId = null;
    tower.arena = "yard";
    tower.hp = definition.stats.hp;
    tower.maxHp = definition.stats.hp;
    tower.cooldownMs = 0;
    tower.x = tower.homeX;
    tower.y = tower.homeY;
  }
  spawnWave(match);
}

function tickPrepare(match: Match): void {
  match.state.prepareMs -= TICK_MS;
  if (match.state.prepareMs > 0) {
    match.debug = { tick: match.state.tick, units: [], towerCells: match.state.towers.map((tower) => ({ id: tower.id, owner: tower.owner, col: tower.col, row: tower.row })), nonFinite: [] };
    return;
  }
  match.state.prepareMs = 0;
  beginCombat(match);
  tickCombat(match);
}

function tickCombat(match: Match): void {
  const { state } = match;
  const holding = state.holdMs > 0;
  if (holding) state.holdMs = Math.max(0, state.holdMs - TICK_MS);

  beginTickDebug(match);
  for (const tower of state.towers) noteTargetBefore(match, tower.id, tower.targetId);
  for (const creep of state.creeps) noteTargetBefore(match, creep.id, creep.targetId);
  resolveAggression(match);
  updateFighters(match);
  updateCreeps(match, holding);
  updateKing(match);
  separateUnits(match);
  removeDeadCreeps(match);
  maybeWarpFighters(match);
  finishTickDebug(match);

  if (state.players.some((player) => player.kingHp <= 0)) {
    for (const player of state.players) {
      if (player.kingHp <= 0) player.kingHp = 0;
    }
    syncPrimary(state);
    state.outcome = "defeated";
    state.creeps = [];
    state.events.push({ kind: "defeat" });
    return;
  }
  if (state.creeps.length === 0) endRound(match);
}

function spawnWave(match: Match): void {
  const { state, rules } = match;
  const wave = rules.waves[state.waveIndex];
  const definition = rules.creeps[wave.creepId];
  for (const player of state.players) {
    for (let index = 0; index < wave.count; index += 1) {
      spawnCreep(match, definition.id, definition.stats, wave.bounty, player.id, index, false);
    }
    for (let index = 0; index < player.pendingSends.length; index += 1) {
      const send = sendById[player.pendingSends[index] ?? ""];
      if (!send) continue;
      spawnCreep(match, send.id, send.stats, 0, player.id, wave.count + index, true);
    }
    player.pendingSends = [];
  }
  state.events.push({ kind: "wave", level: wave.level, count: wave.count });
}

function spawnCreep(
  match: Match,
  creepId: string,
  stats: CombatStats,
  bounty: number,
  lane: PlayerId,
  slot: number,
  summoned: boolean,
): void {
  const { state, rules } = match;
  const offset = ringOffset(slot, 18);
  const creep: CreepState = {
    id: state.nextId,
    lane,
    creepId,
    hp: stats.hp,
    maxHp: stats.hp,
    armor: stats.armor,
    armorType: stats.armorType,
    attackType: stats.attackType,
    damage: averageDamage(stats.damageMin, stats.damageMax),
    cooldownMs: 0,
    attackMs: Math.round(stats.cooldown * 1000),
    range: stats.range,
    acquire: stats.acquire,
    collision: stats.collision,
    moveSpeed: stats.moveSpeed,
    bounty,
    summoned,
    x: rules.field.spawn.x + offset.x,
    y: rules.field.spawn.y + offset.y,
    arena: "yard",
    order: "advance",
    targetId: null,
    waypoint: 0,
    leaked: false,
    warped: false,
  };
  state.nextId += 1;
  state.creeps.push(creep);
}

/** A deterministic sunflower spiral, so a wave never stacks on one point. */
function ringOffset(index: number, scale: number): Point {
  if (index === 0) return { x: 0, y: 0 };
  const angle = index * 2.399963229728653;
  const radius = scale * Math.sqrt(index);
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

function towerDefinition(match: Match, tower: TowerState): Tower | undefined {
  return match.rules.towerById.get(tower.fighterId);
}

/**
 * Choose every fighter and creep target before anyone moves.
 * Strategies run in `AGGRO_STRATEGIES` order. See `aggro.ts`.
 */
function resolveAggression(match: Match): void {
  const { state, rules } = match;
  const fighters = state.towers.filter((tower) => tower.fighting && tower.hp > 0);
  const creeps = state.creeps.filter((creep) => creep.hp > 0);
  const strategies = tickStrategies(match);

  for (const tower of fighters) {
    const definition = towerDefinition(match, tower);
    const held = heldCreep(match, tower);
    const acquired = held || !definition ? undefined : nearestCreep(match, tower, definition.stats.acquire);
    tower.targetId = held?.id ?? acquired?.id ?? null;
    if (held) strategies.set(tower.id, "hold");
    else if (acquired) strategies.set(tower.id, "acquire");
  }
  for (const creep of creeps) {
    const held = heldEnemy(match, creep);
    const acquired = held ? undefined : nearestEnemy(match, creep);
    creep.targetId = held?.id ?? acquired?.id ?? null;
    if (held) strategies.set(creep.id, "hold");
    else if (acquired) strategies.set(creep.id, "acquire");
  }

  for (const creep of creeps) {
    if (creep.targetId !== null) continue;
    const attacker = creepAggressor(match, creep);
    if (attacker) {
      creep.targetId = attacker.id;
      strategies.set(creep.id, "retaliate");
    }
  }
  for (const tower of fighters) {
    if (tower.targetId !== null) continue;
    const attacker = fighterAggressor(match, tower);
    if (attacker) {
      tower.targetId = attacker.id;
      strategies.set(tower.id, "retaliate");
    }
  }

  const creepTargets = new Map<number, number>();
  const aggroedCreeps = new Set<number>();
  for (const creep of creeps) {
    if (creep.targetId !== null) creepTargets.set(creep.id, creep.targetId);
    if (creepIsAggroed(match, creep)) aggroedCreeps.add(creep.id);
  }
  const creepHeard = signalTargets(
    creeps.map((creep) => ({ id: creep.id, x: creep.x, y: creep.y, arena: creep.arena, side: creep.lane })),
    creepTargets,
    aggroedCreeps,
    rules.callRadius,
  );
  for (const creep of creeps) {
    if (creep.targetId !== null) continue;
    const heard = creepHeard.get(creep.id);
    if (heard !== undefined && enemyById(match, creep, heard)) {
      creep.targetId = heard;
      strategies.set(creep.id, "signal");
    }
  }

  const fighterTargets = new Map<number, number>();
  const aggroedFighters = new Set<number>();
  for (const tower of fighters) {
    if (tower.targetId !== null) fighterTargets.set(tower.id, tower.targetId);
    if (fighterIsAggroed(match, tower)) aggroedFighters.add(tower.id);
  }
  const fighterHeard = signalTargets(
    fighters.map((tower) => ({ id: tower.id, x: tower.x, y: tower.y, arena: tower.arena, side: tower.owner })),
    fighterTargets,
    aggroedFighters,
    rules.callRadius,
  );
  for (const tower of fighters) {
    if (tower.targetId !== null) continue;
    const heard = fighterHeard.get(tower.id);
    const creep = heard === undefined ? undefined : state.creeps.find((item) => item.id === heard);
    if (creep && creep.hp > 0 && creep.arena === tower.arena) {
      tower.targetId = creep.id;
      strategies.set(tower.id, "signal");
    }
  }
}

function updateFighters(match: Match): void {
  const { state, rules } = match;
  const towers = [...state.towers].sort((a, b) => a.id - b.id);

  for (const tower of towers) {
    if (!tower.fighting || tower.hp <= 0) continue;
    const definition = towerDefinition(match, tower);
    if (!definition) continue;
    const stats = definition.stats;
    const grid = tower.arena === "king" ? rules.kingGrid : rules.yards[tower.owner];
    tower.cooldownMs = Math.max(0, tower.cooldownMs - TICK_MS);

    const chosen = tower.targetId === null ? undefined : state.creeps.find((item) => item.id === tower.targetId);
    const target = chosen && chosen.hp > 0 && chosen.arena === tower.arena ? chosen : undefined;
    if (!tower.active) {
      if (!target) {
        tower.order = "held";
        tower.targetId = null;
        continue;
      }
      tower.active = true;
    }

    if (target) {
      tower.targetId = target.id;
      if (canHit(tower.x, tower.y, stats.range, target.x, target.y, target.collision)) {
        tower.order = "attack";
        if (tower.cooldownMs <= 0) {
          const damage = shotDamage(
            stats.attackType,
            averageDamage(stats.damageMin, stats.damageMax),
            target.armor,
            target.armorType,
          );
          target.hp -= damage;
          tower.cooldownMs += Math.round(stats.cooldown * 1000);
          noteShot(match, tower.id);
          state.events.push({
            kind: "shot",
            source: "fighter",
            fromX: tower.x,
            fromY: tower.y,
            toX: target.x,
            toY: target.y,
            attackType: stats.attackType,
          });
        }
      } else {
        tower.order = "chase";
        moveUnit(
          grid,
          tower,
          target.x,
          target.y,
          definition.moveSpeed,
          true,
          towerFlow(match, tower),
        );
      }
      continue;
    }

    tower.targetId = null;
    if (tower.arena === "king") {
      tower.order = "defend";
      moveUnit(grid, tower, rules.field.kingDefend.x, rules.field.kingDefend.y, definition.moveSpeed, true, null);
    } else {
      tower.order = "advance";
      moveUnit(
        grid,
        tower,
        rules.field.spawn.x,
        rules.field.spawn.y,
        definition.moveSpeed,
        true,
        rules.yardFlows[tower.owner].spawn,
      );
    }
  }
}

function towerFlow(match: Match, tower: TowerState): FlowField {
  if (tower.arena === "king") return match.rules.kingFlow;
  return match.rules.yardFlows[tower.owner].spawn;
}

function creepFlow(match: Match, creep: CreepState): FlowField {
  if (creep.arena === "king") return match.rules.kingFlow;
  const flows = match.rules.yardFlows[creep.lane];
  return creep.waypoint === 0 ? flows.mid : flows.gate;
}

function updateCreeps(match: Match, holding: boolean): void {
  const { state, rules } = match;
  const creeps = [...state.creeps].sort((a, b) => a.id - b.id);

  for (const creep of creeps) {
    if (creep.hp <= 0) continue;
    creep.cooldownMs = Math.max(0, creep.cooldownMs - TICK_MS);
    noteCreepPathGoal(match, creep);
    const yard = rules.yards[creep.lane];
    const target = creep.targetId === null ? undefined : enemyById(match, creep, creep.targetId);
    if (target) {
      creep.targetId = target.id;
      if (canHit(creep.x, creep.y, creep.range, target.x, target.y, target.collision)) {
        creep.order = "attack";
        if (creep.cooldownMs <= 0) strike(match, creep, target);
      } else {
        creep.order = "chase";
        if (!holding) {
          const grid = creep.arena === "king" ? rules.kingGrid : yard;
          moveUnit(grid, creep, target.x, target.y, creep.moveSpeed, true, creepFlow(match, creep));
        }
      }
      continue;
    }

    creep.targetId = null;
    if (holding) continue;
    if (creep.arena === "king") {
      creep.order = "king";
      notePath(match, creep.id, creep.waypoint, rules.field.king.x, rules.field.king.y);
      moveUnit(
        rules.kingGrid,
        creep,
        rules.field.king.x,
        rules.field.king.y,
        creep.moveSpeed,
        true,
        rules.kingFlow,
      );
      continue;
    }

    creep.order = "advance";
    const path = rules.field.yardPath;
    const last = path.length - 1;
    const goal = path[Math.min(creep.waypoint, last)];
    const distance = Math.hypot(goal.x - creep.x, goal.y - creep.y);
    // One and a half cells: the open cell nearest a tower-covered waypoint can
    // be a diagonal step away.
    if (distance < 96) {
      if (creep.waypoint < last) {
        creep.waypoint += 1;
      } else {
        enterKing(match, creep);
        continue;
      }
    }
    const next = path[Math.min(creep.waypoint, last)];
    notePath(match, creep.id, creep.waypoint, next.x, next.y);
    const flow = creepFlow(match, creep);
    const direction = flowAt(yard, flow, creep.x, creep.y);
    if (!direction && !insideRect(creep, rules.field.gate)) {
      // Walled in by towers: the map would still let the wave through, so it
      // leaks to the king instead of standing in a pocket until the match ends.
      warpCreep(match, creep);
      continue;
    }
    moveUnit(yard, creep, next.x, next.y, creep.moveSpeed, true, flow);
    if (insideRect(creep, rules.field.gate)) warpCreep(match, creep);
  }
}

/** A wave of more than one creep stops paying bounty once it passes the map's no-bounty line. */
function markLeaked(match: Match, creep: CreepState): void {
  if (match.rules.waves[match.state.waveIndex].count !== 1) creep.leaked = true;
}

/** The corridor ends where the king's platform begins: the creep just walks on, no teleport. */
function enterKing(match: Match, creep: CreepState): void {
  creep.arena = "king";
  creep.waypoint = 0;
  creep.targetId = null;
  creep.order = "king";
  markLeaked(match, creep);
}

interface TargetRef {
  id: number;
  x: number;
  y: number;
  collision: number;
  kind: "tower" | "king";
}

/** An enemy currently has this creep as its target. */
function creepIsAggroed(match: Match, creep: CreepState): boolean {
  for (const tower of match.state.towers) {
    if (tower.fighting && tower.hp > 0 && tower.arena === creep.arena && tower.targetId === creep.id) return true;
  }
  if (creep.arena !== "king") return false;
  return match.state.players.some((player) => player.kingTargetId === creep.id);
}

/** An enemy currently has this fighter as its target. */
function fighterIsAggroed(match: Match, tower: TowerState): boolean {
  return match.state.creeps.some(
    (creep) => creep.hp > 0 && creep.arena === tower.arena && creep.targetId === tower.id,
  );
}

/** Nearest fighter or king that is targeting this creep. Ties go to the lower id. */
function creepAggressor(match: Match, creep: CreepState): TargetRef | undefined {
  let best: TargetRef | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const tower of match.state.towers) {
    if (!tower.fighting || tower.hp <= 0 || tower.arena !== creep.arena || tower.targetId !== creep.id) continue;
    const definition = towerDefinition(match, tower);
    if (!definition) continue;
    const dx = creep.x - tower.x;
    const dy = creep.y - tower.y;
    const distance = dx * dx + dy * dy;
    if (
      best === undefined ||
      distance < bestDistance ||
      (distance === bestDistance && tower.id < best.id)
    ) {
      best = { id: tower.id, x: tower.x, y: tower.y, collision: definition.collision, kind: "tower" };
      bestDistance = distance;
    }
  }
  const king = match.rules.field.king;
  const kingStats = match.rules.king.stats;
  if (creep.arena === "king" && match.state.players.some((player) => player.kingTargetId === creep.id)) {
    const dx = creep.x - king.x;
    const dy = creep.y - king.y;
    const distance = dx * dx + dy * dy;
    if (best === undefined || distance < bestDistance) {
      best = { id: KING_ID, x: king.x, y: king.y, collision: kingStats.collision, kind: "king" };
    }
  }
  return best;
}

/** Nearest creep that is targeting this fighter. Ties go to the lower id. */
function fighterAggressor(match: Match, tower: TowerState): CreepState | undefined {
  let best: CreepState | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const creep of match.state.creeps) {
    if (creep.hp <= 0 || creep.arena !== tower.arena || creep.targetId !== tower.id) continue;
    const dx = tower.x - creep.x;
    const dy = tower.y - creep.y;
    const distance = dx * dx + dy * dy;
    if (
      best === undefined ||
      distance < bestDistance ||
      (distance === bestDistance && creep.id < best.id)
    ) {
      best = creep;
      bestDistance = distance;
    }
  }
  return best;
}

/** Keep the current creep while it is alive in this arena, even outside acquire. */
function heldCreep(match: Match, tower: TowerState): CreepState | undefined {
  if (tower.targetId === null) return undefined;
  const creep = match.state.creeps.find((item) => item.id === tower.targetId);
  if (!creep || creep.hp <= 0 || creep.arena !== tower.arena) return undefined;
  return creep;
}

function nearestCreep(match: Match, tower: TowerState, acquire: number): CreepState | undefined {
  let best: CreepState | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const creep of match.state.creeps) {
    if (creep.hp <= 0 || creep.arena !== tower.arena || creep.lane !== tower.owner) continue;
    if (!canHit(tower.x, tower.y, acquire, creep.x, creep.y, creep.collision)) continue;
    const dx = tower.x - creep.x;
    const dy = tower.y - creep.y;
    const distance = dx * dx + dy * dy;
    if (
      best === undefined ||
      distance < bestDistance ||
      (distance === bestDistance && creep.id < best.id)
    ) {
      best = creep;
      bestDistance = distance;
    }
  }
  return best;
}

/** Keep the current fighter or king while it is alive in this arena, even outside acquire. */
function heldEnemy(match: Match, creep: CreepState): TargetRef | undefined {
  if (creep.targetId === null) return undefined;
  return enemyById(match, creep, creep.targetId);
}

/** A fighter or the king by id, if a creep in this arena may still fight it. */
function enemyById(match: Match, creep: CreepState, id: number): TargetRef | undefined {
  if (id === KING_ID) {
    if (creep.arena !== "king") return undefined;
    const { king } = match.rules.field;
    return { id: KING_ID, x: king.x, y: king.y, collision: match.rules.king.stats.collision, kind: "king" };
  }
  const tower = match.state.towers.find((item) => item.id === id);
  if (!tower || !tower.fighting || tower.hp <= 0 || tower.arena !== creep.arena) return undefined;
  const definition = towerDefinition(match, tower);
  if (!definition) return undefined;
  return { id: tower.id, x: tower.x, y: tower.y, collision: definition.collision, kind: "tower" };
}

function nearestEnemy(match: Match, creep: CreepState): TargetRef | undefined {
  let best: TargetRef | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const tower of match.state.towers) {
    if (!tower.fighting || tower.hp <= 0 || tower.arena !== creep.arena || tower.owner !== creep.lane) {
      continue;
    }
    const definition = towerDefinition(match, tower);
    if (!definition) continue;
    if (!canHit(creep.x, creep.y, creep.acquire, tower.x, tower.y, definition.collision)) continue;
    const dx = creep.x - tower.x;
    const dy = creep.y - tower.y;
    const distance = dx * dx + dy * dy;
    if (
      best === undefined ||
      distance < bestDistance ||
      (distance === bestDistance && tower.id < best.id)
    ) {
      best = { id: tower.id, x: tower.x, y: tower.y, collision: definition.collision, kind: "tower" };
      bestDistance = distance;
    }
  }
  const king = match.rules.field.king;
  const kingStats = match.rules.king.stats;
  if (
    creep.arena === "king" &&
    canHit(creep.x, creep.y, creep.acquire, king.x, king.y, kingStats.collision)
  ) {
    const dx = creep.x - king.x;
    const dy = creep.y - king.y;
    const distance = dx * dx + dy * dy;
    if (best === undefined || distance < bestDistance) {
      best = { id: KING_ID, x: king.x, y: king.y, collision: kingStats.collision, kind: "king" };
    }
  }
  return best;
}

function strike(match: Match, creep: CreepState, target: TargetRef): void {
  const { state } = match;
  if (target.kind === "king") {
    const kingStats = match.rules.king.stats;
    const damage = shotDamage(creep.attackType, creep.damage, kingStats.armor, kingStats.armorType);
    const player = state.players[creep.lane];
    player.kingHp = Math.max(0, player.kingHp - damage);
    syncPrimary(state);
  } else {
    const tower = state.towers.find((item) => item.id === target.id);
    const definition = tower ? towerDefinition(match, tower) : undefined;
    if (tower && definition) {
      const damage = shotDamage(
        creep.attackType,
        creep.damage,
        definition.stats.armor,
        definition.stats.armorType,
      );
      tower.hp -= damage;
      if (tower.hp <= 0) {
        tower.hp = 0;
        tower.fighting = false;
        tower.order = "dead";
        tower.targetId = null;
        state.events.push({
          kind: "death",
          unit: "fighter",
          id: tower.id,
          x: tower.x,
          y: tower.y,
        });
      }
    }
  }
  noteShot(match, creep.id);
  state.events.push({
    kind: "shot",
    source: "creep",
    fromX: creep.x,
    fromY: creep.y,
    toX: target.x,
    toY: target.y,
    attackType: creep.attackType,
  });
  creep.cooldownMs += creep.attackMs;
}

function updateKing(match: Match): void {
  const { state, rules } = match;
  const stats = rules.king.stats;
  const point = rules.field.king;
  for (const player of state.players) {
    player.kingCooldownMs = Math.max(0, player.kingCooldownMs - TICK_MS);
    let best: CreepState | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const creep of state.creeps) {
      if (creep.hp <= 0 || creep.arena !== "king" || creep.lane !== player.id) continue;
      if (!canHit(point.x, point.y, stats.acquire, creep.x, creep.y, creep.collision)) continue;
      const dx = point.x - creep.x;
      const dy = point.y - creep.y;
      const distance = dx * dx + dy * dy;
      if (
        best === undefined ||
        distance < bestDistance ||
        (distance === bestDistance && creep.id < best.id)
      ) {
        best = creep;
        bestDistance = distance;
      }
    }
    player.kingTargetId = best?.id ?? null;
    if (!best) continue;
    if (!canHit(point.x, point.y, stats.range, best.x, best.y, best.collision)) continue;
    if (player.kingCooldownMs > 0) continue;
    best.hp -= shotDamage(
      stats.attackType,
      averageDamage(stats.damageMin, stats.damageMax),
      best.armor,
      best.armorType,
    );
    player.kingCooldownMs += Math.round(stats.cooldown * 1000);
    noteShot(match, KING_ID);
    state.events.push({
      kind: "shot",
      source: "king",
      fromX: point.x,
      fromY: point.y,
      toX: best.x,
      toY: best.y,
      attackType: stats.attackType,
    });
  }
  syncPrimary(state);
}

/**
 * Moves a unit towards a point, sliding along walls. When the straight line is
 * closed the flow field of the current order supplies the direction. Fighters
 * ignore tower cells: they start on their own building and must be able to leave.
 */
function moveUnit(
  grid: Grid,
  unit: { x: number; y: number; collision: number },
  targetX: number,
  targetY: number,
  speed: number,
  useBlocked: boolean,
  flow: FlowField | null,
): void {
  const dx = targetX - unit.x;
  const dy = targetY - unit.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 2 || speed <= 0) return;
  const radius = unit.collision * 0.6;
  let dirX = dx / distance;
  let dirY = dy / distance;
  if (flow && !lineOpen(grid, unit.x, unit.y, targetX, targetY, radius, useBlocked)) {
    const step = flowAt(grid, flow, unit.x, unit.y);
    if (step) {
      // Aim at the middle of the next cell, not along the bare direction: a unit
      // that rides the edge of a row would otherwise press into a wall corner.
      const here = worldToCell(grid, unit.x, unit.y);
      const aim = cellCenter(grid, here.col + step.x, here.row + step.y);
      const length = Math.hypot(aim.x - unit.x, aim.y - unit.y) || 1;
      dirX = (aim.x - unit.x) / length;
      dirY = (aim.y - unit.y) / length;
    }
  }
  const step = Math.min(speed * (TICK_MS / 1000), distance);
  const startClosed = !circleOpen(grid, unit.x, unit.y, radius, useBlocked);
  const tries: readonly (readonly [number, number])[] = [
    [step * dirX, step * dirY],
    [step * dirX, 0],
    [0, step * dirY],
  ];
  for (const [moveX, moveY] of tries) {
    if (moveX === 0 && moveY === 0) continue;
    const nextX = unit.x + moveX;
    const nextY = unit.y + moveY;
    if (startClosed || circleOpen(grid, nextX, nextY, radius, useBlocked)) {
      unit.x = nextX;
      unit.y = nextY;
      return;
    }
  }
}

interface Body {
  id: number;
  x: number;
  y: number;
  collision: number;
  arena: ArenaId;
  tower?: TowerState;
  creep?: CreepState;
}

function separateUnits(match: Match): void {
  const bodies: Body[] = [];
  for (const tower of match.state.towers) {
    if (!tower.fighting || tower.hp <= 0) continue;
    const definition = towerDefinition(match, tower);
    if (!definition) continue;
    bodies.push({
      id: tower.id,
      x: tower.x,
      y: tower.y,
      collision: definition.collision,
      arena: tower.arena,
      tower,
    });
  }
  for (const creep of match.state.creeps) {
    if (creep.hp <= 0) continue;
    bodies.push({
      id: creep.id,
      x: creep.x,
      y: creep.y,
      collision: creep.collision,
      arena: creep.arena,
      creep,
    });
  }
  bodies.sort((a, b) => a.id - b.id);

  for (let left = 0; left < bodies.length; left += 1) {
    for (let right = left + 1; right < bodies.length; right += 1) {
      const a = bodies[left];
      const b = bodies[right];
      if (a.arena !== b.arena || bodySeat(a) !== bodySeat(b)) continue;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let distance = Math.hypot(dx, dy);
      const need = a.collision + b.collision;
      if (distance >= need) continue;
      if (distance === 0) {
        dx = 1;
        dy = 0;
        distance = 1;
      }
      const push = (need - distance) / 2;
      const nx = dx / distance;
      const ny = dy / distance;
      a.x -= nx * push;
      a.y -= ny * push;
      b.x += nx * push;
      b.y += ny * push;
    }
  }

  for (const body of bodies) {
    const grid = body.arena === "king" ? match.rules.kingGrid : match.rules.yards[bodySeat(body)];
    const radius = body.collision * 0.6;
    const useBlocked = true;
    if (!circleOpen(grid, body.x, body.y, radius, useBlocked)) {
      const previous = body.tower ?? body.creep;
      if (previous) {
        body.x = previous.x;
        body.y = previous.y;
      }
    }
    if (body.tower) {
      body.tower.x = body.x;
      body.tower.y = body.y;
    } else if (body.creep) {
      body.creep.x = body.x;
      body.creep.y = body.y;
    }
  }
}

function bodySeat(body: Body): PlayerId {
  if (body.tower) return body.tower.owner;
  return body.creep?.lane ?? 0;
}

function removeDeadCreeps(match: Match): void {
  const { state } = match;
  const living: CreepState[] = [];
  for (const creep of state.creeps) {
    if (creep.hp > 0) {
      living.push(creep);
      continue;
    }
    state.events.push({ kind: "death", unit: "creep", id: creep.id, x: creep.x, y: creep.y });
    if (!creep.leaked) state.players[creep.lane].gold += creep.bounty;
  }
  state.creeps = living;
  syncPrimary(state);
}

function warpCreep(match: Match, creep: CreepState): void {
  const { state, rules } = match;
  const offset = ringOffset(creep.id, 16);
  const fromX = creep.x;
  const fromY = creep.y;
  creep.x = rules.field.kingWarp.x + offset.x;
  creep.y = rules.field.kingWarp.y + offset.y;
  creep.arena = "king";
  creep.waypoint = 0;
  creep.targetId = null;
  creep.order = "king";
  creep.warped = true;
  const wave = rules.waves[state.waveIndex];
  if (wave.count !== 1) creep.leaked = true;
  state.events.push({
    kind: "warp",
    unit: "creep",
    id: creep.id,
    fromX,
    fromY,
    toX: creep.x,
    toY: creep.y,
  });
}

function maybeWarpFighters(match: Match): void {
  const { state, rules } = match;
  if (state.tick % 6 !== 0) return;
  // Hold the field while any living creep of this seat is still in the yard
  // warp zone. Once that lane is down the corridor or on the king, go defend.
  let index = 0;
  for (const tower of state.towers) {
    if (!tower.fighting || tower.hp <= 0 || tower.arena !== "yard") continue;
    const lane = tower.owner;
    const livingLane = state.creeps.filter(
      (creep) => creep.hp > 0 && creep.lane === lane,
    );
    if (livingLane.length === 0) continue;
    if (livingLane.some((creep) => insideRect(creep, rules.field.warpZone))) continue;
    const offset = ringOffset(index + 1, 22);
    index += 1;
    const fromX = tower.x;
    const fromY = tower.y;
    tower.x = rules.field.kingDefend.x + offset.x;
    tower.y = rules.field.kingDefend.y + offset.y;
    tower.arena = "king";
    tower.order = "defend";
    tower.targetId = null;
    state.events.push({
      kind: "warp",
      unit: "fighter",
      id: tower.id,
      fromX,
      fromY,
      toX: tower.x,
      toY: tower.y,
    });
  }
}

function endRound(match: Match): void {
  const { state, rules } = match;
  let reported = 0;
  for (const player of state.players) {
    const gained = player.roundGold + player.income;
    player.gold += gained;
    if (player.id === 0) reported = gained;
  }
  syncPrimary(state);
  state.events.push({ kind: "round", level: state.waveLevel, gold: reported });
  for (const tower of state.towers) {
    tower.fresh = false;
    resetTower(match, tower);
  }
  const next = state.waveIndex + 1;
  if (next >= rules.waves.length) {
    state.outcome = "cleared";
    state.phase = "prepare";
    state.events.push({ kind: "clear" });
    return;
  }
  state.waveIndex = next;
  beginPrepare(match);
}

function applyCommand(match: Match, command: Command): CommandReport {
  const seat = command.player ?? 0;
  if (seat >= match.state.players.length) return { ok: false, reason: "seat" };
  switch (command.type) {
    case "build":
      return buildTower(match, seat, command.fighterId, command.col, command.row);
    case "upgrade":
      return upgradeTower(match, seat, command.id, command.fighterId);
    case "sell":
      return sellTower(match, seat, command.id);
    case "start":
      return startWave(match);
    case "send":
      return sendCreep(match, seat, command.summonId);
    case "kingUpgrade":
      return buyKingUpgrade(match, seat, command.upgradeId);
  }
}

function startWave(match: Match): CommandReport {
  if (match.state.phase !== "prepare") return { ok: false, reason: "round" };
  match.state.prepareMs = 0;
  return { ok: true };
}

function buildTower(
  match: Match,
  seat: PlayerId,
  fighterId: string,
  col: number,
  row: number,
): CommandReport {
  const { rules, state } = match;
  const definition = rules.towerById.get(fighterId);
  if (!definition) return { ok: false, reason: "unknown" };
  if (!rules.roots.has(fighterId)) return { ok: false, reason: "root" };
  if (!Number.isInteger(col) || !Number.isInteger(row)) return { ok: false, reason: "cell" };
  const yard = rules.yards[seat];
  for (let dy = 0; dy < rules.footprint; dy += 1) {
    for (let dx = 0; dx < rules.footprint; dx += 1) {
      if (!isBuildable(yard, col + dx, row + dy)) return { ok: false, reason: "cell" };
      if (isBlocked(yard, col + dx, row + dy)) {
        return { ok: false, reason: "occupied" };
      }
    }
  }
  if (footprintOverlapsGate(match, yard, col, row)) return { ok: false, reason: "cell" };
  const player = state.players[seat];
  if (player.gold < definition.goldCost) return { ok: false, reason: "gold" };

  player.gold -= definition.goldCost;
  syncPrimary(state);
  const id = state.nextId;
  state.nextId += 1;
  const home = footprintCenter(yard, col, row, rules.footprint);
  state.towers.push({
    id,
    owner: seat,
    fighterId,
    col,
    row,
    homeX: home.x,
    homeY: home.y,
    x: home.x,
    y: home.y,
    collision: definition.collision,
    arena: "yard",
    cooldownMs: 0,
    hp: definition.stats.hp,
    maxHp: definition.stats.hp,
    fresh: true,
    fighting: false,
    active: false,
    targetId: null,
    order: "held",
  });
  refreshFlows(match);
  state.events.push({ kind: "build", id, col, row });
  return { ok: true, id };
}

function upgradeTower(match: Match, seat: PlayerId, id: number, fighterId: string): CommandReport {
  const { rules, state } = match;
  const tower = state.towers.find((item) => item.id === id && item.owner === seat);
  if (!tower) return { ok: false, reason: "missing" };
  const next = rules.towerById.get(fighterId);
  const current = rules.towerById.get(tower.fighterId);
  if (!next || !current) return { ok: false, reason: "unknown" };
  if (!current.upgradesTo.includes(fighterId)) return { ok: false, reason: "path" };
  const player = state.players[seat];
  if (player.gold < next.goldCost) return { ok: false, reason: "gold" };

  player.gold -= next.goldCost;
  syncPrimary(state);
  tower.fighterId = fighterId;
  tower.hp = next.stats.hp;
  tower.maxHp = next.stats.hp;
  tower.collision = next.collision;
  tower.cooldownMs = 0;
  state.events.push({ kind: "upgrade", id, fighterId, x: tower.x, y: tower.y });
  return { ok: true, id };
}

/** Keeps the gate cell free so the wave can always leave the yard. */
function footprintOverlapsGate(match: Match, grid: Grid, col: number, row: number): boolean {
  const gate = match.rules.field.gate;
  const x0 = grid.originX + col * grid.cell;
  const y0 = grid.originY + row * grid.cell;
  const x1 = x0 + match.rules.footprint * grid.cell;
  const y1 = y0 + match.rules.footprint * grid.cell;
  return x1 > gate.minX && x0 < gate.maxX && y1 > gate.minY && y0 < gate.maxY;
}

function sellTower(match: Match, seat: PlayerId, id: number): CommandReport {
  const { rules, state } = match;
  if (state.phase === "combat") return { ok: false, reason: "round" };
  const index = state.towers.findIndex((item) => item.id === id && item.owner === seat);
  if (index < 0) return { ok: false, reason: "missing" };
  const tower = state.towers[index];
  const definition = rules.towerById.get(tower.fighterId);
  if (!definition) return { ok: false, reason: "unknown" };
  state.players[seat].gold += tower.fresh ? definition.value : definition.sellGold;
  syncPrimary(state);
  state.towers.splice(index, 1);
  refreshFlows(match);
  state.events.push({ kind: "sell", id, col: tower.col, row: tower.row });
  return { ok: true, id };
}

function sendCreep(match: Match, seat: PlayerId, summonId: string): CommandReport {
  const send = sendById[summonId];
  if (!send) return { ok: false, reason: "unknown" };
  const opponent = opponentOf(match, seat);
  if (!opponent) return { ok: false, reason: "opponent" };
  const player = match.state.players[seat];
  if (player.lumber < send.lumberCost) return { ok: false, reason: "lumber" };
  player.lumber -= send.lumberCost;
  player.income += send.income;
  opponent.pendingSends.push(summonId);
  syncPrimary(match.state);
  return { ok: true };
}

function opponentOf(match: Match, seat: PlayerId): PlayerState | undefined {
  if (match.state.players.length < 2) return undefined;
  return match.state.players[seat === 0 ? 1 : 0];
}

function buyKingUpgrade(match: Match, seat: PlayerId, upgradeId: string): CommandReport {
  const upgrade = kingUpgradeById[upgradeId];
  if (!upgrade) return { ok: false, reason: "unknown" };
  const player = match.state.players[seat];
  if (player.lumber < upgrade.lumberCost) return { ok: false, reason: "lumber" };
  player.lumber -= upgrade.lumberCost;
  const level = kingLevel(player, upgrade.kind);
  if (level >= upgrade.maxLevel) {
    player.lumber += upgrade.lumberCost;
    syncPrimary(match.state);
    return { ok: false, reason: "max" };
  }
  setKingLevel(player, upgrade.kind, level + 1);
  player.income += upgrade.income;
  syncPrimary(match.state);
  return { ok: true };
}

function kingLevel(player: PlayerState, kind: KingUpgradeKind): number {
  switch (kind) {
    case "hp":
      return player.kingHpLevel;
    case "attack":
      return player.kingAttackLevel;
    case "regen":
      return player.kingRegenLevel;
  }
}

function setKingLevel(player: PlayerState, kind: KingUpgradeKind, level: number): void {
  switch (kind) {
    case "hp":
      player.kingHpLevel = level;
      break;
    case "attack":
      player.kingAttackLevel = level;
      break;
    case "regen":
      player.kingRegenLevel = level;
      break;
  }
}

/** Build cell helper for the client: the top-left corner of a footprint. */
export function canBuildAt(match: Match, col: number, row: number): boolean {
  return canPlace(match.rules.yard, col, row, match.rules.footprint);
}

/** Whether a world point is open ground inside the yard. */
export function isYardOpen(match: Match, x: number, y: number): boolean {
  const { col, row } = worldToCell(match.rules.yard, x, y);
  return isOpen(match.rules.yard, col, row);
}

function noteCreepPathGoal(match: Match, creep: CreepState): void {
  if (creep.arena === "king") {
    notePath(match, creep.id, creep.waypoint, match.rules.field.king.x, match.rules.field.king.y);
    return;
  }
  const path = match.rules.field.yardPath;
  const goal = path[Math.min(creep.waypoint, path.length - 1)];
  if (goal) notePath(match, creep.id, creep.waypoint, goal.x, goal.y);
}

/** Left-road center from `field.spawn.x` / `yardPath[0].x` on this map. */
const ROAD_CENTER_X = -5696;
/** Right edge of the left-road walkable strip: originX -6464 + 21*64. */
const LEFT_ROAD_RIGHT_X = -5120;

function finiteNumbers(...values: number[]): boolean {
  return values.every((value) => Number.isFinite(value));
}

function blankPathNotes(): Pick<
  UnitTickDebug,
  | "waypoint"
  | "pathGoalX"
  | "pathGoalY"
  | "distToGoal"
  | "nearGoal"
  | "lineOpen"
  | "flowX"
  | "flowY"
  | "inGate"
  | "dxRoadCenter"
  | "dxRoadEdge"
> {
  return {
    waypoint: null,
    pathGoalX: null,
    pathGoalY: null,
    distToGoal: null,
    nearGoal: null,
    lineOpen: null,
    flowX: null,
    flowY: null,
    inGate: null,
    dxRoadCenter: null,
    dxRoadEdge: null,
  };
}

function finishTickDebug(match: Match): void {
  const bag = takeTickBag(match);
  const units: UnitTickDebug[] = [];
  const nonFinite: string[] = [];
  const towerCells = match.state.towers.map((tower) => ({
    id: tower.id,
    owner: tower.owner,
    col: tower.col,
    row: tower.row,
  }));

  for (const tower of match.state.towers) {
    if (!finiteNumbers(tower.x, tower.y, tower.hp)) nonFinite.push(`fighter:${tower.id}`);
    if (!tower.fighting || tower.hp <= 0) continue;
    const definition = towerDefinition(match, tower);
    const aggressors = match.state.creeps
      .filter((creep) => creep.hp > 0 && creep.arena === tower.arena && creep.targetId === tower.id)
      .map((creep) => ({ id: creep.id, dist: Math.hypot(tower.x - creep.x, tower.y - creep.y) }));
    const target = tower.targetId === null ? undefined : match.state.creeps.find((creep) => creep.id === tower.targetId);
    units.push({
      id: tower.id,
      kind: "fighter",
      strategy: bag.strategies.get(tower.id) ?? "none",
      targetId: tower.targetId,
      targetBefore: bag.targetsBefore.get(tower.id) ?? null,
      shot: bag.shots.has(tower.id),
      inAggro: aggressors.length > 0,
      aggressorIds: aggressors.map((item) => item.id),
      aggressors,
      acquire: definition?.stats.acquire ?? null,
      nearestTowerId: null,
      nearestTowerDist: null,
      canHitNearest: null,
      canHitTarget:
        target && definition
          ? canHit(tower.x, tower.y, definition.stats.range, target.x, target.y, target.collision)
          : null,
      finite: finiteNumbers(tower.x, tower.y, tower.hp),
      ...blankPathNotes(),
    });
  }

  for (const creep of match.state.creeps) {
    if (!finiteNumbers(creep.x, creep.y, creep.hp)) nonFinite.push(`creep:${creep.id}`);
    if (creep.hp <= 0) continue;
    const aggressors: { id: number; dist: number }[] = [];
    for (const tower of match.state.towers) {
      if (tower.fighting && tower.hp > 0 && tower.arena === creep.arena && tower.targetId === creep.id) {
        aggressors.push({ id: tower.id, dist: Math.hypot(creep.x - tower.x, creep.y - tower.y) });
      }
    }
    if (creep.arena === "king") {
      for (const player of match.state.players) {
        if (player.kingTargetId === creep.id) {
          aggressors.push({
            id: KING_ID,
            dist: Math.hypot(creep.x - match.rules.field.king.x, creep.y - match.rules.field.king.y),
          });
        }
      }
    }

    let nearestTowerId: number | null = null;
    let nearestTowerDist: number | null = null;
    let nearestTower: TowerState | undefined;
    for (const tower of match.state.towers) {
      if (!tower.fighting || tower.hp <= 0 || tower.arena !== creep.arena || tower.owner !== creep.lane) continue;
      const dist = Math.hypot(creep.x - tower.x, creep.y - tower.y);
      if (nearestTowerDist === null || dist < nearestTowerDist || (dist === nearestTowerDist && tower.id < (nearestTowerId ?? tower.id))) {
        nearestTower = tower;
        nearestTowerId = tower.id;
        nearestTowerDist = dist;
      }
    }
    const nearestDef = nearestTower ? towerDefinition(match, nearestTower) : undefined;
    const targetTower =
      creep.targetId === null || creep.targetId === KING_ID
        ? undefined
        : match.state.towers.find((tower) => tower.id === creep.targetId);
    const targetDef = targetTower ? towerDefinition(match, targetTower) : undefined;

    const path = bag.paths.get(creep.id);
    const goalX = path?.x ?? null;
    const goalY = path?.y ?? null;
    const distToGoal = goalX === null || goalY === null ? null : Math.hypot(goalX - creep.x, goalY - creep.y);
    const grid = creep.arena === "king" ? match.rules.kingGrid : match.rules.yards[creep.lane];
    const radius = creep.collision * 0.6;
    const open =
      goalX === null || goalY === null ? null : lineOpen(grid, creep.x, creep.y, goalX, goalY, radius, true);
    const flow = flowAt(grid, creepFlow(match, creep), creep.x, creep.y);

    units.push({
      id: creep.id,
      kind: "creep",
      strategy: bag.strategies.get(creep.id) ?? "none",
      targetId: creep.targetId,
      targetBefore: bag.targetsBefore.get(creep.id) ?? null,
      shot: bag.shots.has(creep.id),
      inAggro: aggressors.length > 0,
      aggressorIds: aggressors.map((item) => item.id),
      aggressors,
      acquire: creep.acquire,
      nearestTowerId,
      nearestTowerDist,
      canHitNearest:
        nearestTower && nearestDef
          ? canHit(creep.x, creep.y, creep.acquire, nearestTower.x, nearestTower.y, nearestDef.collision)
          : null,
      canHitTarget: targetTower && targetDef
        ? canHit(creep.x, creep.y, creep.range, targetTower.x, targetTower.y, targetDef.collision)
        : creep.targetId === KING_ID
          ? canHit(
              creep.x,
              creep.y,
              creep.range,
              match.rules.field.king.x,
              match.rules.field.king.y,
              match.rules.king.stats.collision,
            )
          : null,
      waypoint: path?.waypoint ?? creep.waypoint,
      pathGoalX: goalX,
      pathGoalY: goalY,
      distToGoal,
      nearGoal: distToGoal === null ? null : distToGoal < 96,
      lineOpen: open,
      flowX: flow?.x ?? null,
      flowY: flow?.y ?? null,
      inGate: insideRect(creep, match.rules.field.gate),
      dxRoadCenter: creep.x - ROAD_CENTER_X,
      dxRoadEdge: creep.x - LEFT_ROAD_RIGHT_X,
      finite: finiteNumbers(creep.x, creep.y, creep.hp),
    });
  }

  for (const player of match.state.players) {
    if (!finiteNumbers(player.kingHp)) nonFinite.push(`king:${player.id}`);
    units.push({
      id: KING_ID,
      kind: "king",
      strategy: player.kingTargetId === null ? "none" : "acquire",
      targetId: player.kingTargetId,
      targetBefore: null,
      shot: bag.shots.has(KING_ID),
      inAggro: false,
      aggressorIds: [],
      aggressors: [],
      acquire: match.rules.king.stats.acquire,
      nearestTowerId: null,
      nearestTowerDist: null,
      canHitNearest: null,
      canHitTarget: null,
      finite: finiteNumbers(player.kingHp, match.rules.field.king.x, match.rules.field.king.y),
      ...blankPathNotes(),
      pathGoalX: match.rules.field.king.x,
      pathGoalY: match.rules.field.king.y,
    });
  }

  match.debug = { tick: match.state.tick, units, towerCells, nonFinite };
}
