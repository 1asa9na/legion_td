import { Application, Container, Graphics } from "pixi.js";
import { clampToMap, fitBox, zoomAbout, type Camera } from "./camera";
import {
  creeps as catalogCreeps,
  field,
  kingUpgrades,
  mech,
  sends,
  waves as catalogWaves,
  type AttackType,
  type Rect,
  type Tower,
} from "@legion/content";

import {
  TICK_MS,
  canBuildAt,
  createMatch,
  step,
  flowAt,
  insideRect,
  lineOpen,
  worldToCell,
  type ArenaId,
  type Command,
  type Match,
  type MatchEvent,
  type MatchState,
  type TowerState,
} from "@legion/sim";

/** Camera presets from the corridor camera step. */
export type FocusId = "yard" | "corridor" | "king" | "map";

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
  focus: FocusId | "free";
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
  setFocus(view: FocusId): void;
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
  const overlay = new Graphics();
  const units = new Graphics();
  world.addChild(floor, overlay, units);
  app.stage.addChild(world);

  let match = createMatch();
  let cam: Camera = { scale: 1, x: 0, y: 0 };
  let focus: FocusId | "free" = "yard";
  let focusLocked = false;
  let glide: Camera | null = null;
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

  const cell = field.cell;
  const worldRect: Rect = {
    minX: field.world.originX,
    minY: field.world.originY,
    maxX: field.world.originX + field.world.cols * cell,
    maxY: field.world.originY + field.world.rows * cell,
  };
  const kingArena = field.arenas.king;
  const VIEWS: Record<FocusId, Rect> = {
    // P1's field: the strip, the mid band and the spawn above it.
    yard: { minX: -6464, minY: 2272, maxX: -3904, maxY: 6688 },
    corridor: {
      minX: -4608,
      minY: kingArena.originY + kingArena.rows * cell - 64,
      maxX: -2944,
      maxY: 3456,
    },
    king: {
      minX: kingArena.originX,
      minY: kingArena.originY,
      maxX: kingArena.originX + kingArena.cols * cell,
      maxY: kingArena.originY + kingArena.rows * cell,
    },
    map: worldRect,
  };
  const MAX_SCALE = 1.6;

  function area(): { left: number; top: number; width: number; height: number } {
    return {
      left: SIDE_INSET,
      top: TOP_INSET,
      width: Math.max(40, app.screen.width - SIDE_INSET * 2),
      height: Math.max(40, app.screen.height - TOP_INSET - BOTTOM_INSET),
    };
  }

  function fitRect(rect: Rect, pad = 96): Camera {
    return fitBox(rect, area(), pad);
  }

  function minScale(): number {
    return fitRect(worldRect, 0).scale * 0.9;
  }

  /** Keeps the middle of the screen over the map, so you cannot drag it away. */
  function clampCamera(): void {
    cam = clampToMap(cam, area(), worldRect, minScale(), MAX_SCALE);
  }

  function applyCamera(): void {
    world.scale.set(cam.scale, -cam.scale);
    world.position.set(cam.x, cam.y);
  }

  function goTo(view: FocusId, lock = true): void {
    focus = view;
    if (lock) focusLocked = true;
    glide = fitRect(VIEWS[view]);
    snapshot();
  }

  /** The user took the camera: stop gliding and stop auto-following. */
  function takeCamera(): void {
    glide = null;
    focusLocked = true;
    if (focus !== "free") {
      focus = "free";
      snapshot();
    }
  }

  function zoomAt(screenX: number, screenY: number, factor: number): void {
    cam = zoomAbout(cam, screenX, screenY, factor, minScale(), MAX_SCALE);
    clampCamera();
    applyCamera();
  }

  function stepGlide(): void {
    if (!glide) return;
    const k = 0.2;
    cam.scale += (glide.scale - cam.scale) * k;
    cam.x += (glide.x - cam.x) * k;
    cam.y += (glide.y - cam.y) * k;
    const close =
      Math.abs(glide.scale - cam.scale) < glide.scale * 0.002 &&
      Math.abs(glide.x - cam.x) < 0.5 &&
      Math.abs(glide.y - cam.y) < 0.5;
    if (close) {
      cam = { ...glide };
      glide = null;
    }
    applyCamera();
  }

  const CHECKER_BUILD = [0x2c4020, 0x31471f] as const;
  const CHECKER_KING = [0x1f2818, 0x222c1a] as const;
  const WORLD_COLORS: Record<string, number> = { "0": 0x070905, "1": 0x151a10, "2": 0x1d2915 };

  /** Walls, floor and the grid. It never changes, so it is drawn once. */
  function drawFloor(): void {
    floor.clear();
    const map = field.world;
    for (let row = 0; row < map.rows; row += 1) {
      const line = map.cells[row];
      let col = 0;
      while (col < map.cols) {
        const kind = line[col];
        let end = col + 1;
        while (end < map.cols && line[end] === kind) end += 1;
        floor
          .rect(map.originX + col * cell, map.originY + row * cell, (end - col) * cell, cell)
          .fill({ color: WORLD_COLORS[kind] ?? WORLD_COLORS["0"] });
        col = end;
      }
    }

    const yard = field.arenas.yard;
    for (let row = 0; row < yard.rows; row += 1) {
      for (let col = 0; col < yard.cols; col += 1) {
        if (yard.buildable[row]?.[col] !== "1") continue;
        floor
          .rect(yard.originX + col * cell, yard.originY + row * cell, cell, cell)
          .fill({ color: CHECKER_BUILD[(col + row) % 2] });
      }
    }
    for (let row = 0; row < kingArena.rows; row += 1) {
      for (let col = 0; col < kingArena.cols; col += 1) {
        if (kingArena.walkable[row]?.[col] !== "1") continue;
        floor
          .rect(kingArena.originX + col * cell, kingArena.originY + row * cell, cell, cell)
          .fill({ color: CHECKER_KING[(col + row) % 2] });
      }
    }

    for (const arena of [yard, kingArena]) {
      for (let col = 0; col <= arena.cols; col += 1) {
        const x = arena.originX + col * cell;
        floor.moveTo(x, arena.originY).lineTo(x, arena.originY + arena.rows * cell);
      }
      for (let row = 0; row <= arena.rows; row += 1) {
        const y = arena.originY + row * cell;
        floor.moveTo(arena.originX, y).lineTo(arena.originX + arena.cols * cell, y);
      }
    }
    floor.stroke({ width: 1, color: 0x33472a, alpha: 0.35, pixelLine: true });
  }

  // The outside edge of P1's build zone, in world coordinates.
  const buildEdges: [number, number, number, number][] = [];
  {
    const yard = field.arenas.yard;
    const at = (col: number, row: number): boolean => yard.buildable[row]?.[col] === "1";
    for (let row = 0; row < yard.rows; row += 1) {
      for (let col = 0; col < yard.cols; col += 1) {
        if (!at(col, row)) continue;
        const x = yard.originX + col * cell;
        const y = yard.originY + row * cell;
        if (!at(col - 1, row)) buildEdges.push([x, y, x, y + cell]);
        if (!at(col + 1, row)) buildEdges.push([x + cell, y, x + cell, y + cell]);
        if (!at(col, row - 1)) buildEdges.push([x, y, x + cell, y]);
        if (!at(col, row + 1)) buildEdges.push([x, y + cell, x + cell, y + cell]);
      }
    }
  }

  /**
   * The route the wave takes: the flow field's path, pulled straight wherever a
   * creep could see the next point. It bends around towers. Cached until the
   * set of towers changes.
   */
  let routeKey = "";
  let route: { x: number; y: number }[] = [];
  function routePoints(): { x: number; y: number }[] {
    const key = match.state.towers.map((tower) => tower.id).join(",");
    if (key === routeKey && route.length > 0) return route;
    routeKey = key;
    const yard = match.rules.yards[mySeat] ?? match.rules.yard;
    const flows = match.rules.yardFlows[mySeat] ?? match.rules.yardFlows[0];
    const raw: { x: number; y: number }[] = [{ x: field.spawn.x, y: field.spawn.y }];
    const trace = (
      start: { x: number; y: number },
      flow: (typeof flows)["mid"],
      stop: { x: number; y: number },
    ): { x: number; y: number } => {
      let x = start.x;
      let y = start.y;
      for (let guard = 0; guard < 400; guard += 1) {
        if (Math.hypot(stop.x - x, stop.y - y) < cell * 1.5) break;
        const dir = flowAt(yard, flow, x, y);
        if (!dir) break;
        x += dir.x * cell;
        y += dir.y * cell;
        raw.push({ x, y });
      }
      return { x, y };
    };
    const [mid, end] = field.yardPath;
    const reached = trace(field.spawn, flows.mid, mid);
    if (end) trace(reached, flows.gate, end);

    const smooth: { x: number; y: number }[] = [raw[0]];
    let anchor = 0;
    while (anchor < raw.length - 1) {
      let far = anchor + 1;
      for (let index = raw.length - 1; index > anchor + 1; index -= 1) {
        if (lineOpen(yard, raw[anchor].x, raw[anchor].y, raw[index].x, raw[index].y, 14, true)) {
          far = index;
          break;
        }
      }
      smooth.push(raw[far]);
      anchor = far;
    }
    route = smooth;
    return route;
  }

  /** Markers and outlines. Their line widths depend on the zoom, so they are redrawn every frame. */
  function drawOverlay(): void {
    overlay.clear();
    for (const [x0, y0, x1, y1] of buildEdges) overlay.moveTo(x0, y0).lineTo(x1, y1);
    overlay.stroke({ width: 2.2 / cam.scale, color: 0x8ed278, alpha: 0.8 });

    const spawn = field.spawnRect;
    overlay
      .rect(spawn.minX, spawn.minY, spawn.maxX - spawn.minX, spawn.maxY - spawn.minY)
      .fill({ color: 0x5ec8ff, alpha: 0.06 })
      .stroke({ width: 2 / cam.scale, color: 0x5ec8ff, alpha: 0.6 });
    overlay
      .circle(field.spawn.x, field.spawn.y, 46)
      .fill({ color: 0x5ec8ff, alpha: 0.18 })
      .stroke({ width: 2 / cam.scale, color: 0x5ec8ff, alpha: 0.8 });

    const path = routePoints();
    for (let index = 1; index < path.length; index += 1) {
      const from = path[index - 1];
      const to = path[index];
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      const dots = Math.max(1, Math.floor((length * cam.scale) / 14));
      for (let dot = 0; dot <= dots; dot += 1) {
        const t = dot / dots;
        overlay
          .circle(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, 2.2 / cam.scale)
          .fill({ color: 0x5ec8ff, alpha: 0.4 });
      }
    }

    const gate = field.noBounty;
    overlay
      .rect(gate.minX, gate.minY, gate.maxX - gate.minX, gate.maxY - gate.minY)
      .fill({ color: 0xffb347, alpha: 0.06 })
      .stroke({ width: 2 / cam.scale, color: 0xffb347, alpha: 0.55 });

    const king = field.king;
    overlay
      .circle(king.x, king.y, 150)
      .fill({ color: 0xe5b84b, alpha: 0.06 })
      .stroke({ width: 2 / cam.scale, color: 0xe5b84b, alpha: 0.3 });
    const defend = field.kingDefend;
    overlay
      .circle(defend.x, defend.y, 90)
      .fill({ color: 0x66e3a0, alpha: 0.05 })
      .stroke({ width: 2 / cam.scale, color: 0x66e3a0, alpha: 0.35 });
    const entry = field.kingWarp;
    overlay
      .circle(entry.x, entry.y, 50)
      .fill({ color: 0xb06ad9, alpha: 0.16 })
      .stroke({ width: 2 / cam.scale, color: 0xb06ad9, alpha: 0.55 });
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
      goTo("yard", false);
      selectedTowerId = null;
    }
    lastPhase = match.state.phase;

    if (!focusLocked && match.state.phase === "combat") {
      // Follow the wave: the field while any creep is on it, then the corridor,
      // then the king's platform.
      const living = match.state.creeps.filter((creep) => creep.hp > 0);
      let wanted: FocusId | null = null;
      if (living.some((creep) => insideRect(creep, field.warpZone))) wanted = "yard";
      else if (living.some((creep) => creep.arena === "yard")) wanted = "corridor";
      else if (living.length > 0) wanted = "king";
      if (wanted && wanted !== focus) goTo(wanted, false);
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
    stepGlide();
    drawOverlay();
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

  const DRAG_PX = 8;
  const touches = new Map<number, { x: number; y: number }>();
  let tap: { x: number; y: number; moved: boolean } | null = null;
  let pinchSpan = 0;

  const local = (event: PointerEvent | WheelEvent): { x: number; y: number } => {
    const bounds = app.canvas.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  };
  const span = (): number => {
    const [a, b] = [...touches.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const middle = (): { x: number; y: number } => {
    const [a, b] = [...touches.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  function tapAt(screenX: number, screenY: number): void {
    const worldX = (screenX - cam.x) / cam.scale;
    const worldY = (cam.y - screenY) / cam.scale;
    const hit = worldToCell(match.rules.yard, worldX, worldY);
    const tower = match.state.towers.find(
      (item) =>
        hit.col >= item.col &&
        hit.col < item.col + match.rules.footprint &&
        hit.row >= item.row &&
        hit.row < item.row + match.rules.footprint,
    );
    if (tower) {
      selectedTowerId = tower.id;
      placing = null;
      snapshot();
      return;
    }
    if (!placing) {
      selectedTowerId = null;
      snapshot();
      return;
    }
    if (!canBuildAt(match, hit.col, hit.row)) {
      setMessage("Здесь строить нельзя", "error");
      snapshot();
      return;
    }
    dispatch({ type: "build", fighterId: placing, col: hit.col, row: hit.row });
  }

  const onDown = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    app.canvas.setPointerCapture(event.pointerId);
    const at = local(event);
    touches.set(event.pointerId, at);
    if (touches.size === 1) {
      tap = { ...at, moved: false };
    } else {
      if (tap) tap.moved = true;
      pinchSpan = span();
    }
  };

  const onMove = (event: PointerEvent): void => {
    const before = touches.get(event.pointerId);
    if (!before) return;
    const at = local(event);
    touches.set(event.pointerId, at);
    if (touches.size >= 2) {
      const now = span();
      if (pinchSpan > 0 && now > 0) {
        takeCamera();
        const center = middle();
        zoomAt(center.x, center.y, now / pinchSpan);
      }
      pinchSpan = now;
      return;
    }
    if (tap && !tap.moved && Math.hypot(at.x - tap.x, at.y - tap.y) > DRAG_PX) {
      tap.moved = true;
      takeCamera();
    }
    if (tap?.moved) {
      cam.x += at.x - before.x;
      cam.y += at.y - before.y;
      clampCamera();
      applyCamera();
    }
  };

  const onUp = (event: PointerEvent): void => {
    if (!touches.delete(event.pointerId)) return;
    if (touches.size === 0) {
      const at = local(event);
      if (tap && !tap.moved) tapAt(at.x, at.y);
      tap = null;
      pinchSpan = 0;
    }
  };

  const onCancel = (event: PointerEvent): void => {
    touches.delete(event.pointerId);
    tap = null;
    pinchSpan = 0;
  };

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    takeCamera();
    const at = local(event);
    zoomAt(at.x, at.y, Math.exp(-event.deltaY * 0.0015));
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
    if (focus !== "free") {
      cam = fitRect(VIEWS[focus]);
      glide = null;
    } else {
      clampCamera();
    }
    applyCamera();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(host);
  window.addEventListener("resize", resize);
  app.canvas.addEventListener("pointerdown", onDown);
  app.canvas.addEventListener("pointermove", onMove);
  app.canvas.addEventListener("pointerup", onUp);
  app.canvas.addEventListener("pointercancel", onCancel);
  app.canvas.addEventListener("wheel", onWheel, { passive: false });

  drawFloor();
  cam = fitRect(VIEWS.yard);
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
    setFocus(view: FocusId): void {
      goTo(view, true);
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
      glide = null;
      paused = false;
      speed = 1;
      accumulator = 0;
      previous = new Map();
      current = capture();
      tickAt = performance.now();
      lastPhase = match.state.phase;
      cam = fitRect(VIEWS.yard);
      applyCamera();
      snapshot();
    },
    dispose(): void {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("resize", resize);
      app.canvas.removeEventListener("pointerdown", onDown);
      app.canvas.removeEventListener("pointermove", onMove);
      app.canvas.removeEventListener("pointerup", onUp);
      app.canvas.removeEventListener("pointercancel", onCancel);
      app.canvas.removeEventListener("wheel", onWheel);
      app.destroy(true);
    },
  };
}

export const ROOT_TOWER_LIST = ROOT_TOWERS;
