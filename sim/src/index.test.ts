import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SEATS, DEFAULT_STARTING_LUMBER, SIM_TICK_HZ, TICK_MS, type PlayerId } from "./index.js";

test("simulation tick rate is fixed", () => {
  assert.equal(SIM_TICK_HZ, 10);
  assert.equal(TICK_MS, 100);
  assert.equal(DEFAULT_SEATS, 1);
  assert.equal(DEFAULT_STARTING_LUMBER > 0, true);
  const seat: PlayerId = 0;
  assert.equal(seat, 0);
});
