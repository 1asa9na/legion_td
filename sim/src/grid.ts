import type { ArenaData, Point, Rect } from "@legion/content";

/** A cropped pathing grid. One cell is `cell` world units on a side. */
export interface Grid {
  readonly arena: ArenaData;
  readonly cell: number;
  readonly originX: number;
  readonly originY: number;
  readonly cols: number;
  readonly rows: number;
  /** The map's terrain: walls and open ground. */
  readonly walkable: Uint8Array;
  /** Cells the map lets the player build on. */
  readonly buildable: Uint8Array;
  /** Cells taken by towers. The sim marks these while towers stand. */
  readonly blocked: Uint8Array;
}

export interface Cell {
  col: number;
  row: number;
}

/** Eight-neighbour directions, clockwise from east. */
const DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];

export function makeGrid(arena: ArenaData, cell = 64): Grid {
  const cols = arena.cols;
  const rows = arena.rows;
  const walkable = new Uint8Array(cols * rows);
  const buildable = new Uint8Array(cols * rows);
  for (let row = 0; row < rows; row += 1) {
    const walkRow = arena.walkable[row] ?? "";
    const buildRow = arena.buildable[row] ?? "";
    for (let col = 0; col < cols; col += 1) {
      const at = row * cols + col;
      walkable[at] = walkRow[col] === "1" ? 1 : 0;
      buildable[at] = buildRow[col] === "1" ? 1 : 0;
    }
  }
  return {
    arena,
    cell,
    originX: arena.originX,
    originY: arena.originY,
    cols,
    rows,
    walkable,
    buildable,
    blocked: new Uint8Array(cols * rows),
  };
}

export function insideGrid(grid: Grid, col: number, row: number): boolean {
  return col >= 0 && row >= 0 && col < grid.cols && row < grid.rows;
}

export function cellIndex(grid: Grid, col: number, row: number): number {
  return row * grid.cols + col;
}

export function cellCenter(grid: Grid, col: number, row: number): Point {
  return {
    x: grid.originX + (col + 0.5) * grid.cell,
    y: grid.originY + (row + 0.5) * grid.cell,
  };
}

export function worldToCell(grid: Grid, x: number, y: number): Cell {
  return {
    col: Math.floor((x - grid.originX) / grid.cell),
    row: Math.floor((y - grid.originY) / grid.cell),
  };
}

export function isWalkable(grid: Grid, col: number, row: number): boolean {
  return insideGrid(grid, col, row) && grid.walkable[cellIndex(grid, col, row)] === 1;
}

export function isBuildable(grid: Grid, col: number, row: number): boolean {
  return insideGrid(grid, col, row) && grid.buildable[cellIndex(grid, col, row)] === 1;
}

export function isBlocked(grid: Grid, col: number, row: number): boolean {
  return insideGrid(grid, col, row) && grid.blocked[cellIndex(grid, col, row)] === 1;
}

/** Open ground: walkable in the map and not taken by a tower. */
export function isOpen(grid: Grid, col: number, row: number): boolean {
  return isWalkable(grid, col, row) && !isBlocked(grid, col, row);
}

/** Every cell of a tower footprint has to be buildable and free. */
export function canPlace(grid: Grid, col: number, row: number, footprint: number): boolean {
  for (let dy = 0; dy < footprint; dy += 1) {
    for (let dx = 0; dx < footprint; dx += 1) {
      if (!isBuildable(grid, col + dx, row + dy)) return false;
      if (isBlocked(grid, col + dx, row + dy)) return false;
    }
  }
  return true;
}

export function blockFootprint(
  grid: Grid,
  col: number,
  row: number,
  footprint: number,
  blocked: boolean,
): void {
  for (let dy = 0; dy < footprint; dy += 1) {
    for (let dx = 0; dx < footprint; dx += 1) {
      if (insideGrid(grid, col + dx, row + dy)) {
        grid.blocked[cellIndex(grid, col + dx, row + dy)] = blocked ? 1 : 0;
      }
    }
  }
}

export function clearBlocked(grid: Grid): void {
  grid.blocked.fill(0);
}

export function footprintCenter(
  grid: Grid,
  col: number,
  row: number,
  footprint: number,
): Point {
  return cellCenter(grid, col + (footprint - 1) / 2, row + (footprint - 1) / 2);
}

export function insideRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.minX &&
    point.x <= rect.maxX &&
    point.y >= rect.minY &&
    point.y <= rect.maxY
  );
}

/** Center of the nearest cell, clamped into the grid. */
export function nearestCellCenter(grid: Grid, point: Point): Point {
  const { col, row } = worldToCell(grid, point.x, point.y);
  const clampedCol = Math.min(grid.cols - 1, Math.max(0, col));
  const clampedRow = Math.min(grid.rows - 1, Math.max(0, row));
  return cellCenter(grid, clampedCol, clampedRow);
}

/** True when the cell at a point is open ground. */
export function pointOpen(grid: Grid, x: number, y: number, useBlocked = true): boolean {
  const { col, row } = worldToCell(grid, x, y);
  if (!insideGrid(grid, col, row)) return false;
  if (!isWalkable(grid, col, row)) return false;
  return useBlocked ? !isBlocked(grid, col, row) : true;
}

/**
 * A circle fits on open ground when its center and eight points on the rim do.
 * The rim is sampled a little inside the radius so units can hug walls.
 */
export function circleOpen(
  grid: Grid,
  x: number,
  y: number,
  radius: number,
  useBlocked = true,
): boolean {
  if (!pointOpen(grid, x, y, useBlocked)) return false;
  const r = radius * 0.8;
  for (let index = 0; index < 8; index += 1) {
    const angle = (index * Math.PI) / 4;
    if (!pointOpen(grid, x + Math.cos(angle) * r, y + Math.sin(angle) * r, useBlocked)) {
      return false;
    }
  }
  return true;
}

export interface FlowField {
  /** One direction index per cell, or -1 when the cell cannot reach a goal. */
  readonly dirs: Int8Array;
}

/**
 * Breadth-first flow field towards a set of goal cells. Diagonal steps are
 * allowed only when both orthogonal cells are open, so units never cut a wall
 * corner. The whole field is rebuilt when a tower is built or sold.
 */
export function buildFlowField(grid: Grid, goals: readonly Cell[]): FlowField {
  const dirs = new Int8Array(grid.cols * grid.rows).fill(-1);
  const queue = new Int32Array(grid.cols * grid.rows);
  let head = 0;
  let tail = 0;
  for (const goal of goals) {
    if (!isOpen(grid, goal.col, goal.row)) continue;
    const at = cellIndex(grid, goal.col, goal.row);
    if (dirs[at] !== -1) continue;
    dirs[at] = 8; // reached
    queue[tail] = at;
    tail += 1;
  }
  while (head < tail) {
    const at = queue[head];
    head += 1;
    const col = at % grid.cols;
    const row = (at - col) / grid.cols;
    for (let dir = 0; dir < DIRS.length; dir += 1) {
      const step = DIRS[dir];
      const nextCol = col + step[0];
      const nextRow = row + step[1];
      if (!isOpen(grid, nextCol, nextRow)) continue;
      if (step[0] !== 0 && step[1] !== 0) {
        if (!isOpen(grid, col + step[0], row)) continue;
        if (!isOpen(grid, col, row + step[1])) continue;
      }
      const next = cellIndex(grid, nextCol, nextRow);
      if (dirs[next] !== -1) continue;
      // Step from the neighbour back towards this cell.
      dirs[next] = ((dir + 4) % 8) as number;
      queue[tail] = next;
      tail += 1;
    }
  }
  return { dirs };
}

/** Unit vector towards the goal at a world point, or null in the goal cell. */
export function flowAt(
  grid: Grid,
  flow: FlowField,
  x: number,
  y: number,
): Point | null {
  const { col, row } = worldToCell(grid, x, y);
  if (!insideGrid(grid, col, row)) return null;
  const dir = flow.dirs[cellIndex(grid, col, row)];
  if (dir < 0 || dir > 7) return null;
  const step = DIRS[dir];
  return { x: step[0], y: step[1] };
}

/**
 * Straight-line walkability. A direct chase is used while the line is clear;
 * once a wall is in the way the caller falls back to the flow field.
 */
export function lineOpen(
  grid: Grid,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  radius: number,
  useBlocked = true,
): boolean {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const distance = Math.hypot(dx, dy);
  if (distance === 0) return true;
  const steps = Math.max(1, Math.ceil(distance / 16));
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps;
    if (!circleOpen(grid, fromX + dx * t, fromY + dy * t, radius, useBlocked)) {
      return false;
    }
  }
  return true;
}
