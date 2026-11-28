import assert from "node:assert/strict";
import test from "node:test";
import { field, type ArenaData } from "@legion/content";
import {
  blockFootprint,
  buildFlowField,
  canPlace,
  cellCenter,
  flowAt,
  isBuildable,
  isWalkable,
  lineOpen,
  makeGrid,
  worldToCell,
} from "./grid.js";

function arenaOf(rows: string[]): ArenaData {
  return {
    originX: 0,
    originY: 0,
    cols: rows[0].length,
    rows: rows.length,
    walkable: rows,
    buildable: rows,
  };
}

test("the yard grid comes from the map: spawn is open, its corridor is not buildable", () => {
  const grid = makeGrid(field.arenas.yard);
  const spawn = worldToCell(grid, field.spawn.x, field.spawn.y);
  assert.equal(isWalkable(grid, spawn.col, spawn.row), true);
  assert.equal(isBuildable(grid, spawn.col, spawn.row), false);

  const build = worldToCell(grid, -6000, 3000);
  assert.equal(isBuildable(grid, build.col, build.row), true);

  const wall = worldToCell(grid, -6400, 3000);
  assert.equal(isWalkable(grid, wall.col, wall.row), false);
});

test("a tower footprint takes four cells and cannot overlap another", () => {
  const grid = makeGrid(field.arenas.yard);
  const { col, row } = worldToCell(grid, -6000, 3000);
  assert.equal(canPlace(grid, col, row, 2), true);
  blockFootprint(grid, col, row, 2, true);
  assert.equal(canPlace(grid, col, row, 2), false);
  assert.equal(canPlace(grid, col + 1, row + 1, 2), false);
  assert.equal(canPlace(grid, col + 2, row, 2), true);
});

test("the flow field walks around a wall and gives up on an enclosed cell", () => {
  const rows = [
    "11111",
    "10111",
    "11111",
    "11111",
    "11111",
  ];
  const grid = makeGrid(arenaOf(rows));
  const flow = buildFlowField(grid, [{ col: 0, row: 0 }]);
  const open = cellCenter(grid, 3, 3);
  const direction = flowAt(grid, flow, open.x, open.y);
  assert.ok(direction);
  assert.notEqual(direction?.x, 0);

  const enclosed = makeGrid(
    arenaOf([
      "11111",
      "11011",
      "10101",
      "11011",
      "11111",
    ]),
  );
  const walled = buildFlowField(enclosed, [{ col: 0, row: 0 }]);
  const center = cellCenter(enclosed, 2, 2);
  assert.equal(flowAt(enclosed, walled, center.x, center.y), null);
});

test("a direct line is closed by a wall and open without one", () => {
  const grid = makeGrid(
    arenaOf([
      "11111",
      "11111",
      "11011",
      "11111",
      "11111",
    ]),
  );
  const left = cellCenter(grid, 0, 2);
  const right = cellCenter(grid, 4, 2);
  assert.equal(lineOpen(grid, left.x, left.y, right.x, right.y, 12), false);
  const above = cellCenter(grid, 0, 4);
  const alsoAbove = cellCenter(grid, 4, 4);
  assert.equal(lineOpen(grid, above.x, above.y, alsoAbove.x, alsoAbove.y, 12), true);
});

test("cell centres and world coordinates round-trip", () => {
  const grid = makeGrid(field.arenas.yard);
  for (const [col, row] of [
    [0, 0],
    [7, 13],
    [39, 68],
  ]) {
    const center = cellCenter(grid, col, row);
    const back = worldToCell(grid, center.x, center.y);
    assert.deepEqual(back, { col, row });
  }
});
