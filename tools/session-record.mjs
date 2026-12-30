/**
 * Append-only session log and crash/hang record on disk.
 * Used by the browser debug app. Game rooms write the same layout from TypeScript.
 *
 * Layout:
 *   <dir>/live/                 current debug match
 *   <dir>/sessions/<id>/        archived debug sessions
 *   each session: meta.json, events.jsonl, record.json
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const ID_OK = /^[A-Za-z0-9._-]+$/;
const LAST_TICKS = 40;
const LAST_COMMANDS = 80;
const IDLE_MS = 1500;

export function isSessionId(value) {
  return typeof value === "string" && ID_OK.test(value);
}

export function unitSlice(state) {
  const units = [];
  for (const tower of state.towers ?? []) {
    units.push({
      id: tower.id,
      kind: "fighter",
      type: tower.fighterId,
      owner: tower.owner,
      x: tower.x,
      y: tower.y,
      order: tower.order,
      targetId: tower.targetId ?? null,
      hp: tower.hp,
      arena: tower.arena,
      fighting: tower.fighting,
    });
  }
  for (const creep of state.creeps ?? []) {
    units.push({
      id: creep.id,
      kind: "creep",
      type: creep.creepId,
      lane: creep.lane,
      x: creep.x,
      y: creep.y,
      order: creep.order,
      targetId: creep.targetId ?? null,
      hp: creep.hp,
      arena: creep.arena,
      waypoint: creep.waypoint,
    });
  }
  return units;
}

export function openStore(dir) {
  mkdirSync(join(dir, "sessions"), { recursive: true });
  mkdirSync(join(dir, "live"), { recursive: true });
  return { dir, liveDir: join(dir, "live"), sessionsDir: join(dir, "sessions") };
}

export function archiveLiveIfPresent(store) {
  const metaPath = join(store.liveDir, "meta.json");
  if (!existsSync(metaPath)) {
    clearDir(store.liveDir);
    mkdirSync(store.liveDir, { recursive: true });
    return null;
  }
  const meta = readJson(metaPath) ?? {};
  const id = isSessionId(meta.sessionId) ? meta.sessionId : `debug-${Date.now()}`;
  const dest = uniqueDir(store.sessionsDir, id);
  renameSync(store.liveDir, dest);
  mkdirSync(store.liveDir, { recursive: true });
  const archived = readJson(join(dest, "meta.json")) ?? {};
  archived.live = false;
  archived.archivedAt = new Date().toISOString();
  if (!archived.endedAt) archived.endedAt = archived.archivedAt;
  writeAtomic(join(dest, "meta.json"), archived);
  const record = readJson(join(dest, "record.json"));
  if (record) {
    record.live = false;
    record.processEnded = true;
    if (record.expectTicks) record.ticksStopped = true;
    writeAtomic(join(dest, "record.json"), record);
  }
  return dest;
}

export function startLiveSession(store, extra = {}) {
  mkdirSync(store.liveDir, { recursive: true });
  const sessionId = extra.sessionId ?? `debug-${Date.now()}`;
  const startedAt = new Date().toISOString();
  const meta = {
    sessionId,
    source: "debug",
    live: true,
    startedAt,
    updatedAt: startedAt,
    ...extra,
    sessionId,
  };
  writeAtomic(join(store.liveDir, "meta.json"), meta);
  writeFileSync(join(store.liveDir, "events.jsonl"), "");
  const record = emptyRecord(meta);
  writeAtomic(join(store.liveDir, "record.json"), record);
  appendEvent(store.liveDir, {
    kind: "session_start",
    sessionId,
    source: "debug",
    startedAt,
  });
  return { sessionId, dir: store.liveDir, meta, record };
}

export function appendEvent(sessionDir, event) {
  const line = JSON.stringify({ t: new Date().toISOString(), ...event });
  appendFileSync(join(sessionDir, "events.jsonl"), `${line}\n`);
}

export function writeMeta(sessionDir, patch) {
  const meta = { ...(readJson(join(sessionDir, "meta.json")) ?? {}), ...patch, updatedAt: new Date().toISOString() };
  writeAtomic(join(sessionDir, "meta.json"), meta);
  return meta;
}

export function writeRecord(sessionDir, record) {
  writeAtomic(join(sessionDir, "record.json"), record);
}

export function readSessionDir(sessionDir) {
  if (!existsSync(join(sessionDir, "meta.json"))) return null;
  return {
    meta: readJson(join(sessionDir, "meta.json")),
    record: readJson(join(sessionDir, "record.json")),
    events: readEvents(join(sessionDir, "events.jsonl")),
  };
}

export function listStoreSessions(store, source) {
  const items = [];
  const live = readSessionDir(store.liveDir);
  if (live?.meta) items.push(summaryOf(live, source, true));
  if (existsSync(store.sessionsDir)) {
    for (const name of readdirSync(store.sessionsDir)) {
      if (!isSessionId(name)) continue;
      const session = readSessionDir(join(store.sessionsDir, name));
      if (session?.meta) items.push(summaryOf(session, source, false));
    }
  }
  return items;
}

export function readStoreSession(store, id) {
  if (!isSessionId(id)) return null;
  const live = readSessionDir(store.liveDir);
  if (live?.meta?.sessionId === id) return live;
  const archived = readSessionDir(join(store.sessionsDir, id));
  if (archived) return archived;
  return null;
}

export function listMatchSessions(root) {
  if (!root || !existsSync(join(root, "sessions"))) return [];
  const items = [];
  for (const name of readdirSync(join(root, "sessions"))) {
    if (!isSessionId(name)) continue;
    const session = readSessionDir(join(root, "sessions", name));
    if (session?.meta) items.push(summaryOf(session, "match", Boolean(session.meta.live)));
  }
  return items;
}

export function readMatchSession(root, id) {
  if (!root || !isSessionId(id)) return null;
  return readSessionDir(join(root, "sessions", id));
}

export function emptyRecord(meta) {
  return {
    sessionId: meta.sessionId,
    source: meta.source ?? "debug",
    live: true,
    startedAt: meta.startedAt,
    updatedAt: meta.startedAt,
    lastTickAt: null,
    msSinceTick: null,
    ticksStopped: false,
    expectTicks: false,
    unfinishedTick: false,
    processEnded: false,
    tick: 0,
    phase: "prepare",
    waveLevel: 1,
    holdMs: 0,
    outcome: "playing",
    exception: null,
    lastCommands: [],
    lastTicks: [],
    units: [],
    state: null,
  };
}

export function noteTick(record, { state, commands, reports, exception, unfinishedTick, lastTickAt, expectTicks }) {
  const now = Date.now();
  record.updatedAt = new Date().toISOString();
  record.tick = state?.tick ?? record.tick;
  record.phase = state?.phase ?? record.phase;
  record.waveLevel = state?.waveLevel ?? record.waveLevel;
  record.holdMs = state?.holdMs ?? record.holdMs;
  record.outcome = state?.outcome ?? record.outcome;
  record.unfinishedTick = Boolean(unfinishedTick);
  record.expectTicks = Boolean(expectTicks);
  if (exception) record.exception = exception;
  if (lastTickAt) record.lastTickAt = lastTickAt;
  record.msSinceTick = record.lastTickAt ? now - record.lastTickAt : null;
  record.ticksStopped = Boolean(
    record.exception ||
      record.unfinishedTick ||
      (record.expectTicks && record.msSinceTick != null && record.msSinceTick > IDLE_MS),
  );
  if (commands?.length) {
    record.lastCommands = [...record.lastCommands, ...commands.map((command) => ({ at: record.updatedAt, command }))].slice(
      -LAST_COMMANDS,
    );
  }
  if (state && !unfinishedTick) {
    const units = unitSlice(state);
    record.units = units;
    record.state = state;
    record.lastTicks = [
      ...record.lastTicks,
      {
        tick: state.tick,
        phase: state.phase,
        waveLevel: state.waveLevel,
        holdMs: state.holdMs,
        outcome: state.outcome,
        units,
        reports: reports ?? [],
      },
    ].slice(-LAST_TICKS);
  }
  return record;
}

export function refreshIdle(record) {
  if (!record) return record;
  const now = Date.now();
  record.msSinceTick = record.lastTickAt ? now - record.lastTickAt : null;
  record.ticksStopped = Boolean(
    record.exception ||
      record.unfinishedTick ||
      record.processEnded ||
      (record.expectTicks && record.live !== false && record.msSinceTick != null && record.msSinceTick > IDLE_MS),
  );
  return record;
}

function summaryOf(session, source, live) {
  const record = refreshIdle({ ...(session.record ?? emptyRecord(session.meta)), live });
  return {
    id: session.meta.sessionId,
    source: session.meta.source ?? source,
    live,
    startedAt: session.meta.startedAt,
    updatedAt: session.meta.updatedAt,
    tick: record.tick,
    phase: record.phase,
    waveLevel: record.waveLevel,
    outcome: record.outcome,
    ticksStopped: record.ticksStopped,
    exception: record.exception,
    eventCount: session.events.length,
  };
}

function readEvents(path) {
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, "utf8");
  const events = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      events.push({ kind: "corrupt", line });
    }
  }
  return events;
}

function readJson(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function writeAtomic(path, value) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

function uniqueDir(parent, id) {
  let dest = join(parent, id);
  let n = 1;
  while (existsSync(dest)) {
    dest = join(parent, `${id}-${n}`);
    n += 1;
  }
  return dest;
}

function clearDir(dir) {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}
