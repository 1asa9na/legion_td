import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { closeStaleSessions, noteProcessSignal, openRoomLog } from "./sessionLog.js";
import { MatchSession } from "./session.js";

test("room log keeps the full event history and crash record on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "legion-session-log-"));
  process.env.SESSION_LOG_DIR = dir;
  const log = openRoomLog("roomA");
  assert.ok(log);
  log.lobby([{ seat: 0, name: "Host" }]);
  log.begin(1);
  const session = new MatchSession({ openingPrepareMs: 0, seats: 1 });
  session.push({ type: "start" });
  log.command({ type: "start" }, 0);
  log.tickStart(session.match.state.tick, session.pendingCommands());
  const reports = session.tick();
  log.tickEnd(session.snapshot(), reports);
  log.exception(new Error("recorded"), session.snapshot());

  const events = readFileSync(join(dir, "sessions", "roomA", "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { kind: string });
  assert.deepEqual(
    events.map((event) => event.kind),
    ["session_start", "lobby", "begin", "command", "tick_start", "tick", "exception"],
  );

  const record = JSON.parse(readFileSync(join(dir, "sessions", "roomA", "record.json"), "utf8")) as {
    exception: { message: string; stack: string };
    ticksStopped: boolean;
    lastCommands: unknown[];
    units: unknown[];
    phase: string;
  };
  assert.equal(record.exception.message, "recorded");
  assert.ok(record.exception.stack.includes("recorded"));
  assert.equal(record.ticksStopped, true);
  assert.equal(record.lastCommands.length, 1);
  assert.ok(Array.isArray(record.units));

  closeStaleSessions();
  const closed = JSON.parse(readFileSync(join(dir, "sessions", "roomA", "record.json"), "utf8")) as {
    processEnded: boolean;
    live: boolean;
  };
  assert.equal(closed.processEnded, true);
  assert.equal(closed.live, false);
  delete process.env.SESSION_LOG_DIR;
});

test("room log records leave, shutdown and process signal before session_end", () => {
  const dir = mkdtempSync(join(tmpdir(), "legion-session-drop-"));
  process.env.SESSION_LOG_DIR = dir;
  const log = openRoomLog("roomB");
  assert.ok(log);
  noteProcessSignal("SIGTERM");
  log.shutdown("graceful");
  log.leave({
    sessionId: "client-1",
    seat: 0,
    phase: "match",
    consented: true,
    closeCode: 4000,
  });
  log.end("dispose");
  noteProcessSignal("SIGTERM");

  const events = readFileSync(join(dir, "sessions", "roomB", "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { kind: string; signal?: string; closeCode?: number; consented?: boolean });
  assert.deepEqual(
    events.map((event) => event.kind),
    ["session_start", "process_signal", "room_shutdown", "client_leave", "session_end"],
  );
  assert.equal(events[1]?.signal, "SIGTERM");
  assert.equal(events[3]?.consented, true);
  assert.equal(events[3]?.closeCode, 4000);
  delete process.env.SESSION_LOG_DIR;
});
