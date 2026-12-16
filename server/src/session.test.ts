import assert from "node:assert/strict";
import test from "node:test";
import { mech, field } from "@legion/content";
import { readIntent } from "./intent.js";
import { MatchSession } from "./session.js";

const peewee = mech.towers.find((tower) => tower.name === "Peewee");

test("build and sell wait for the tick, and a copy of the snapshot stays still", () => {
  assert.ok(peewee);
  const session = new MatchSession({ openingPrepareMs: 60_000, startingGold: 100 });
  const build = readIntent({ type: "build", fighterId: peewee.fighterId, col: 10, row: (2272 - field.arenas.yard.originY) / field.cell + 30 });
  assert.equal(build.kind, "queue");
  if (build.kind !== "queue") return;
  session.push(build.command);
  assert.equal(session.match.state.towers.length, 0);

  const [report] = session.tick();
  assert.equal(report?.ok, true);
  assert.equal(session.match.state.gold, 100 - peewee.goldCost);
  assert.equal(session.match.state.phase, "prepare");
  assert.equal(session.match.state.income, 0);
  assert.equal(session.match.state.lumber, 30);

  const picture = session.snapshot();
  picture.gold = 0;
  picture.towers.push(picture.towers[0]);
  assert.equal(session.match.state.gold, 100 - peewee.goldCost);
  assert.equal(session.match.state.towers.length, 1);

  const sell = readIntent({ type: "sell", id: report?.id });
  assert.equal(sell.kind, "queue");
  if (sell.kind !== "queue") return;
  session.push(sell.command);
  const [sold] = session.tick();
  assert.equal(sold?.ok, true);
  assert.equal(session.match.state.gold, 100 - peewee.goldCost + peewee.value);
  assert.equal(session.match.state.towers.length, 0);
});

test("race queues send and kingUpgrade; broken commands answer immediately", () => {
  assert.deepEqual(readIntent({ type: "race", race: "mech" }), { kind: "now", report: { ok: true } });
  assert.deepEqual(readIntent({ type: "race", race: "elemental" }), {
    kind: "now",
    report: { ok: false, reason: "race" },
  });
  const send = readIntent({ type: "send", summonId: "h04O" }, 0);
  assert.equal(send.kind, "queue");
  if (send.kind === "queue") {
    assert.deepEqual(send.command, { type: "send", summonId: "h04O", player: 0 });
  }
  const legacySend = readIntent({ type: "send", creepId: "h04O" }, 1);
  assert.equal(legacySend.kind, "queue");
  if (legacySend.kind === "queue") {
    assert.deepEqual(legacySend.command, { type: "send", summonId: "h04O", player: 1 });
  }
  const upgrade = readIntent({ type: "kingUpgrade", upgradeId: "u008" }, 0);
  assert.equal(upgrade.kind, "queue");
  assert.equal(readIntent({ type: "build", fighterId: "h001", col: 1.5, row: 2 }).kind, "now");
  assert.equal(readIntent({ type: "send" }).kind, "now");
  assert.equal(readIntent(null).kind, "now");
});

test("1v1 session accepts a send onto the opponent seat", () => {
  const session = new MatchSession({ seats: 2, openingPrepareMs: 60_000, startingGold: 100 });
  session.push({ type: "send", summonId: "h04O", player: 0 });
  const [report] = session.tick();
  assert.equal(report?.ok, true);
  assert.equal(session.match.state.players[0]?.income, 1);
  assert.equal(session.match.state.players[0]?.lumber, 10);
  assert.deepEqual(session.match.state.players[1]?.pendingSends, ["h04O"]);
});
