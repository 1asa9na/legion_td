import assert from "node:assert/strict";
import test from "node:test";
import { mech } from "@legion/content";
import { LEFT_LANE, towerPosition, type CreepState } from "@legion/sim";
import {
  CREEP_HOLDING,
  CREEP_LEAKED,
  CREEP_MOVING,
  FIGHT_SCALE,
  MAX_ZOOM,
  bodyRadius,
  buildCommand,
  creepHolding,
  creepPoint,
  creepTint,
  fitLane,
  focusFrame,
  leadCreep,
  lockSend,
  nearestCell,
  nearestCreep,
  prepareSeconds,
  project,
  refusalText,
  rootTowers,
  screenToWorld,
  sellPayout,
  shotFired,
  unlockSend,
  watchPoint,
} from "./board.ts";

test("a known lane point lands in the fitted rectangle", () => {
  const path = [
    { x: 0, y: 100 },
    { x: 0, y: 0 },
  ];
  const frame = fitLane(216, 216, path, 10, 16);
  const scale = 184 / 120;
  const spawn = project(frame, path[0]);
  const king = project(frame, path[1]);
  assert.equal(spawn.x, 16 + 10 * scale);
  assert.equal(spawn.y, 16 + 10 * scale);
  assert.ok(spawn.y < king.y);
  assert.ok(spawn.x >= 16 && spawn.x <= 200);
  assert.ok(king.y >= 16 && king.y <= 200);

  const phone = fitLane(390, 700);
  const top = project(phone, LEFT_LANE[0]);
  const bottom = project(phone, LEFT_LANE[LEFT_LANE.length - 1]);
  assert.ok(top.y < bottom.y);
  assert.ok(top.x >= 16 && top.x <= 374);
  assert.ok(bottom.y >= 16 && bottom.y <= 684);

  const barred = fitLane(390, 700, LEFT_LANE, 64, 16, 120, 80);
  const belowSummary = project(barred, LEFT_LANE[0]);
  const aboveDock = project(barred, LEFT_LANE[LEFT_LANE.length - 1]);
  assert.ok(belowSummary.y >= 120);
  assert.ok(aboveDock.y <= 700 - 80);
  assert.ok(belowSummary.y < aboveDock.y);
});

test("roots are the six Mech bases", () => {
  assert.deepEqual(
    rootTowers().map((tower) => [tower.name, tower.fighterId, tower.goldCost]),
    [
      ["Peewee", "h00M", 25],
      ["Infantry", "h00O", 60],
      ["Captain", "h00P", 110],
      ["Tempest", "h00N", 140],
      ["Cyborg", "h00Q", 210],
      ["Neotank", "h00S", 360],
    ],
  );
});

test("a fresh tower sells for the list, and combat disables the sale", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  assert.equal(sellPayout(peewee.value, peewee.sellGold, true, "prepare"), peewee.value);
  assert.equal(sellPayout(peewee.value, peewee.sellGold, false, "prepare"), peewee.sellGold);
  assert.equal(sellPayout(peewee.value, peewee.sellGold, true, "combat"), null);
  assert.equal(peewee.value, 25);
  assert.equal(peewee.sellGold, 12);
});

test("a build command names the fighter, slot, and side", () => {
  assert.deepEqual(buildCommand("h00M", 0, "north"), {
    type: "build",
    fighterId: "h00M",
    slot: 0,
    side: "north",
  });
});

test("the nearest cell is the one under the finger", () => {
  const frame = fitLane(390, 700);
  const north = towerPosition(LEFT_LANE, 0, "north");
  const south = towerPosition(LEFT_LANE, 3, "south");
  assert.deepEqual(nearestCell(project(frame, north).x, project(frame, north).y, frame), {
    slot: 0,
    side: "north",
  });
  assert.deepEqual(nearestCell(project(frame, south).x, project(frame, south).y, frame), {
    slot: 3,
    side: "south",
  });
});

test("the same button waits for the report or a later snapshot", () => {
  const first = lockSend(null, "build:0:north", 10);
  assert.deepEqual(first, { key: "build:0:north", tick: 10 });
  assert.equal(lockSend(first, "build:0:north", 10), null);
  assert.deepEqual(lockSend(first, "sell:1", 10), { key: "sell:1", tick: 10 });
  assert.equal(unlockSend(first, 10, false), first);
  assert.equal(unlockSend(first, 11, false), null);
  assert.equal(unlockSend(first, 10, true), null);
});

test("the fight camera keeps the watched point in the middle of the gap", () => {
  const frame = focusFrame(390, 700, { x: 100, y: 200 }, 1, 120, 80);
  assert.equal(frame.scale, FIGHT_SCALE);
  const screen = project(frame, { x: 100, y: 200 });
  assert.equal(screen.x, 195);
  assert.equal(screen.y, 120 + (700 - 120 - 80) / 2);
  assert.deepEqual(screenToWorld(frame, screen), { x: 100, y: 200 });
  assert.equal(focusFrame(390, 700, { x: 0, y: 0 }, 10).scale, FIGHT_SCALE * MAX_ZOOM);
  assert.deepEqual(watchPoint(null), towerPosition(LEFT_LANE, 5, "north"));
});

test("bodies, aim, and motion use the world sizes", () => {
  assert.equal(bodyRadius(16, 0.5), 8);
  assert.equal(bodyRadius(16, 0.06), 6);
  const near = creep({ id: 2, x: 10, y: 0, distance: 10 });
  const far = creep({ id: 1, x: 400, y: 0, distance: 40 });
  assert.equal(nearestCreep({ x: 0, y: 0, acquire: 200 }, [far, near])?.id, 2);
  assert.equal(
    creepHolding(near, [
      {
        id: 1,
        x: 10,
        y: 0,
        collision: 16,
        range: 500,
        acquire: 600,
        cooldownMs: 0,
        fighting: true,
      },
    ]),
    true,
  );
  assert.equal(creepHolding(far, []), false);
  assert.deepEqual(creepPoint({ x: 0, y: 0 }, { x: 10, y: 20 }, 0.5), { x: 5, y: 10 });
  assert.deepEqual(creepPoint(undefined, { x: 10, y: 20 }, 0.5), { x: 10, y: 20 });
  assert.equal(shotFired(0, 900), true);
  assert.equal(shotFired(900, 800), false);
  assert.equal(shotFired(undefined, 900), false);
  assert.equal(leadCreep([near, far])?.id, 1);
  assert.equal(creepTint(near, false), CREEP_MOVING);
  assert.equal(creepTint(near, true), CREEP_HOLDING);
  assert.equal(creepTint({ ...near, leaked: true }, false), CREEP_LEAKED);
});

function creep(over: Partial<CreepState> & Pick<CreepState, "id" | "x" | "y">): CreepState {
  return {
    creepId: "h000",
    hp: 10,
    maxHp: 10,
    armor: 0,
    armorType: "medium",
    attackType: "normal",
    damage: 1,
    cooldownMs: 0,
    attackMs: 1000,
    range: 100,
    acquire: 200,
    collision: 16,
    moveSpeed: 270,
    bounty: 1,
    distance: 0,
    leaked: false,
    ...over,
  };
}

test("prepare time rounds up, and a refusal is one Russian line", () => {
  assert.equal(prepareSeconds(90_000), 90);
  assert.equal(prepareSeconds(1), 1);
  assert.equal(refusalText("gold"), "не хватает золота");
  assert.equal(refusalText("round"), "продажа после волны");
  assert.equal(refusalText("nope"), "не вышло");
});
