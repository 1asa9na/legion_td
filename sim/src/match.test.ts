import assert from "node:assert/strict";
import test from "node:test";
import {
  creeps,
  field,
  king,
  kingUpgradeById,
  mech,
  sendById,
  STARTING_LUMBER,
  waves,
  type Wave,
} from "@legion/content";
import { SIM_TICK_HZ } from "./clock.js";
import { isBlocked } from "./grid.js";
import { createMatch, step, type Match, type MatchOptions } from "./match.js";

// Rows below were written against the yard's old bottom edge (y 2272); the yard now runs down the corridor.
const ROW0 = (2272 - field.arenas.yard.originY) / field.cell;
const TOWER = { col: 10, row: ROW0 + 30 };

function waveOf(count: number): Wave {
  return { ...waves[0], count };
}

function started(options: MatchOptions = {}): Match {
  return createMatch({ openingPrepareMs: 0, ...options });
}

function finish(match: Match, cap = 12_000): void {
  for (let i = 0; i < cap && match.state.outcome === "playing"; i += 1) step(match);
}

/** Runs the current round only, stopping at the next prepare. */
function finishRound(match: Match, cap = 12_000): void {
  for (let i = 0; i < cap; i += 1) {
    if (match.state.outcome !== "playing" || match.state.phase === "prepare") return;
    step(match);
  }
}

test("the opening wait is 90 seconds, then the whole wave spawns at the map's spawn", () => {
  const match = createMatch({ startingGold: 0 });
  assert.equal(match.state.prepareMs, 90_000);
  assert.equal(match.state.income, 0);
  assert.equal(match.state.roundGold, waves[0].endRoundGold);
  assert.equal(match.state.kingHp, king.stats.hp);
  for (let i = 0; i < 10; i += 1) step(match);
  assert.equal(match.state.tick, 10);
  assert.equal(match.state.phase, "prepare");
  assert.equal(match.state.prepareMs, 90_000 - 1_000);

  const spawn = createMatch({ startingGold: 0 });
  for (let i = 0; i < 900 - 1; i += 1) step(spawn);
  assert.equal(spawn.state.phase, "prepare");
  step(spawn);
  assert.equal(spawn.state.phase, "combat");
  assert.equal(spawn.state.creeps.length, waves[0].count);
  for (const creep of spawn.state.creeps) {
    assert.ok(Math.hypot(creep.x - field.spawn.x, creep.y - field.spawn.y) < 100);
    assert.equal(creep.arena, "yard");
  }
});

test("creeps stand for two seconds, then walk south on their own", () => {
  const match = started({ waves: [waveOf(1)], startingGold: 0 });
  const crab = creeps[waves[0].creepId];
  step(match);
  const creep = match.state.creeps[0];
  assert.ok(creep);
  const startY = creep.y;
  for (let i = 0; i < 19; i += 1) step(match);
  assert.equal(match.state.holdMs, 0);
  assert.equal(creep.y, startY);
  step(match);
  assert.ok(creep.y < startY);
  assert.ok(Math.abs(creep.y - startY) <= (crab.stats.moveSpeed * SIM_TICK_HZ) / 100 + 1);
});

test("a fresh tower sells for the list value and only between rounds", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = createMatch({ startingGold: 100 });
  const [built] = step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER }]);
  assert.equal(built.ok, true);
  assert.equal(match.state.gold, 100 - peewee.goldCost);

  const [sold] = step(match, [{ type: "sell", id: built.id ?? 0 }]);
  assert.equal(sold.ok, true);
  assert.equal(match.state.gold, 100 - peewee.goldCost + peewee.value);

  const fighting = started({ waves: [waveOf(1)], startingGold: 100 });
  const [again] = step(fighting, [
    { type: "build", fighterId: peewee.fighterId, ...TOWER },
  ]);
  assert.equal(fighting.state.phase, "combat");
  const [blocked] = step(fighting, [{ type: "sell", id: again.id ?? 0 }]);
  assert.equal(blocked.reason, "round");
  assert.equal(fighting.state.towers.length, 1);
});

test("after a round the same tower sells for half the list", () => {
  const infantry = mech.towers.find((tower) => tower.name === "Infantry");
  assert.ok(infantry);
  const match = started({ waves: [waveOf(1), waves[1]], startingGold: 1_000 });
  const [built] = step(match, [
    { type: "build", fighterId: infantry.fighterId, ...TOWER },
  ]);
  finishRound(match);
  assert.equal(match.state.outcome, "playing");
  assert.equal(match.state.phase, "prepare");
  assert.equal(match.state.waveLevel, 2);
  const before = match.state.gold;
  const [sold] = step(match, [{ type: "sell", id: built.id ?? 0 }]);
  assert.equal(sold.ok, true);
  assert.equal(match.state.gold, before + infantry.sellGold);
  assert.equal(infantry.sellGold, Math.trunc(infantry.value * 0.5));
});

test("a fresh Doomsday Machine refunds the whole sell-list value", () => {
  const neotank = mech.towers.find((tower) => tower.name === "Neotank");
  const doomsday = mech.towers.find((tower) => tower.name === "Doomsday Machine");
  assert.ok(neotank && doomsday);
  const match = createMatch({ startingGold: 1_000 });
  const [built] = step(match, [
    { type: "build", fighterId: neotank.fighterId, col: 8, row: ROW0 + 20 },
  ]);
  step(match, [{ type: "upgrade", id: built.id ?? 0, fighterId: doomsday.fighterId }]);
  step(match, [{ type: "sell", id: built.id ?? 0 }]);
  assert.equal(match.state.gold, 1_000 - neotank.goldCost - doomsday.goldCost + doomsday.value);
  assert.equal(doomsday.value, 850);
  assert.equal(doomsday.sellGold, 425);
});

test("illegal build commands leave the field unchanged", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  const veteran = mech.towers.find((tower) => tower.name === "Veteran");
  const pyro = mech.towers.find((tower) => tower.name === "Pyro");
  assert.ok(peewee && veteran && pyro);
  const match = createMatch({ startingGold: 20 });
  const [poor] = step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER }]);
  assert.equal(poor.reason, "gold");
  match.state.players[0].gold = 2_000;
  match.state.gold = 2_000;
  const [notRoot] = step(match, [
    { type: "build", fighterId: veteran.fighterId, ...TOWER },
  ]);
  assert.equal(notRoot.reason, "root");
  const [unknown] = step(match, [{ type: "build", fighterId: "nope", ...TOWER }]);
  assert.equal(unknown.reason, "unknown");
  const [outside] = step(match, [
    { type: "build", fighterId: peewee.fighterId, col: -1, row: ROW0 + 3 },
  ]);
  assert.equal(outside.reason, "cell");
  const [wall] = step(match, [
    { type: "build", fighterId: peewee.fighterId, col: 0, row: ROW0 + 3 },
  ]);
  assert.equal(wall.reason, "cell");
  const [gate] = step(match, [
    { type: "build", fighterId: peewee.fighterId, col: 36, row: ROW0 + 4 },
  ]);
  assert.equal(gate.reason, "cell");
  const [built] = step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER }]);
  assert.equal(built.ok, true);
  const [occupied] = step(match, [
    { type: "build", fighterId: peewee.fighterId, ...TOWER },
  ]);
  assert.equal(occupied.reason, "occupied");
  const [badPath] = step(match, [
    { type: "upgrade", id: built.id ?? 0, fighterId: pyro.fighterId },
  ]);
  assert.equal(badPath.reason, "path");
  assert.equal(match.state.towers.length, 1);
});

test("a fighter is held until it acquires a creep, then it walks out", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = started({ waves: [waveOf(1)], startingGold: 100 });
  step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER }]);
  const tower = match.state.towers[0];
  assert.equal(tower.fighting, true);
  assert.equal(tower.active, false);
  assert.equal(tower.order, "held");
  assert.equal(tower.x, tower.homeX);
  assert.equal(tower.y, tower.homeY);

  let activated = false;
  for (let i = 0; i < 2_000 && match.state.phase === "combat"; i += 1) {
    step(match);
    if (tower.active) {
      activated = true;
      break;
    }
  }
  assert.ok(activated, "the fighter never acquired the creeping wave");
  assert.notEqual(tower.order, "held");
  assert.ok(Math.hypot(tower.x - tower.homeX, tower.y - tower.homeY) > 0);
});

/** Two Peewee fighters, the second `gapCols` and `gapRows` cells from the first, and one creep that can see the first fighter. */
function aggroSetup(gapCols: number, gapRows: number, callRadius?: number) {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = started({ waves: [waveOf(1)], startingGold: 1_000, callRadius });
  step(match, [
    { type: "build", fighterId: peewee.fighterId, ...TOWER },
    { type: "build", fighterId: peewee.fighterId, col: TOWER.col + gapCols, row: TOWER.row + gapRows },
  ]);
  const [near, far] = [...match.state.towers].sort((a, b) => a.id - b.id);
  const creep = match.state.creeps[0];
  assert.ok(near && far && creep);
  // Inside the creep's acquire, outside the Peewee's acquire, straight north of the first fighter.
  creep.x = near.x;
  creep.y = near.y + creep.acquire - 20;
  match.state.creeps = [creep];
  return { match, near, far, creep, acquire: peewee.stats.acquire };
}

test("a fighter retaliates when a creep targets it from outside the fighter's acquire", () => {
  const { match, near, creep, acquire } = aggroSetup(9, 0);
  const apart = Math.hypot(near.x - creep.x, near.y - creep.y);
  assert.ok(apart > acquire, "setup: the fighter must not see the creep by itself");
  assert.ok(apart <= creep.acquire + near.collision, "setup: the creep sees the fighter");

  step(match);
  assert.equal(near.targetId, creep.id, "the fighter answered the creep that targeted it");
  assert.equal(creep.targetId, near.id);
  assert.equal(near.active, true);
});

test("an idle fighter hears a neighbour that was targeted, even beyond its own acquire range", () => {
  const { match, near, far, creep, acquire } = aggroSetup(9, 0);
  const apart = Math.hypot(far.x - creep.x, far.y - creep.y);
  assert.ok(apart > acquire, "setup: the far fighter must not see the creep by itself");
  assert.ok(Math.hypot(far.x - near.x, far.y - near.y) <= 900, "setup: inside the call radius");

  step(match);
  assert.equal(near.targetId, creep.id);
  assert.equal(far.targetId, creep.id, "the neighbour took the creep named by the signal");
  assert.equal(far.active, true, "and was released from its hold");
  assert.notEqual(far.order, "held");
});

test("a fighter beyond the call radius stays held", () => {
  const { match, far } = aggroSetup(0, -20);
  step(match);
  assert.equal(far.targetId, null);
  assert.equal(far.active, false);
  assert.equal(far.order, "held");
});

test("callRadius 0 turns the neighbour signal off", () => {
  const { match, near, far, creep } = aggroSetup(9, 0, 0);
  step(match);
  assert.equal(near.targetId, creep.id);
  assert.equal(far.targetId, null);
  assert.equal(far.order, "held");
});

test("a creep retaliates when a fighter targets it from outside the creep's acquire", () => {
  const infantry = mech.towers.find((tower) => tower.name === "Infantry");
  assert.ok(infantry);
  const match = started({ waves: [waveOf(1)], startingGold: 1_000 });
  step(match, [{ type: "build", fighterId: infantry.fighterId, ...TOWER }]);
  const tower = match.state.towers[0];
  const creep = match.state.creeps[0];
  assert.ok(tower && creep);
  creep.x = tower.x;
  creep.y = tower.y + creep.acquire + tower.collision + 40;
  match.state.creeps = [creep];
  const apart = Math.hypot(tower.x - creep.x, tower.y - creep.y);
  assert.ok(apart > creep.acquire + tower.collision, "setup: the creep must not see the fighter");
  assert.ok(apart <= infantry.stats.acquire + creep.collision, "setup: the fighter sees the creep");

  step(match);
  assert.equal(tower.targetId, creep.id);
  assert.equal(creep.targetId, tower.id, "the creep answered the fighter that targeted it");
});

test("an attacked creep switches to the nearest tower even outside acquire", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  const infantry = mech.towers.find((tower) => tower.name === "Infantry");
  assert.ok(peewee && infantry);
  const match = started({ waves: [waveOf(1)], startingGold: 1_000 });
  step(match, [
    { type: "build", fighterId: peewee.fighterId, ...TOWER },
    { type: "build", fighterId: peewee.fighterId, col: TOWER.col + 8, row: TOWER.row },
    { type: "build", fighterId: infantry.fighterId, col: TOWER.col, row: TOWER.row + 10 },
  ]);
  const [held, nearer, attacker] = [...match.state.towers].sort((a, b) => a.id - b.id);
  const creep = match.state.creeps[0];
  assert.ok(held && nearer && attacker && creep);
  match.state.creeps = [creep];
  match.state.holdMs = 0;
  creep.x = held.x;
  creep.y = held.y + 80;
  nearer.x = creep.x + 2_000;
  nearer.y = creep.y;
  attacker.x = creep.x + 2_400;
  attacker.y = creep.y;
  step(match);
  assert.equal(creep.targetId, held.id, "setup: the creep acquired the first fighter");

  // The nearer fighter is the closest tower, still outside the creep's acquire.
  // The infantry sees the creep and is farther than both other towers.
  creep.x = nearer.x;
  creep.y = nearer.y + creep.acquire + nearer.collision + 40;
  held.x = creep.x;
  held.y = creep.y + creep.acquire + held.collision + 200;
  attacker.x = creep.x;
  attacker.y = creep.y + infantry.stats.acquire - 20;
  const nearerApart = Math.hypot(nearer.x - creep.x, nearer.y - creep.y);
  const heldApart = Math.hypot(held.x - creep.x, held.y - creep.y);
  const attackerApart = Math.hypot(attacker.x - creep.x, attacker.y - creep.y);
  assert.ok(nearerApart > creep.acquire + nearer.collision, "setup: nearer tower is outside acquire");
  assert.ok(attackerApart > nearerApart, "setup: the attacker is farther than the nearest tower");
  assert.ok(heldApart > attackerApart, "setup: the held fighter is farther than the attacker");
  assert.ok(
    attackerApart <= infantry.stats.acquire + creep.collision,
    "setup: the infantry sees the creep",
  );
  step(match);
  assert.equal(attacker.targetId, creep.id, "setup: the infantry targeted the creep");
  assert.equal(creep.targetId, nearer.id, "the attacked creep took the nearest tower");
});

test("a fighter keeps its creep after the creep leaves acquire range", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = started({ waves: [waveOf(1)], startingGold: 100 });
  step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER }]);
  const tower = match.state.towers[0];
  const creep = match.state.creeps[0];
  assert.ok(tower && creep);
  creep.x = tower.x;
  creep.y = tower.y + peewee.stats.acquire - 20;
  match.state.creeps = [creep];
  step(match);
  assert.equal(tower.targetId, creep.id);

  creep.x = tower.x;
  creep.y = tower.y + peewee.stats.acquire + creep.collision + 80;
  match.state.holdMs = 0;
  step(match);
  assert.equal(tower.targetId, creep.id, "the fight did not drop when the creep left acquire");
  assert.ok(tower.order === "chase" || tower.order === "attack");
});

test("a creep keeps its fighter after the fighter leaves acquire range", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = started({ waves: [waveOf(1)], startingGold: 100 });
  step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER }]);
  const tower = match.state.towers[0];
  const creep = match.state.creeps[0];
  assert.ok(tower && creep);
  creep.x = tower.x;
  creep.y = tower.y + creep.acquire - 20;
  match.state.creeps = [creep];
  step(match);
  assert.equal(creep.targetId, tower.id);

  tower.x = creep.x;
  tower.y = creep.y + creep.acquire + tower.collision + 80;
  match.state.holdMs = 0;
  step(match);
  assert.equal(creep.targetId, tower.id, "the creep did not drop the fighter outside acquire");
  assert.ok(creep.order === "chase" || creep.order === "attack");
});

test("an idle creep hears a neighbour that a fighter targeted", () => {
  const infantry = mech.towers.find((tower) => tower.name === "Infantry");
  assert.ok(infantry);
  const run = (callRadius?: number) => {
    const match = started({ waves: [waveOf(2)], startingGold: 1_000, callRadius });
    step(match, [{ type: "build", fighterId: infantry.fighterId, ...TOWER }]);
    const [tower] = match.state.towers;
    const [first, second] = match.state.creeps;
    assert.ok(tower && first && second);
    first.x = tower.x;
    first.y = tower.y + first.acquire + tower.collision + 40;
    // Beside the first creep, outside its own acquire range of the fighter.
    second.x = first.x + 300;
    second.y = first.y;
    match.state.creeps = [first, second];
    const firstApart = Math.hypot(first.x - tower.x, first.y - tower.y);
    assert.ok(firstApart <= infantry.stats.acquire + first.collision, "setup: the fighter sees the first creep");
    const secondApart = Math.hypot(second.x - tower.x, second.y - tower.y);
    assert.ok(secondApart > second.acquire + tower.collision, "setup: the second creep must not see the fighter");
    step(match);
    return { tower, first, second };
  };
  const joined = run();
  assert.equal(joined.first.targetId, joined.tower.id);
  assert.equal(joined.second.targetId, joined.tower.id, "the neighbour took the fighter named by the signal");
  assert.equal(joined.second.order, "chase");

  const alone = run(0);
  assert.equal(alone.first.targetId, alone.tower.id, "retaliation still happens with the signal off");
  assert.equal(alone.second.targetId, null);
});

test("a tower on the mid waypoint cannot stall the wave", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = started({ waves: [waveOf(1)], startingGold: 100 });
  // The first yard waypoint is the center of cell (12, 8). Cover it.
  const [built] = step(match, [
    { type: "build", fighterId: peewee.fighterId, col: 12, row: ROW0 + 8 },
  ]);
  assert.equal(built.ok, true);
  finish(match, 20_000);
  assert.equal(match.state.outcome, "cleared");
});

test("a fighter kills a lone crab and the round pays its bounty", () => {
  const infantry = mech.towers.find((tower) => tower.name === "Infantry");
  assert.ok(infantry);
  const match = started({ waves: [waveOf(1)], startingGold: 100 });
  step(match, [{ type: "build", fighterId: infantry.fighterId, ...TOWER }]);
  finish(match);
  assert.equal(match.state.outcome, "cleared");
  assert.equal(match.state.creeps.length, 0);
  assert.equal(match.state.gold, 100 - infantry.goldCost + waves[0].bounty + waves[0].endRoundGold);
  assert.equal(match.state.towers[0].hp, infantry.stats.hp);
});

test("a creep fights back while a melee fighter holds the lane", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = started({ waves: [waveOf(1)], startingGold: 100 });
  step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER }]);
  const tower = match.state.towers[0];
  let low = tower.hp;
  for (let i = 0; i < 2_000 && match.state.phase === "combat"; i += 1) {
    step(match);
    low = Math.min(low, tower.hp);
  }
  assert.ok(low < peewee.stats.hp, "the crab never hit the fighter");
  assert.equal(match.state.outcome, "cleared");
});

test("a full wave pays no bounty, and the king survives it", () => {
  const match = started({ waves: [waveOf(waves[0].count)], startingGold: 0 });
  finish(match);
  assert.equal(match.state.outcome, "cleared");
  assert.equal(match.state.gold, waves[0].endRoundGold);
  assert.ok(match.state.kingHp <= king.stats.hp);
  assert.ok(match.state.kingHp > 0);
});

test("a creep walks the corridor to the king's platform and stops paying bounty", () => {
  const match = started({ waves: [waveOf(2)], startingGold: 0 });
  step(match);
  const [walker, other] = match.state.creeps;
  assert.ok(walker && other);
  match.state.holdMs = 0;
  // Just past the mid band, at the top of the corridor.
  walker.x = -3_520;
  walker.y = 2_816;
  walker.waypoint = field.yardPath.length - 1;
  let lowest = walker.y;
  for (let i = 0; i < 2_000 && walker.arena === "yard"; i += 1) {
    step(match);
    lowest = Math.min(lowest, walker.y);
  }
  assert.equal(walker.arena, "king");
  assert.ok(lowest < 0, "the creep walked down the corridor instead of jumping");
  assert.equal(walker.leaked, true);
  assert.ok(
    !match.state.events.some((event) => event.kind === "warp" && event.unit === "creep"),
    "no teleport",
  );

  const gold = match.state.gold;
  walker.hp = 0;
  step(match);
  assert.equal(match.state.gold, gold);
});

test("a lone creep walks from the spawn to the king with no towers", () => {
  const match = started({ waves: [waveOf(1)], startingGold: 0 });
  step(match);
  const creep = match.state.creeps[0];
  assert.ok(creep);
  let ticks = 0;
  while (creep.arena === "yard" && ticks < 4_000) {
    step(match);
    ticks += 1;
  }
  assert.equal(creep.arena, "king");
  assert.ok(ticks > 200, "the corridor takes real time to walk");
});

test("a creep stays on the road and does not hug the wall after leaving spawn", () => {
  const match = started({ waves: [waveOf(1)], startingGold: 0 });
  step(match);
  const creep = match.state.creeps[0];
  assert.ok(creep);
  const roadX = field.spawn.x;
  const roadY = field.yardPath[0]?.y ?? field.spawn.y;
  let maxSpawnDx = 0;
  let maxRoadDy = 0;
  let ticks = 0;
  while (creep.arena === "yard" && ticks < 4_000) {
    step(match);
    ticks += 1;
    if (creep.arena !== "yard") break;
    if (creep.waypoint === 0) {
      maxSpawnDx = Math.max(maxSpawnDx, Math.abs(creep.x - roadX));
    } else if (creep.x < field.gate.minX) {
      maxRoadDy = Math.max(maxRoadDy, Math.abs(creep.y - roadY));
    }
  }
  assert.equal(creep.arena, "king");
  assert.ok(maxSpawnDx < 80, `spawn road drifted by ${maxSpawnDx}`);
  assert.ok(maxRoadDy < 160, `after the mid band the creep left the road by ${maxRoadDy}`);
});

test("fighters warp to the king once the wave is down the corridor", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = started({ waves: [waveOf(2)], startingGold: 100 });
  step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER }]);
  const tower = match.state.towers[0];
  const walker = match.state.creeps[0];
  assert.ok(tower && walker);
  match.state.creeps = [walker];
  walker.x = -3_520;
  walker.y = 500;
  walker.waypoint = field.yardPath.length - 1;
  match.state.tick = 6;
  step(match);
  assert.equal(tower.arena, "king");
  assert.equal(tower.order, "defend");
});

test("fighters warp to the king once the yard is empty", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = started({ waves: [waveOf(2)], startingGold: 100 });
  step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER }]);
  const tower = match.state.towers[0];
  const survivor = match.state.creeps[0];
  assert.ok(tower && survivor);
  match.state.creeps = [survivor];
  survivor.arena = "king";
  survivor.x = field.kingWarp.x;
  survivor.y = field.kingWarp.y;
  survivor.waypoint = 0;
  match.state.tick = 6;
  step(match);
  assert.equal(tower.arena, "king");
  assert.equal(tower.order, "defend");
  assert.ok(
    match.state.events.some((event) => event.kind === "warp" && event.unit === "fighter"),
  );
});

test("creeps at the king hit it and the king shoots back", () => {
  const match = started({ waves: [waveOf(1)], startingGold: 0 });
  step(match);
  const creep = match.state.creeps[0];
  assert.ok(creep);
  match.state.holdMs = 0;
  creep.arena = "king";
  creep.x = field.king.x;
  creep.y = field.king.y + 100;
  step(match);
  assert.ok(match.state.kingHp < king.stats.hp);
  let guard = 0;
  while (match.state.creeps.length > 0 && guard < 100) {
    step(match);
    guard += 1;
  }
  assert.equal(match.state.creeps.length, 0);
  assert.ok(match.state.kingHp > 0);
});

test("pierce still wounds light armor more than fortified armor", () => {
  const infantry = mech.towers.find((tower) => tower.name === "Infantry");
  assert.ok(infantry);
  const fighterId = infantry.fighterId;

  function wound(armorType: "light" | "fortified"): number {
    const creep = {
      id: armorType,
      name: armorType,
      stats: {
        hp: 500,
        armor: 3,
        armorType,
        attackType: "normal" as const,
        damageMin: 1,
        damageMax: 1,
        cooldown: 9,
        range: 1,
        moveSpeed: 0,
        collision: 12,
        acquire: 1,
      },
    };
    const wave: Wave = { ...waves[0], creepId: creep.id, count: 1 };
    const match = started({
      creeps: { [creep.id]: creep },
      waves: [wave],
      startingGold: 100,
    });
    step(match, [{ type: "build", fighterId, ...TOWER }]);
    // Put the target right next to the fighter so only one shot lands.
    const monster = match.state.creeps[0];
    monster.x = match.state.towers[0].x;
    monster.y = match.state.towers[0].y + 50;
    monster.moveSpeed = 0;
    const before = monster.hp;
    step(match);
    return before - monster.hp;
  }

  const light = wound("light");
  const fortified = wound("fortified");
  assert.ok(light > 0);
  assert.ok(light > fortified);
});

test("the next prepare uses the wave table", () => {
  const infantry = mech.towers.find((tower) => tower.name === "Infantry");
  assert.ok(infantry);
  const match = started({ waves: [waveOf(1), waves[1]], startingGold: 100 });
  step(match, [{ type: "build", fighterId: infantry.fighterId, ...TOWER }]);
  finishRound(match);
  assert.equal(match.state.outcome, "playing");
  assert.equal(match.state.phase, "prepare");
  assert.equal(match.state.waveLevel, 2);
  assert.equal(match.state.prepareMs, waves[1].prepareSeconds * 1_000);
  assert.equal(match.state.income, 0);
  assert.equal(match.state.roundGold, waves[1].endRoundGold);
});

test("the start command cuts the opening wait", () => {
  const match = createMatch({ startingGold: 0 });
  assert.equal(match.state.phase, "prepare");
  step(match, [{ type: "start" }]);
  assert.equal(match.state.phase, "combat");
  assert.ok(match.state.creeps.length > 0);
});

test("two identical runs stay identical", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const fighterId = peewee.fighterId;
  function play(): string {
    const match = started({ waves: [waveOf(3)], startingGold: 200 });
    step(match, [{ type: "build", fighterId, ...TOWER }]);
    for (let i = 0; i < 400; i += 1) step(match);
    return JSON.stringify(match.state);
  }
  assert.equal(play(), play());
});

test("a missing creep is rejected before the match starts", () => {
  assert.throws(() => createMatch({ waves: [{ ...waves[0], creepId: "missing" }], creeps: {} }));
});

test("a match starts with lumber on each seat", () => {
  const solo = createMatch();
  assert.equal(solo.state.players.length, 1);
  assert.equal(solo.state.lumber, STARTING_LUMBER);
  assert.equal(solo.state.players[0].lumber, STARTING_LUMBER);
  assert.equal(solo.state.players[0].income, 0);
  assert.equal(solo.state.players[0].pendingSends.length, 0);
  assert.equal(solo.rules.yard, solo.rules.yards[0]);

  const duel = createMatch({ seats: 2, startingLumber: 7 });
  assert.equal(duel.state.players.length, 2);
  assert.equal(duel.state.players[0].lumber, 7);
  assert.equal(duel.state.players[1].lumber, 7);
  assert.equal(duel.state.lumber, 7);
  assert.notEqual(duel.rules.yards[0], duel.rules.yards[1]);
  assert.equal(duel.rules.yard, duel.rules.yards[0]);
});

test("each seat spawns the wave on its own lane", () => {
  const match = started({ seats: 2, waves: [waveOf(3)], startingGold: 0 });
  step(match);
  assert.equal(match.state.creeps.length, 6);
  assert.equal(match.state.creeps.filter((creep) => creep.lane === 0 && !creep.summoned).length, 3);
  assert.equal(match.state.creeps.filter((creep) => creep.lane === 1 && !creep.summoned).length, 3);
});

test("a send spends lumber, raises the sender's income, and spawns on the opponent", () => {
  const militia = sendById["h04O"];
  assert.ok(militia);
  const match = createMatch({
    seats: 2,
    waves: [waveOf(2)],
    startingLumber: militia.lumberCost,
    openingPrepareMs: 5_000,
  });
  const [sent] = step(match, [{ type: "send", summonId: militia.id, player: 0 }]);
  assert.equal(sent.ok, true);
  assert.equal(match.state.players[0].lumber, 0);
  assert.equal(match.state.lumber, 0);
  assert.equal(match.state.players[0].income, militia.income);
  assert.equal(match.state.income, militia.income);
  assert.equal(match.state.players[1].income, 0);
  assert.deepEqual(match.state.players[1].pendingSends, [militia.id]);
  assert.equal(match.state.creeps.length, 0);

  step(match, [{ type: "start" }]);
  const lane0 = match.state.creeps.filter((creep) => creep.lane === 0 && !creep.summoned);
  const lane1 = match.state.creeps.filter((creep) => creep.lane === 1 && !creep.summoned);
  const summons = match.state.creeps.filter((creep) => creep.summoned);
  assert.equal(lane0.length, 2);
  assert.equal(lane1.length, 2);
  assert.equal(summons.length, 1);
  assert.equal(summons[0]?.lane, 1);
  assert.equal(summons[0]?.creepId, militia.id);
  assert.equal(summons[0]?.bounty, 0);
  assert.equal(summons[0]?.hp, militia.stats.hp);
  assert.equal(match.state.players[1].pendingSends.length, 0);

  const gold0 = match.state.players[0].gold;
  const gold1 = match.state.players[1].gold;
  const summon = summons[0];
  assert.ok(summon);
  summon.hp = 0;
  step(match);
  assert.equal(match.state.players[0].gold, gold0);
  assert.equal(match.state.players[1].gold, gold1);
});

test("an east send queues on the west seat and leaves the lumber mirror", () => {
  const militia = sendById["h04O"];
  assert.ok(militia);
  const match = createMatch({ seats: 2, startingLumber: 100 });
  const [sent] = step(match, [{ type: "send", summonId: militia.id, player: 1 }]);
  assert.equal(sent.ok, true);
  assert.equal(match.state.players[1].lumber, 100 - militia.lumberCost);
  assert.equal(match.state.players[1].income, militia.income);
  assert.deepEqual(match.state.players[0].pendingSends, [militia.id]);
  assert.equal(match.state.lumber, 100);
  assert.equal(match.state.income, 0);
});

test("send and king upgrade reject a bad seat, id, opponent, or cost", () => {
  const militia = sendById["h04O"];
  const upgrade = kingUpgradeById["u008"];
  assert.ok(militia && upgrade);
  const solo = createMatch({ startingLumber: militia.lumberCost });
  const [noOpponent] = step(solo, [{ type: "send", summonId: militia.id }]);
  assert.equal(noOpponent.reason, "opponent");
  assert.equal(solo.state.lumber, militia.lumberCost);
  assert.equal(solo.state.income, 0);

  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const [badSeat] = step(solo, [
    { type: "build", fighterId: peewee.fighterId, ...TOWER, player: 1 },
  ]);
  assert.equal(badSeat.reason, "seat");

  const duel = createMatch({ seats: 2, startingLumber: militia.lumberCost - 1 });
  const [unknownSend] = step(duel, [{ type: "send", summonId: "nope", player: 0 }]);
  assert.equal(unknownSend.reason, "unknown");
  const [poorSend] = step(duel, [{ type: "send", summonId: militia.id, player: 0 }]);
  assert.equal(poorSend.reason, "lumber");
  assert.equal(duel.state.players[0].lumber, militia.lumberCost - 1);
  assert.equal(duel.state.players[0].income, 0);
  assert.equal(duel.state.players[1].pendingSends.length, 0);

  const [unknownUpgrade] = step(duel, [{ type: "kingUpgrade", upgradeId: "nope" }]);
  assert.equal(unknownUpgrade.reason, "unknown");
  const [poorUpgrade] = step(duel, [{ type: "kingUpgrade", upgradeId: upgrade.id }]);
  assert.equal(poorUpgrade.reason, "lumber");
  assert.equal(duel.state.income, 0);
});

test("a king upgrade spends lumber, tracks its level, and refunds at max", () => {
  const hp = kingUpgradeById["u008"];
  const attack = kingUpgradeById["u009"];
  const regen = kingUpgradeById["u00A"];
  assert.ok(hp && attack && regen);
  const match = createMatch({
    startingLumber: hp.lumberCost + attack.lumberCost + regen.lumberCost + hp.lumberCost,
  });
  const kingHp = match.state.kingHp;
  const damage = match.rules.king.stats.damageMin;
  const [boughtHp] = step(match, [{ type: "kingUpgrade", upgradeId: hp.id }]);
  assert.equal(boughtHp.ok, true);
  assert.equal(match.state.players[0].kingHpLevel, 1);
  assert.equal(match.state.players[0].kingAttackLevel, 0);
  assert.equal(match.state.players[0].kingRegenLevel, 0);
  assert.equal(match.state.income, hp.income);
  assert.equal(match.state.lumber, attack.lumberCost + regen.lumberCost + hp.lumberCost);
  assert.equal(match.state.kingHp, kingHp);
  assert.equal(match.state.kingMaxHp, kingHp);
  assert.equal(match.rules.king.stats.damageMin, damage);

  const [boughtAttack] = step(match, [{ type: "kingUpgrade", upgradeId: attack.id }]);
  assert.equal(boughtAttack.ok, true);
  assert.equal(match.state.players[0].kingAttackLevel, 1);
  const [boughtRegen] = step(match, [{ type: "kingUpgrade", upgradeId: regen.id }]);
  assert.equal(boughtRegen.ok, true);
  assert.equal(match.state.players[0].kingRegenLevel, 1);
  assert.equal(match.state.income, hp.income + attack.income + regen.income);
  assert.equal(match.state.kingHp, kingHp);

  match.state.players[0].kingHpLevel = hp.maxLevel;
  const lumber = match.state.players[0].lumber;
  const income = match.state.income;
  const [capped] = step(match, [{ type: "kingUpgrade", upgradeId: hp.id }]);
  assert.equal(capped.reason, "max");
  assert.equal(match.state.players[0].kingHpLevel, hp.maxLevel);
  assert.equal(match.state.players[0].lumber, lumber);
  assert.equal(match.state.lumber, lumber);
  assert.equal(match.state.income, income);
  assert.equal(match.state.kingMaxHp, kingHp);
});

test("end of round pays each seat the wave gold plus its own income", () => {
  const militia = sendById["h04O"];
  const attack = kingUpgradeById["u009"];
  assert.ok(militia && attack);
  const match = started({
    seats: 2,
    waves: [waveOf(1), waves[1]],
    startingGold: 0,
    startingLumber: militia.lumberCost + attack.lumberCost,
  });
  const [sent, upgraded] = step(match, [
    { type: "send", summonId: militia.id, player: 0 },
    { type: "kingUpgrade", upgradeId: attack.id, player: 1 },
  ]);
  assert.equal(sent.ok, true);
  assert.equal(upgraded.ok, true);
  assert.equal(match.state.phase, "combat");
  assert.equal(match.state.income, militia.income);
  assert.equal(match.state.players[1].income, attack.income);
  match.state.creeps = [];
  step(match);
  assert.equal(match.state.phase, "prepare");
  assert.equal(match.state.players[0].gold, waves[0].endRoundGold + militia.income);
  assert.equal(match.state.players[1].gold, waves[0].endRoundGold + attack.income);
  assert.equal(match.state.gold, match.state.players[0].gold);
});

test("creep bounty pays the seat whose lane it walked", () => {
  const match = started({ seats: 2, waves: [waveOf(1)], startingGold: 0 });
  step(match);
  const creep = match.state.creeps.find((item) => item.lane === 1);
  assert.ok(creep);
  const gold0 = match.state.players[0].gold;
  const gold1 = match.state.players[1].gold;
  creep.hp = 0;
  step(match);
  assert.equal(match.state.players[1].gold, gold1 + waves[0].bounty);
  assert.equal(match.state.players[0].gold, gold0);
  assert.equal(match.state.gold, gold0);
});

test("each seat spends its own gold and blocks only its own yard", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = createMatch({ seats: 2, startingGold: 100 });
  const [east] = step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER, player: 1 }]);
  assert.equal(east.ok, true);
  assert.equal(match.state.towers[0]?.owner, 1);
  assert.equal(match.state.players[1].gold, 100 - peewee.goldCost);
  assert.equal(match.state.players[0].gold, 100);
  assert.equal(match.state.gold, 100);
  assert.equal(isBlocked(match.rules.yards[1], TOWER.col, TOWER.row), true);
  assert.equal(isBlocked(match.rules.yards[0], TOWER.col, TOWER.row), false);
  const [sold] = step(match, [{ type: "sell", id: east.id ?? 0, player: 0 }]);
  assert.equal(sold.reason, "missing");
  const [west] = step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER, player: 0 }]);
  assert.equal(west.ok, true);
  assert.equal(match.state.players[0].gold, 100 - peewee.goldCost);
  assert.equal(match.state.gold, 100 - peewee.goldCost);
  assert.equal(match.state.towers.filter((tower) => tower.owner === 0).length, 1);
  assert.equal(match.state.towers.filter((tower) => tower.owner === 1).length, 1);
});

test("a fighter keeps a cross-lane creep it is already fighting after the creep leaves acquire", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = started({ seats: 2, waves: [waveOf(1)], startingGold: 1_000 });
  step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER, player: 0 }]);
  const west = match.state.towers[0];
  const foe = match.state.creeps.find((creep) => creep.lane === 1);
  assert.ok(west && foe);
  match.state.creeps = [foe];
  west.targetId = foe.id;
  west.active = true;
  foe.x = west.x;
  foe.y = west.y + peewee.stats.acquire + foe.collision + 80;
  match.state.holdMs = 0;
  step(match);
  assert.equal(west.targetId, foe.id, "cross-lane aggro stayed after the creep left acquire");
});

test("a fighter ignores the other lane, and a leaked creep hurts only its own king", () => {
  const peewee = mech.towers.find((tower) => tower.name === "Peewee");
  assert.ok(peewee);
  const match = started({ seats: 2, waves: [waveOf(1)], startingGold: 100 });
  step(match, [{ type: "build", fighterId: peewee.fighterId, ...TOWER, player: 0 }]);
  const foe = match.state.creeps.find((creep) => creep.lane === 1);
  const tower = match.state.towers[0];
  assert.ok(foe && tower);
  match.state.creeps = [foe];
  foe.x = tower.x;
  foe.y = tower.y + 40;
  const hp = foe.hp;
  step(match);
  assert.equal(foe.hp, hp);
  assert.equal(tower.order, "held");

  match.state.holdMs = 0;
  foe.arena = "king";
  foe.x = field.king.x;
  foe.y = field.king.y + 100;
  const westHp = match.state.players[0].kingHp;
  const eastHp = match.state.players[1].kingHp;
  step(match);
  assert.equal(match.state.players[0].kingHp, westHp);
  assert.ok(match.state.players[1].kingHp < eastHp);
  assert.equal(match.state.kingHp, westHp);
});

test("either king's fall defeats the match", () => {
  const match = started({ seats: 2, waves: [waveOf(1)], startingGold: 0 });
  step(match);
  match.state.players[1].kingHp = 0;
  step(match);
  assert.equal(match.state.outcome, "defeated");
  assert.equal(match.state.players[1].kingHp, 0);
  assert.equal(match.state.kingHp, king.stats.hp);
});
