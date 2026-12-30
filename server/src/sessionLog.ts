/**
 * Disk log for Colyseus match rooms. Same layout the debug observer reads:
 * SESSION_LOG_DIR/sessions/<roomId>/{meta,record,events}.
 * Logging stays off unless SESSION_LOG_DIR is set.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Command, MatchState } from "@legion/sim";

const IDLE_MS = 1500;
const LAST_TICKS = 40;
const LAST_COMMANDS = 80;
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGUSR2"] as const;

const liveLogs = new Set<RoomLog>();
let stopSignalsRegistered = false;

export interface SessionException {
  message: string;
  stack: string;
}

export interface ClientLeaveLog {
  sessionId: string;
  seat?: number;
  phase: string;
  consented: boolean;
  closeCode?: number;
  closeReason?: string;
  errorBeforeClose?: boolean;
  errorMessage?: string;
  errorStack?: string;
  socketErrorMessage?: string;
  socketErrorStack?: string;
}

export interface RoomLog {
  event(payload: Record<string, unknown>): void;
  command(command: Command, seat: number): void;
  lobby(players: { seat: number; name: string }[]): void;
  begin(seats: number): void;
  tickStart(tick: number, commands: readonly Command[]): void;
  tickEnd(state: MatchState, reports: unknown): void;
  exception(error: unknown, state: MatchState | undefined): void;
  touchLive(state: MatchState | undefined, expectTicks: boolean): void;
  leave(info: ClientLeaveLog): void;
  shutdown(cause: string): void;
  end(reason: string): void;
}

export function sessionLogDir(): string | undefined {
  const dir = process.env.SESSION_LOG_DIR;
  return dir && dir.trim() ? dir : undefined;
}

/** Write process stop signals to every live room log. Safe to call more than once. */
export function registerProcessSignalLog(): void {
  if (stopSignalsRegistered) return;
  stopSignalsRegistered = true;
  for (const signal of STOP_SIGNALS) {
    process.on(signal, () => {
      noteProcessSignal(signal);
    });
  }
  process.on("uncaughtException", (error) => {
    noteProcessException(error);
  });
}

export function noteProcessSignal(signal: string): void {
  for (const log of liveLogs) {
    log.event({ kind: "process_signal", signal });
  }
}

export function noteProcessException(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  for (const log of liveLogs) {
    log.event({ kind: "process_exception", message, stack });
  }
}

export function closeStaleSessions(): void {
  const root = sessionLogDir();
  if (!root) return;
  const sessions = join(root, "sessions");
  if (!existsSync(sessions)) return;
  for (const name of readdirSync(sessions)) {
    const dir = join(sessions, name);
    const meta = readJson(join(dir, "meta.json")) as Record<string, unknown> | null;
    if (!meta || meta.live !== true) continue;
    const endedAt = new Date().toISOString();
    writeAtomic(join(dir, "meta.json"), { ...meta, live: false, endedAt, processEnded: true, updatedAt: endedAt });
    const record = (readJson(join(dir, "record.json")) as Record<string, unknown> | null) ?? {};
    writeAtomic(join(dir, "record.json"), {
      ...record,
      live: false,
      processEnded: true,
      ticksStopped: true,
      updatedAt: endedAt,
    });
    appendEvent(dir, { kind: "session_end", reason: "process_restart" });
  }
}

export function openRoomLog(roomId: string): RoomLog | null {
  const root = sessionLogDir();
  if (!root) return null;
  const dir = join(root, "sessions", roomId);
  mkdirSync(dir, { recursive: true });
  const startedAt = new Date().toISOString();
  const meta = {
    sessionId: roomId,
    source: "match",
    live: true,
    startedAt,
    updatedAt: startedAt,
    phase: "lobby",
  };
  writeAtomic(join(dir, "meta.json"), meta);
  writeFileSync(join(dir, "events.jsonl"), "");
  const record = {
    sessionId: roomId,
    source: "match",
    live: true,
    startedAt,
    updatedAt: startedAt,
    lastTickAt: null as number | null,
    msSinceTick: null as number | null,
    ticksStopped: false,
    expectTicks: false,
    unfinishedTick: false,
    processEnded: false,
    tick: 0,
    phase: "lobby",
    waveLevel: 0,
    holdMs: 0,
    outcome: "playing",
    exception: null as SessionException | null,
    lastCommands: [] as { at: string; command: Command; seat?: number }[],
    lastTicks: [] as unknown[],
    units: [] as unknown[],
    state: null as MatchState | null,
  };
  writeAtomic(join(dir, "record.json"), record);
  appendEvent(dir, { kind: "session_start", sessionId: roomId, source: "match", startedAt });

  const save = () => {
    record.updatedAt = new Date().toISOString();
    writeAtomic(join(dir, "record.json"), record);
    writeAtomic(join(dir, "meta.json"), {
      ...meta,
      live: record.live,
      updatedAt: record.updatedAt,
      phase: record.phase,
      tick: record.tick,
    });
  };

  const log: RoomLog = {
    event(payload) {
      appendEvent(dir, payload);
    },
    command(command, seat) {
      const at = new Date().toISOString();
      record.lastCommands = [...record.lastCommands, { at, command, seat }].slice(-LAST_COMMANDS);
      appendEvent(dir, { kind: "command", seat, command });
      save();
    },
    lobby(players) {
      record.phase = "lobby";
      appendEvent(dir, { kind: "lobby", players });
      save();
    },
    begin(seats) {
      record.phase = "prepare";
      record.expectTicks = true;
      appendEvent(dir, { kind: "begin", seats });
      save();
    },
    tickStart(tick, commands) {
      record.unfinishedTick = true;
      appendEvent(dir, { kind: "tick_start", tick, commands });
      save();
    },
    tickEnd(state, reports) {
      const now = Date.now();
      record.unfinishedTick = false;
      record.lastTickAt = now;
      record.msSinceTick = 0;
      record.tick = state.tick;
      record.phase = state.phase;
      record.waveLevel = state.waveLevel;
      record.holdMs = state.holdMs;
      record.outcome = state.outcome;
      record.units = unitSlice(state);
      record.state = state;
      record.lastTicks = [
        ...record.lastTicks,
        {
          tick: state.tick,
          phase: state.phase,
          waveLevel: state.waveLevel,
          holdMs: state.holdMs,
          outcome: state.outcome,
          units: record.units,
          reports,
        },
      ].slice(-LAST_TICKS);
      record.ticksStopped = Boolean(record.exception);
      appendEvent(dir, {
        kind: "tick",
        tick: state.tick,
        phase: state.phase,
        waveLevel: state.waveLevel,
        holdMs: state.holdMs,
        outcome: state.outcome,
        units: record.units,
        events: state.events,
        reports,
      });
      save();
    },
    exception(error, state) {
      const exception = {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? (error.stack ?? "") : "",
      };
      record.exception = exception;
      record.unfinishedTick = false;
      record.ticksStopped = true;
      record.expectTicks = false;
      if (state) {
        record.tick = state.tick;
        record.phase = state.phase;
        record.waveLevel = state.waveLevel;
        record.units = unitSlice(state);
        record.state = state;
      }
      appendEvent(dir, { kind: "exception", message: exception.message, stack: exception.stack, tick: record.tick });
      save();
    },
    touchLive(state, expectTicks) {
      record.expectTicks = expectTicks;
      if (state) {
        record.tick = state.tick;
        record.phase = state.phase;
        record.waveLevel = state.waveLevel;
      }
      const now = Date.now();
      record.msSinceTick = record.lastTickAt ? now - record.lastTickAt : null;
      record.ticksStopped = Boolean(
        record.exception ||
          record.unfinishedTick ||
          (record.expectTicks && record.msSinceTick != null && record.msSinceTick > IDLE_MS),
      );
      save();
    },
    leave(info) {
      const payload: Record<string, unknown> = {
        kind: "client_leave",
        sessionId: info.sessionId,
        phase: info.phase,
        consented: info.consented,
      };
      if (info.seat !== undefined) payload.seat = info.seat;
      if (info.closeCode !== undefined) payload.closeCode = info.closeCode;
      if (info.closeReason !== undefined) payload.closeReason = info.closeReason;
      if (info.errorBeforeClose !== undefined) payload.errorBeforeClose = info.errorBeforeClose;
      if (info.errorMessage !== undefined) payload.errorMessage = info.errorMessage;
      if (info.errorStack !== undefined) payload.errorStack = info.errorStack;
      if (info.socketErrorMessage !== undefined) payload.socketErrorMessage = info.socketErrorMessage;
      if (info.socketErrorStack !== undefined) payload.socketErrorStack = info.socketErrorStack;
      appendEvent(dir, payload);
      save();
    },
    shutdown(cause) {
      appendEvent(dir, { kind: "room_shutdown", cause });
      save();
    },
    end(reason) {
      liveLogs.delete(log);
      record.live = false;
      record.expectTicks = false;
      appendEvent(dir, { kind: "session_end", reason });
      save();
    },
  };
  liveLogs.add(log);
  return log;
}

function unitSlice(state: MatchState) {
  const units = [];
  for (const tower of state.towers) {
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
  for (const creep of state.creeps) {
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

function appendEvent(dir: string, event: Record<string, unknown>): void {
  appendFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ t: new Date().toISOString(), ...event })}\n`);
}

function readJson(path: string): unknown {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function writeAtomic(path: string, value: unknown): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}
