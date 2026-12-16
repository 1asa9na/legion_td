import { Application, Container, Graphics } from "pixi.js";
import {
  creeps as catalogCreeps,
  field,
  kingUpgrades,
  mech,
  sends,
  waves as catalogWaves,
  type AttackType,
  type Tower,
} from "@legion/content";

import {
  TICK_MS,
  canBuildAt,
  createMatch,
  step,
  worldToCell,
  type ArenaId,
  type Command,
  type Match,
  type MatchEvent,
  type MatchState,
  type TowerState,
} from "@legion/sim";

const TOWER_TINTS: Record<string, number> = Object.fromEntries(
  mech.towers.map((tower, index) => [
    tower.fighterId,
    [0x4f9f73, 0xd1a34c, 0x5a8fd1, 0x9a7ad1, 0xd17a5a, 0x5ad1c3][index % 6],
  ]),
);

const TOP_INSET = 100;
const BOTTOM_INSET = 210;
const SIDE_INSET = 8;

const FAILURE_TEXT: Record<string, string> = {
  ended: "Матч уже окончен",
  gold: "Не хватает золота",
  lumber: "Не хватает дерева",
  opponent: "Нужен соперник",
  max: "Улучшение на максимуме",
  seat: "Нет места",
  occupied: "Клетка занята",
  unknown: "Неизвестная башня",
  root: "Сначала нужна базовая башня",
  path: "Такого улучшения нет",
  missing: "Башня не найдена",
  cell: "Здесь строить нельзя",
  round: "Только между волнами",
};

const ATTACK_COLORS: Record<AttackType, number> = {
  pierce: 0xd7e26f,
  normal: 0xe6e6e6,
  magic: 0x82b5ff,
  siege: 0xffa54f,
  chaos: 0xd27bff,
  hero: 0xffd166,
  spells: 0x66e0ff,
};

const ORDER_COLORS: Record<string, number> = {
  held: 0x8a9a80,
  advance: 0x66e3a0,
  chase: 0xffd166,
  attack: 0xff8a5c,
  defend: 0x6fb7ff,
  king: 0xb06ad9,
  dead: 0x555555,
};

interface SnapshotTower {
  id: number;
  fighterId: string;
  name: string;
  hp: number;
  maxHp: number;
  col: number;
  row: number;
  fighting: boolean;
  sellPrice: number;
  range: number;
  damage: string;
  attackType: AttackType;
  upgrades: { fighterId: string; name: string; cost: number }[];
}

export interface Snapshot {
  gold: number;
  lumber: number;
  income: number;
  seat: number;
  seats: number;
  pendingIncoming: number;
  kingHpLevel: number;
  kingAttackLevel: number;
  kingRegenLevel: number;
  waveLevel: number;
  waveIndex: number;
  totalWaves: number;
  prepareMs: number;
  phase: MatchState["phase"];
  outcome: MatchState["outcome"];
  kingHp: number;
  kingMaxHp: number;
  towerCount: number;
  creepCount: number;
  focus: ArenaId;
  paused: boolean;
  speed: number;
  placing: string | null;
  selected: SnapshotTower | null;
  wave: {
    count: number;
    name: string;
    attackType: AttackType;
    armorType: string;
    boss: boolean;
  };
  message: { text: string; tone: "info" | "error"; at: number } | null;
  spawn: { x: number; y: number };
  gate: { x: number; y: number };
}

export const SEND_LIST = sends;
export const KING_UPGRADE_LIST = kingUpgrades;

export interface GameHandle {
  selectTower(fighterId: string | null): void;
  command(command: Command): void;
  setState(state: MatchState): void;
  setSeat(seat: number): void;
  setFocus(arena: ArenaId): void;
  setPaused(paused: boolean): void;
  setSpeed(speed: number): void;
  restart(): void;
  dispose(): void;
}

export interface MountOptions {
  onSnapshot(snapshot: Snapshot): void;
  onCommand?(command: Command): void;
  remote?: boolean;
}

interface Camera {
  scale: number;
  x: number;
  y: number;
}

interface UnitPosition {
  x: number;
  y: number;
  arena: ArenaId;
}

interface Effect {
  kind: "shot" | "death" | "warp" | "build";
  born: number;
  life: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  color: number;
}

const ROOT_TOWERS: Tower[] = mech.towers.filter(
  (tower) => !mech.towers.some((other) => other.upgradesTo.includes(tower.fighterId)),
);

export async function mountGame(host: HTMLElement, options: MountOptions): Promise<GameHandle> {
  const app = new Application();
  await app.init({
    background: 0x0b0e08,
    width: Math.max(1, host.clientWidth),
    height: Math.max(1, host.clientHeight),
    antialias: true,
    autoDensity: true,
    resolution: Math.min(2.5, window.devicePixelRatio || 1),
  });
  host.replaceChildren(app.canvas);
  app.canvas.style.width = "100%";
  app.canvas.style.height = "100%";
  app.canvas.style.display = "block";

  const world = new Container();
  const floor = new Graphics();
  const units = new Graphics();
  world.addChild(floor, units);
  app.stage.addChild(world);

  let match = createMatch();
  let cam: Camera = { scale: 1, x: 0, y: 0 };
  let focus: ArenaId = "yard";
  let focusLocked = false;
  let paused = false;
  let speed = 1;
  let mySeat = 0;
  let placing: string | null = null;
  let selectedTowerId: number | null = null;
  let previous = new Map<number, UnitPosition>();
  let current = new Map<number, UnitPosition>();
  let tickAt = performance.now();
  let effects: Effect[] = [];
  let message: { text: string; tone: "info" | "error"; at: number } | null = null;
  let accumulator = 0;
  let lastFrame = performance.now();
  let raf = 0;
  let disposed = false;
  let lastPhase = match.state.phase;
  const pending: Command[] = [];

  function setMessage(text: string, tone: "info" | "error"): void {
    message = { text, tone, at: performance.now() };
  }

  function fitCamera(): void {
    const arena = field.arenas[focus];
    const width = arena.cols * field.cell;
    const height = arena.rows * field.cell;
    const availableWidth = Math.max(40, app.screen.width - SIDE_INSET * 2);
    const availableHeight = Math.max(40, app.screen.height - TOP_INSET - BOTTOM_INSET);
    const scale = Math.min(availableWidth / (width + 96), availableHeight / (height + 96));
    const centerX = arena.originX + width / 2;
    const centerY = arena.originY + height / 2;
    cam = {
      scale,
      x: SIDE_INSET + availableWidth / 2 - centerX * scale,
      y: TOP_INSET + availableHeight / 2 + centerY * scale,
    };
    world.scale.set(scale, -scale);
    world.position.set(cam.x, cam.y);
  }

  function drawFloor(): void {
    const arena = field.arenas[focus];
    const cell = field.cell;
    const lineWidth = 0.8 / cam.scale;
    const buildableAt = (col: number, row: number): boolean =>
      arena.buildable[row]?.[col] === "1";
    floor.clear();

    for (let row = 0; row < arena.rows; row += 1) {
      for (let col = 0; col < arena.cols; col += 1) {
        const x = arena.originX + col * cell;
        const y = arena.originY + row * cell;
        const walkable = arena.walkable[row]?.[col] === "1";
        const buildable = buildableAt(col, row);
        const centerX = x + cell / 2;
        const centerY = y + cell / 2;
        // The base behind the wall is walkable on the pathing map but no wave
        // ever uses it. Draw it as void so the build strip reads as the board.
        const unusedBase =
          focus === "yard" && centerX > -4992 && centerY > 3424 && !buildable;
        if (!walkable || unusedBase) {
          floor.rect(x, y, cell, cell).fill({ color: 0x070905 });
        } else if (focus === "king") {
          const checker = (col + row) % 2 === 0 ? 0x1f2818 : 0x222c1a;
          floor.rect(x, y, cell, cell).fill({ color: checker });
        } else if (buildable) {
          const checker = (col + row) % 2 === 0 ? 0x2c4020 : 0x31471f;
          floor.rect(x, y, cell, cell).fill({ color: checker });
        } else if (centerY > 5088 && centerX < -5120) {
          floor.rect(x, y, cell, cell).fill({ color: 0x1d2915 });
        } else {
          floor.rect(x, y, cell, cell).fill({ color: 0x151a10 });
        }
      }
    }

    for (let col = 0; col <= arena.cols; col += 1) {
      const x = arena.originX + col * cell;
      floor
        .moveTo(x, arena.originY)
        .lineTo(x, arena.originY + arena.rows * cell)
        .stroke({ width: lineWidth, color: 0x33472a, alpha: 0.4 });
    }
    for (let row = 0; row <= arena.rows; row += 1) {
      const y = arena.originY + row * cell;
      floor
        .moveTo(arena.originX, y)
        .lineTo(arena.originX + arena.cols * cell, y)
        .stroke({ width: lineWidth, color: 0x33472a, alpha: 0.4 });
    }

    if (focus === "yard") {
      // Trace only the outside of the buildable L, not the rectangular region.
      for (let row = 0; row < arena.rows; row += 1) {
        for (let col = 0; col < arena.cols; col += 1) {
          if (!buildableAt(col, row)) continue;
          const x = arena.originX + col * cell;
          const y = arena.originY + row * cell;
          if (!buildableAt(col - 1, row)) floor.moveTo(x, y).lineTo(x, y + cell);
          if (!buildableAt(col + 1, row)) floor.moveTo(x + cell, y).lineTo(x + cell, y + cell);
          if (!buildableAt(col, row - 1)) floor.moveTo(x, y).lineTo(x + cell, y);
          if (!buildableAt(col, row + 1)) floor.moveTo(x, y + cell).lineTo(x + cell, y + cell);
        }
      }
      floor.stroke({ width: 2.2 / cam.scale, color: 0x8ed278, alpha: 0.8 });

      const spawn = field.spawnRect;
      floor
        .rect(spawn.minX, spawn.minY, spawn.maxX - spawn.minX, spawn.maxY - spawn.minY)
        .fill({ color: 0x5ec8ff, alpha: 0.06 })
        .stroke({ width: 2 / cam.scale, color: 0x5ec8ff, alpha: 0.6 });
      floor
        .circle(field.spawn.x, field.spawn.y, 46)
        .fill({ color: 0x5ec8ff, alpha: 0.18 })
        .stroke({ width: 2 / cam.scale, color: 0x5ec8ff, alpha: 0.8 });

      // A faint dotted line from the spawn, through the mid point, to the gate.
      const points = [field.spawn, ...field.yardPath];
      for (let index = 1; index < points.length; index += 1) {
        const from = points[index - 1];
        const to = points[index];
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        const steps = Math.max(1, Math.floor(length / 110));
        for (let step = 0; step <= steps; step += 1) {
          const t = step / steps;
          floor
            .circle(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, 8)
            .fill({ color: 0x5ec8ff, alpha: 0.28 });
        }
      }
      const gate = field.gate;
      floor
        .rect(gate.minX, gate.minY, gate.maxX - gate.minX, gate.maxY - gate.minY)
        .fill({ color: 0xffb347, alpha: 0.12 })
        .stroke({ width: 2 / cam.scale, color: 0xffb347, alpha: 0.7 });
    } else {
      const king = field.king;
      floor
        .circle(king.x, king.y, 150)
        .fill({ color: 0xe5b84b, alpha: 0.06 })
        .stroke({ width: 2 / cam.scale, color: 0xe5b84b, alpha: 0.3 });
      const defend = field.kingDefend;
      floor
        .circle(defend.x, defend.y, 90)
        .fill({ color: 0x66e3a0, alpha: 0.05 })
        .stroke({ width: 2 / cam.scale, color: 0x66e3a0, alpha: 0.35 });
      const spawn = field.kingWarp;
      floor
        .circle(spawn.x, spawn.y, 50)
        .fill({ color: 0xb06ad9, alpha: 0.16 })
        .stroke({ width: 2 / cam.scale, color: 0xb06ad9, alpha: 0.55 });
    }
  }

  function applyCamera(): void {
    world.scale.set(cam.scale, -cam.scale);
    world.position.set(cam.x, cam.y);
  }

  function setFocus(arena: ArenaId, lock = true): void {
    if (arena === focus) {
      if (lock) focusLocked = true;
      return;
    }
    focus = arena;
    if (lock) focusLocked = true;
    fitCamera();
    drawFloor();
    applyCamera();
    snapshot();
  }

  function capture(): Map<number, UnitPosition> {
    const positions = new Map<number, UnitPosition>();
    for (const tower of match.state.towers) {
      if (!tower.fighting || tower.hp <= 0) continue;
      positions.set(tower.id, { x: tower.x, y: tower.y, arena: tower.arena });
    }
    for (const creep of match.state.creeps) {
      positions.set(creep.id, { x: creep.x, y: creep.y, arena: creep.arena });
    }
    return positions;
  }

  function handleEvents(events: readonly MatchEvent[], now: number): void {
    for (const event of events) {
      switch (event.kind) {
        case "shot":
          effects.push({
            kind: "shot",
            born: now,
            life: 190,
            fromX: event.fromX,
            fromY: event.fromY,
            toX: event.toX,
            toY: event.toY,
            color: ATTACK_COLORS[event.attackType] ?? 0xffffff,
          });
          break;
        case "death":
          effects.push({
            kind: "death",
            born: now,
            life: 420,
            fromX: event.x,
            fromY: event.y,
            toX: event.x,
            toY: event.y,
            color: event.unit === "creep" ? 0xd95d4f : 0x66e3a0,
          });
          break;
        case "warp":
          effects.push({
            kind: "warp",
            born: now,
            life: 460,
            fromX: event.fromX,
            fromY: event.fromY,
            toX: event.toX,
            toY: event.toY,
            color: 0xb06ad9,
          });
          break;
        case "build": {
          const cell = match.rules.yard.cell;
          const half = match.rules.footprint / 2;
          const x = field.arenas.yard.originX + (event.col + half) * cell;
          const y = field.arenas.yard.originY + (event.row + half) * cell;
          effects.push({
            kind: "build",
            born: now,
            life: 420,
            fromX: x,
            fromY: y,
            toX: x,
            toY: y,
            color: 0x69b45a,
          });
          break;
        }
        default:
          break;
      }
    }
    effects = effects.filter((effect) => now - effect.born < effect.life);
  }

  function applyState(now: number): void {
    current = capture();
    tickAt = now;
    handleEvents(match.state.events, now);

    if (match.state.phase === "prepare" && lastPhase === "combat") {
      focusLocked = false;
      if (focus !== "yard") {
        focus = "yard";
        fitCamera();
        drawFloor();
        applyCamera();
      }
      selectedTowerId = null;
    }
    lastPhase = match.state.phase;

    if (!focusLocked) {
      const kingAction =
        match.state.creeps.some((creep) => creep.arena === "king") ||
        match.state.towers.some((tower) => tower.fighting && tower.arena === "king");
      const yardAction = match.state.creeps.some((creep) => creep.arena === "yard");
      if (kingAction && !yardAction && focus !== "king") {
        focus = "king";
        fitCamera();
        drawFloor();
        applyCamera();
      }
    }

    if (match.state.outcome !== "playing") {
      setMessage(
        match.state.outcome === "defeated" ? "Король пал" : "Все волны отбиты",
        match.state.outcome === "defeated" ? "error" : "info",
      );
    }
    snapshot();
  }

  function tick(): void {
    previous = current;
    const now = performance.now();
    const commands = pending.splice(0);
    const reports = step(match, commands);
    for (let index = 0; index < reports.length; index += 1) {
      const report = reports[index];
      const command = commands[index];
      if (!report.ok && report.reason) {
        setMessage(FAILURE_TEXT[report.reason] ?? "Так нельзя", "error");
      } else if (report.ok && command?.type === "build") {
        const name = match.rules.towerById.get(command.fighterId)?.name ?? "Башня";
        setMessage(`${name} построен`, "info");
      } else if (report.ok && command?.type === "upgrade") {
        setMessage("Улучшение готово", "info");
      } else if (report.ok && command?.type === "sell") {
        setMessage("Башня продана", "info");
      }
    }
    applyState(now);
  }

  function receiveState(state: MatchState): void {
    previous = current;
    match.state = state;
    applyState(performance.now());
  }

  function dispatch(command: Command): void {
    if (options.remote) options.onCommand?.(command);
    else pending.push(command);
  }

  function snapshot(): void {
    const state = match.state;
    const wave = match.rules.waves[state.waveIndex] ?? catalogWaves[0];
    const creep = wave ? catalogCreeps[wave.creepId] : undefined;
    const selectedState = state.towers.find((tower) => tower.id === selectedTowerId);
    const selectedDefinition = selectedState
      ? match.rules.towerById.get(selectedState.fighterId)
      : undefined;
    const selected: SnapshotTower | null =
      selectedState && selectedDefinition
        ? {
            id: selectedState.id,
            fighterId: selectedState.fighterId,
            name: selectedDefinition.name,
            hp: Math.max(0, Math.round(selectedState.hp)),
            maxHp: selectedState.maxHp,
            col: selectedState.col,
            row: selectedState.row,
            fighting: selectedState.fighting,
            sellPrice: selectedState.fresh ? selectedDefinition.value : selectedDefinition.sellGold,
            range: selectedDefinition.stats.range,
            damage: `${selectedDefinition.stats.damageMin}–${selectedDefinition.stats.damageMax}`,
            attackType: selectedDefinition.stats.attackType,
            upgrades: selectedDefinition.upgradesTo
              .map((id) => match.rules.towerById.get(id))
              .filter((tower): tower is Tower => tower !== undefined)
              .map((tower) => ({
                fighterId: tower.fighterId,
                name: tower.name,
                cost: tower.goldCost,
              })),
          }
        : null;
    if (selectedTowerId !== null && !selected) selectedTowerId = null;

    const seatIndex = Math.min(Math.max(0, mySeat), Math.max(0, state.players.length - 1));
    const me = state.players[seatIndex] ?? state.players[0];
    options.onSnapshot({
      gold: Math.floor(me?.gold ?? state.gold),
      lumber: Math.floor(me?.lumber ?? state.lumber ?? 0),
      income: me?.income ?? state.income,
      seat: seatIndex,
      seats: state.players.length,
      pendingIncoming: me?.pendingSends.length ?? 0,
      kingHpLevel: me?.kingHpLevel ?? 0,
      kingAttackLevel: me?.kingAttackLevel ?? 0,
      kingRegenLevel: me?.kingRegenLevel ?? 0,
      waveLevel: state.waveLevel,
      waveIndex: state.waveIndex,
      totalWaves: match.rules.waves.length,
      prepareMs: state.prepareMs,
      phase: state.phase,
      outcome: state.outcome,
      kingHp: Math.max(0, Math.round(me?.kingHp ?? state.kingHp)),
      kingMaxHp: me?.kingMaxHp ?? state.kingMaxHp,
      towerCount: state.towers.filter((tower) => tower.owner === seatIndex).length,
      creepCount: state.creeps.filter((creep) => creep.lane === seatIndex).length,
      focus,
      paused,
      speed,
      placing,
      selected,
      wave: {
        count: wave?.count ?? 0,
        name: creep?.name ?? "",
        attackType: creep?.stats.attackType ?? "normal",
        armorType: creep?.stats.armorType ?? "unarmored",
        boss: wave?.boss ?? false,
      },
      message:
        message && performance.now() - message.at < 2600
          ? { text: message.text, tone: message.tone, at: message.at }
          : null,
      spawn: field.spawn,
      gate: { x: (field.gate.minX + field.gate.maxX) / 2, y: (field.gate.minY + field.gate.maxY) / 2 },
    });
  }

  function drawHpBar(
    graphics: Graphics,
    x: number,
    y: number,
    width: number,
    ratio: number,
    color: number,
  ): void {
    const height = Math.max(5, 3 / cam.scale);
    graphics.rect(x, y, width, height).fill({ color: 0x11140e, alpha: 0.9 });
    const clamped = Math.max(0, Math.min(1, ratio));
    if (clamped > 0) {
      graphics.rect(x + 1, y + 1, (width - 2) * clamped, height - 2).fill({ color });
    }
  }

  function drawBuilding(tower: TowerState): void {
    if (tower.hp <= 0) return;
    const unit = match.rules.footprint;
    const cell = match.rules.yard.cell;
    const x = field.arenas.yard.originX + tower.col * cell;
    const y = field.arenas.yard.originY + tower.row * cell;
    const size = unit * cell;
    const definition = match.rules.towerById.get(tower.fighterId);
    const selected = tower.id === selectedTowerId;
    units
      .roundRect(x + 10, y - 12, size - 12, size - 12, 10)
      .fill({ color: 0x000000, alpha: 0.28 });
    units
      .roundRect(x + 4, y + 4, size - 8, size - 8, 10)
      .fill({ color: 0x2f6d4d, alpha: 0.98 })
      .stroke({
        width: (selected ? 3 : 1.6) / cam.scale,
        color: selected ? 0xffd166 : 0x122016,
        alpha: 1,
      });
    units
      .roundRect(x + size * 0.17, y + size * 0.17, size * 0.66, size * 0.66, 7)
      .fill({ color: TOWER_TINTS[tower.fighterId] ?? 0x4f9f73, alpha: 0.95 });
    units
      .circle(x + size / 2, y + size / 2, size * 0.13)
      .fill({ color: 0xc8ffe0, alpha: 0.9 });
    for (const [dx, dy] of [
      [0.16, 0.16],
      [0.84, 0.16],
      [0.16, 0.84],
      [0.84, 0.84],
    ]) {
      units
        .circle(x + size * dx, y + size * dy, size * 0.055)
        .fill({ color: 0xd9ffe9, alpha: 0.7 });
    }
    if (definition && tower.hp < tower.maxHp) {
      drawHpBar(units, x + 6, y + size + 6, size - 12, tower.hp / tower.maxHp, 0x61d47a);
    }
  }

  function drawFighter(tower: TowerState, position: UnitPosition): void {
    const radius = Math.max(tower.collision, 7 / cam.scale);
    const selected = tower.id === selectedTowerId;
    units
      .circle(position.x, position.y, radius * 1.25)
      .fill({ color: 0x66e3a0, alpha: 0.16 });
    units
      .circle(position.x, position.y, radius)
      .fill({ color: 0x66e3a0, alpha: 0.98 })
      .stroke({
        width: (selected ? 2.6 : 1.6) / cam.scale,
        color: selected ? 0xffd166 : 0x10241a,
        alpha: 1,
      });
    units.circle(position.x, position.y, radius * 0.45).fill({ color: 0x1d6b45, alpha: 0.9 });
    if (tower.hp < tower.maxHp || selected) {
      drawHpBar(
        units,
        position.x - radius,
        position.y + radius + 5 / cam.scale,
        radius * 2,
        tower.hp / tower.maxHp,
        0x61d47a,
      );
    }
    units
      .circle(position.x - radius - 4 / cam.scale, position.y, 2.6 / cam.scale)
      .fill({ color: ORDER_COLORS[tower.order] ?? 0x9aa98c, alpha: 0.95 });
  }

  function drawCreep(creep: MatchState["creeps"][number], position: UnitPosition): void {
    const radius = Math.max(creep.collision, 6 / cam.scale);
    const color = creep.leaked ? 0xb06ad9 : 0xd95d4f;
    units
      .poly([
        position.x,
        position.y + radius,
        position.x + radius,
        position.y,
        position.x,
        position.y - radius,
        position.x - radius,
        position.y,
      ])
      .fill({ color, alpha: 0.95 })
      .stroke({ width: 1.2 / cam.scale, color: 0x2a0f0c, alpha: 0.9 });
    if (creep.hp < creep.maxHp) {
      drawHpBar(
        units,
        position.x - radius,
        position.y + radius + 4 / cam.scale,
        radius * 2,
        creep.hp / creep.maxHp,
        0xe0574f,
      );
    }
    units
      .circle(position.x - radius - 4 / cam.scale, position.y, 2.6 / cam.scale)
      .fill({ color: ORDER_COLORS[creep.order] ?? 0xd95d4f, alpha: 0.95 });
  }

  function drawKing(now: number): void {
    const point = field.king;
    const pulse = 1 + Math.sin(now / 420) * 0.04;
    const radius = 104 * pulse;
    units
      .poly([
        point.x,
        point.y + radius,
        point.x + radius,
        point.y,
        point.x,
        point.y - radius,
        point.x - radius,
        point.y,
      ])
      .fill({ color: 0xe5b84b, alpha: 0.98 })
      .stroke({ width: 2.4 / cam.scale, color: 0x4a3508, alpha: 1 });
    units.circle(point.x, point.y, radius * 0.45).fill({ color: 0x8a6415, alpha: 0.9 });
    drawHpBar(
      units,
      point.x - 90,
      point.y + radius + 8,
      180,
      match.state.kingHp / match.state.kingMaxHp,
      0xffd166,
    );
  }

  function drawEffects(now: number): void {
    for (const effect of effects) {
      const age = (now - effect.born) / effect.life;
      if (age < 0 || age > 1) continue;
      if (effect.kind === "shot") {
        units
          .moveTo(effect.fromX, effect.fromY)
          .lineTo(effect.toX, effect.toY)
          .stroke({
            width: 2.4 / cam.scale,
            color: effect.color,
            alpha: 0.9 * (1 - age),
          });
      } else if (effect.kind === "death" || effect.kind === "build") {
        units
          .circle(effect.fromX, effect.fromY, 12 + age * 90)
          .stroke({
            width: 2 / cam.scale,
            color: effect.color,
            alpha: 0.8 * (1 - age),
          });
      } else {
        const rise = age * 30;
        units
          .circle(effect.fromX, effect.fromY, 18 + rise)
          .stroke({ width: 2 / cam.scale, color: effect.color, alpha: 0.7 * (1 - age) });
        units
          .circle(effect.toX, effect.toY, 18 + rise)
          .stroke({ width: 2 / cam.scale, color: effect.color, alpha: 0.7 * (1 - age) });
      }
    }
  }

  function positionOf(id: number, fallback: UnitPosition, alpha: number): UnitPosition {
    const before = previous.get(id);
    if (!before || before.arena !== fallback.arena) return fallback;
    return {
      x: before.x + (fallback.x - before.x) * alpha,
      y: before.y + (fallback.y - before.y) * alpha,
      arena: fallback.arena,
    };
  }

  function render(now: number): void {
    units.clear();
    const alpha = paused ? 1 : Math.max(0, Math.min(1, (now - tickAt) / TICK_MS));
    const state = match.state;

    if (selectedTowerId !== null) {
      const tower = state.towers.find((item) => item.id === selectedTowerId);
      const definition = tower ? match.rules.towerById.get(tower.fighterId) : undefined;
      if (tower && definition) {
        const center = tower.fighting
          ? positionOf(tower.id, { x: tower.x, y: tower.y, arena: tower.arena }, alpha)
          : { x: tower.homeX, y: tower.homeY };
        units
          .circle(center.x, center.y, definition.stats.range)
          .fill({ color: 0xffd166, alpha: 0.04 })
          .stroke({ width: 1.2 / cam.scale, color: 0xffd166, alpha: 0.28 });
      }
    }

    for (const creep of state.creeps) {
      if (creep.hp <= 0) continue;
      const position = positionOf(creep.id, { x: creep.x, y: creep.y, arena: creep.arena }, alpha);
      drawCreep(creep, position);
    }
    for (const tower of state.towers) {
      if (!tower.fighting || tower.hp <= 0) {
        drawBuilding(tower);
        continue;
      }
      const position = positionOf(tower.id, { x: tower.x, y: tower.y, arena: tower.arena }, alpha);
      drawFighter(tower, position);
    }
    drawKing(now);
    drawEffects(now);
  }

  const pointer = (event: PointerEvent): void => {
    if (event.button !== undefined && event.button !== 0) return;
    const bounds = app.canvas.getBoundingClientRect();
    const screenX = event.clientX - bounds.left;
    const screenY = event.clientY - bounds.top;
    const worldX = (screenX - cam.x) / cam.scale;
    const worldY = (cam.y - screenY) / cam.scale;
    if (focus !== "yard") return;
    const cell = worldToCell(match.rules.yard, worldX, worldY);
    const tower = match.state.towers.find(
      (item) =>
        cell.col >= item.col &&
        cell.col < item.col + match.rules.footprint &&
        cell.row >= item.row &&
        cell.row < item.row + match.rules.footprint,
    );
    if (tower) {
      selectedTowerId = tower.id;
      placing = null;
      snapshot();
      return;
    }
    if (!placing) {
      selectedTowerId = null;
      setMessage("Выбери башню на панели снизу", "info");
      snapshot();
      return;
    }
    if (!canBuildAt(match, cell.col, cell.row)) {
      setMessage("Здесь строить нельзя", "error");
      snapshot();
      return;
    }
    dispatch({ type: "build", fighterId: placing, col: cell.col, row: cell.row });
  };

  function frame(now: number): void {
    if (disposed) return;
    const delta = Math.min(260, now - lastFrame);
    lastFrame = now;
    if (!options.remote && !paused && match.state.outcome === "playing") {
      accumulator += delta * speed;
      let guard = 0;
      while (accumulator >= TICK_MS && guard < 24) {
        tick();
        accumulator -= TICK_MS;
        guard += 1;
      }
    }
    render(now);
    raf = requestAnimationFrame(frame);
  }

  function resize(): void {
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    app.renderer.resize(width, height);
    fitCamera();
    drawFloor();
    applyCamera();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(host);
  window.addEventListener("resize", resize);
  app.canvas.addEventListener("pointerdown", pointer);

  fitCamera();
  drawFloor();
  applyCamera();
  current = capture();
  snapshot();
  lastFrame = performance.now();
  raf = requestAnimationFrame(frame);

  return {
    selectTower(fighterId: string | null): void {
      if (fighterId === null) {
        placing = null;
        selectedTowerId = null;
      } else {
        placing = placing === fighterId ? null : fighterId;
        if (placing) selectedTowerId = null;
      }
      snapshot();
    },
    command(command: Command): void {
      dispatch(command);
    },
    setState(state: MatchState): void {
      receiveState(state);
    },
    setSeat(seat: number): void {
      mySeat = seat === 1 ? 1 : 0;
      snapshot();
    },
    setFocus(arena: ArenaId): void {
      setFocus(arena, true);
    },
    setPaused(value: boolean): void {
      paused = value;
      if (!paused) lastFrame = performance.now();
      snapshot();
    },
    setSpeed(value: number): void {
      speed = value;
      snapshot();
    },
    restart(): void {
      match = createMatch();
      pending.length = 0;
      effects = [];
      placing = null;
      selectedTowerId = null;
      message = null;
      focus = "yard";
      focusLocked = false;
      paused = false;
      speed = 1;
      accumulator = 0;
      previous = new Map();
      current = capture();
      tickAt = performance.now();
      lastPhase = match.state.phase;
      fitCamera();
      drawFloor();
      applyCamera();
      snapshot();
    },
    dispose(): void {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("resize", resize);
      app.canvas.removeEventListener("pointerdown", pointer);
      app.destroy(true);
    },
  };
}

export const ROOT_TOWER_LIST = ROOT_TOWERS;
