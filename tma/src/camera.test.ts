import assert from "node:assert/strict";
import test from "node:test";
import { clampToMap, fitBox, toWorld, zoomAbout } from "./camera.ts";

const area = { left: 8, top: 100, width: 374, height: 534 };
const map = { minX: -6784, minY: -4608, maxX: 6784, maxY: 6912 };

test("a fitted box lands in the middle of the area and fits inside it", () => {
  const box = { minX: -6464, minY: 2272, maxX: -3904, maxY: 6688 };
  const camera = fitBox(box, area);
  const middle = toWorld(camera, area.left + area.width / 2, area.top + area.height / 2);
  assert.ok(Math.abs(middle.x - (box.minX + box.maxX) / 2) < 1e-6);
  assert.ok(Math.abs(middle.y - (box.minY + box.maxY) / 2) < 1e-6);
  assert.ok((box.maxX - box.minX) * camera.scale <= area.width);
  assert.ok((box.maxY - box.minY) * camera.scale <= area.height);
});

test("zooming keeps the world point under the finger where it was", () => {
  const camera = fitBox(map, area, 0);
  const before = toWorld(camera, 200, 300);
  const zoomed = zoomAbout(camera, 200, 300, 4, 0.01, 2);
  const after = toWorld(zoomed, 200, 300);
  assert.ok(Math.abs(before.x - after.x) < 1e-6);
  assert.ok(Math.abs(before.y - after.y) < 1e-6);
  assert.ok(zoomed.scale > camera.scale);
});

test("zoom stops at the limits", () => {
  const camera = fitBox(map, area, 0);
  assert.equal(zoomAbout(camera, 100, 100, 1e6, 0.01, 1.6).scale, 1.6);
  assert.equal(zoomAbout(camera, 100, 100, 1e-6, 0.01, 1.6).scale, 0.01);
});

test("dragging far away is pulled back so the map stays under the middle", () => {
  const camera = { ...fitBox(map, area, 0), x: 1e6, y: -1e6 };
  const clamped = clampToMap(camera, area, map, 0.01, 1.6);
  const middle = toWorld(clamped, area.left + area.width / 2, area.top + area.height / 2);
  assert.ok(middle.x >= map.minX && middle.x <= map.maxX);
  assert.ok(middle.y >= map.minY && middle.y <= map.maxY);
});

test("a camera already over the map is not moved", () => {
  const camera = fitBox(map, area, 0);
  assert.deepEqual(clampToMap(camera, area, map, 0.01, 1.6), camera);
});
