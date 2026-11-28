import { Application, Graphics } from "pixi.js";
import { CELL_SIZE, LEFT_LANE, type MatchState } from "@legion/sim";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  VIEW_PAD,
  bodyRadius,
  cells,
  chainColor,
  creepHolding,
  creepPoint,
  creepTint,
  fitLane,
  focusFrame,
  kingMark,
  leadCreep,
  nearestCell,
  nearestCreep,
  project,
  screenToWorld,
  shotFired,
  towerMark,
  watchPoint,
  type Cell,
  type FighterMark,
  type Frame,
  type Point,
} from "./board";

const PATH = 0x2c3826;
const EMPTY = 0x46583c;
const INK = 0xe7e4d8;
const KING = 0xe2c14a;
const RANGE = 0x8aa0b4;
const SHOT = 0xf4f1e6;
const AIM = 0xc8d4a4;
const BAR = 0xc8d4a4;
const BAR_BACK = 0x2a2c24;
const SHOT_MS = 150;
const TAP_PX = 10;

export interface LaneLook {
  mode: "lane" | "fight";
  showRanges: boolean;
}

export interface LanePicture {
  draw(snapshot: MatchState, selected: Cell | null, look: LaneLook): void;
  destroy(): void;
}

/** Draw the left lane. Fight mode follows the lead creep; a drag pans and a pinch zooms. */
export async function mountLane(host: HTMLElement, onPick: (cell: Cell) => void): Promise<LanePicture> {
  const app = new Application();
  await app.init({
    background: "#14160f",
    resizeTo: host,
    antialias: true,
    preference: "webgl",
  });
  host.replaceChildren(app.canvas);

  const layer = new Graphics();
  app.stage.addChild(layer);
  let previous: MatchState | null = null;
  let snapshot: MatchState | null = null;
  let selected: Cell | null = null;
  let look: LaneLook = { mode: "fight", showRanges: false };
  let arrivedAt = 0;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  const shots = new Map<number, number>();
  const pointers = new Map<number, Point>();
  let pinching = false;
  let pinchDistance = 0;
  let dragged = false;

  const frameNow = (): Frame => {
    const { top, bottom } = barInsets(host);
    if (look.mode === "lane") {
      return fitLane(app.screen.width, app.screen.height, LEFT_LANE, CELL_SIZE, VIEW_PAD, top, bottom);
    }
    const focus = focusPoint();
    return focusFrame(
      app.screen.width,
      app.screen.height,
      { x: focus.x + panX, y: focus.y + panY },
      zoom,
      top,
      bottom,
    );
  };

  const focusPoint = (): Point => {
    if (!snapshot) return watchPoint(null);
    const lead = leadCreep(snapshot.creeps);
    if (!lead) return watchPoint(null);
    const before = previous?.creeps.find((creep) => creep.id === lead.id);
    return creepPoint(before, lead, sampleT());
  };

  const redraw = () => {
    layer.clear();
    const frame = frameNow();
    const road = Math.max(CELL_SIZE * 0.4 * frame.scale, 4);
    const path = LEFT_LANE.map((point) => project(frame, point));
    if (path.length > 0) {
      layer.moveTo(path[0].x, path[0].y);
      for (const point of path.slice(1)) layer.lineTo(point.x, point.y);
      layer.stroke({ width: road, color: PATH, cap: "round", join: "round" });
    }
    if (!snapshot) return;

    const placed = snapshot.towers.flatMap((tower) => {
      const mark = towerMark(tower);
      return mark ? [{ tower, mark }] : [];
    });
    const king = kingMark(snapshot.kingHp, snapshot.kingCooldownMs);
    const fighters = [...placed.map((item) => item.mark), king];
    const creepAt = new Map<number, Point>();
    for (const creep of snapshot.creeps) {
      const before = previous?.creeps.find((item) => item.id === creep.id);
      creepAt.set(creep.id, creepPoint(before, creep, sampleT()));
    }

    for (const item of placed) {
      const showRing =
        look.showRanges || (selected?.slot === item.tower.slot && selected.side === item.tower.side);
      if (!showRing) continue;
      ring(layer, frame, item.mark);
    }
    if (look.showRanges) ring(layer, frame, king);

    for (const item of placed) {
      if (!item.mark.fighting) continue;
      const target = nearestCreep(item.mark, snapshot.creeps);
      if (!target) continue;
      const aimed = selected?.slot === item.tower.slot && selected.side === item.tower.side;
      const flashing = (shots.get(item.mark.id) ?? 0) > performance.now();
      if (!look.showRanges && !aimed && !flashing) continue;
      const from = project(frame, item.mark);
      const to = project(frame, creepAt.get(target.id) ?? target);
      layer.moveTo(from.x, from.y).lineTo(to.x, to.y).stroke({
        width: flashing ? 3 : 1.5,
        color: flashing ? SHOT : AIM,
        alpha: flashing ? 1 : 0.7,
      });
    }

    for (const spot of cells()) {
      const screen = project(frame, spot.at);
      const built = placed.find((item) => item.tower.slot === spot.cell.slot && item.tower.side === spot.cell.side);
      const radius = bodyRadius(built?.mark.collision ?? 16, frame.scale);
      const chosen = selected?.slot === spot.cell.slot && selected.side === spot.cell.side;
      if (!built) {
        layer.circle(screen.x, screen.y, radius).stroke({ width: chosen ? 3 : 1.5, color: chosen ? INK : EMPTY });
        continue;
      }
      layer
        .circle(screen.x, screen.y, radius)
        .fill({ color: chainColor(built.tower.fighterId), alpha: built.tower.fighting ? 1 : 0.4 });
      if (chosen) layer.circle(screen.x, screen.y, radius + 3).stroke({ width: 2, color: INK });
      bar(layer, screen.x, screen.y, radius, built.tower.hp / built.tower.maxHp);
    }

    for (const creep of snapshot.creeps) {
      const at = creepAt.get(creep.id) ?? creep;
      const screen = project(frame, at);
      const radius = bodyRadius(creep.collision, frame.scale);
      layer.circle(screen.x, screen.y, radius).fill({ color: creepTint(creep, creepHolding(creep, fighters)) });
      bar(layer, screen.x, screen.y, radius, creep.hp / creep.maxHp);
    }

    const kingAt = project(frame, king);
    const kingRadius = bodyRadius(king.collision, frame.scale);
    layer.circle(kingAt.x, kingAt.y, kingRadius).fill({ color: KING, alpha: king.fighting ? 1 : 0.35 });
    bar(layer, kingAt.x, kingAt.y, kingRadius, snapshot.kingHp / snapshot.kingMaxHp);
  };

  const screenPoint = (event: PointerEvent): Point => {
    const rect = app.canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * app.screen.width,
      y: ((event.clientY - rect.top) / rect.height) * app.screen.height,
    };
  };

  const down = (event: PointerEvent) => {
    app.canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, screenPoint(event));
    dragged = pointers.size > 1 ? true : dragged;
    if (pointers.size === 2) {
      pinching = true;
      pinchDistance = pointerSpan();
    }
  };

  const move = (event: PointerEvent) => {
    const before = pointers.get(event.pointerId);
    if (!before || look.mode !== "fight") return;
    const next = screenPoint(event);
    pointers.set(event.pointerId, next);
    if (pointers.size >= 2 && pinchDistance > 0) {
      const span = pointerSpan();
      if (span > 0) {
        zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * (span / pinchDistance)));
        pinchDistance = span;
        dragged = true;
      }
      return;
    }
    const dx = next.x - before.x;
    const dy = next.y - before.y;
    if (dx * dx + dy * dy > TAP_PX * TAP_PX) dragged = true;
    if (!dragged) return;
    const frame = frameNow();
    const world = screenToWorld(frame, next);
    const was = screenToWorld(frame, before);
    panX += was.x - world.x;
    panY += was.y - world.y;
  };

  const up = (event: PointerEvent) => {
    const start = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    if (pointers.size < 2) {
      pinching = false;
      pinchDistance = 0;
    }
    if (!start || dragged || pinching) {
      if (pointers.size === 0) dragged = false;
      return;
    }
    const end = screenPoint(event);
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (dx * dx + dy * dy > TAP_PX * TAP_PX) {
      dragged = false;
      return;
    }
    onPick(nearestCell(end.x, end.y, frameNow()));
    dragged = false;
  };

  function pointerSpan(): number {
    const points = [...pointers.values()];
    if (points.length < 2) return 0;
    return Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
  }

  redraw();
  app.ticker.add(redraw);
  app.canvas.addEventListener("pointerdown", down);
  app.canvas.addEventListener("pointermove", move);
  app.canvas.addEventListener("pointerup", up);
  app.canvas.addEventListener("pointercancel", up);

  return {
    draw(next, cell, nextLook) {
      if (snapshot && next.tick !== snapshot.tick) {
        noteShots(snapshot, next, shots);
        previous = snapshot;
        arrivedAt = performance.now();
      }
      snapshot = next;
      selected = cell;
      if (nextLook.mode !== look.mode) {
        panX = 0;
        panY = 0;
        zoom = 1;
      }
      look = nextLook;
      redraw();
    },
    destroy() {
      app.ticker.remove(redraw);
      app.canvas.removeEventListener("pointerdown", down);
      app.canvas.removeEventListener("pointermove", move);
      app.canvas.removeEventListener("pointerup", up);
      app.canvas.removeEventListener("pointercancel", up);
      app.destroy(true);
    },
  };

  function sampleT(): number {
    return Math.min(1, Math.max(0, (performance.now() - arrivedAt) / 100));
  }
}

function noteShots(previous: MatchState, next: MatchState, shots: Map<number, number>): void {
  const until = performance.now() + SHOT_MS;
  for (const tower of next.towers) {
    const before = previous.towers.find((item) => item.id === tower.id);
    if (shotFired(before?.cooldownMs, tower.cooldownMs)) shots.set(tower.id, until);
  }
  if (shotFired(previous.kingCooldownMs, next.kingCooldownMs)) shots.set(0, until);
}

function ring(layer: Graphics, frame: Frame, mark: FighterMark): void {
  const screen = project(frame, mark);
  layer.circle(screen.x, screen.y, mark.range * frame.scale).stroke({ width: 1.5, color: RANGE, alpha: 0.55 });
}

function barInsets(host: HTMLElement): { top: number; bottom: number } {
  const app = host.parentElement;
  const summary = app?.querySelector(".summary");
  const dock = app?.querySelector(".dock");
  const hostRect = host.getBoundingClientRect();
  const top = summary instanceof HTMLElement ? Math.max(0, summary.getBoundingClientRect().bottom - hostRect.top) : 0;
  const bottom = dock instanceof HTMLElement ? Math.max(0, hostRect.bottom - dock.getBoundingClientRect().top) : 0;
  return { top, bottom };
}

function bar(layer: Graphics, x: number, y: number, radius: number, ratio: number): void {
  const clamped = Math.max(0, Math.min(1, ratio));
  const width = Math.max(radius * 2, 8);
  const top = y - radius - 6;
  layer.rect(x - width / 2, top, width, 3).fill({ color: BAR_BACK });
  layer.rect(x - width / 2, top, width * clamped, 3).fill({ color: BAR });
}
