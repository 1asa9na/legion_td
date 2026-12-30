import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "colyseus.js";
import { matchMaker } from "colyseus";
import { createGameServer } from "./game.js";

const BOT_TOKEN = "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");

interface LoggedEvent {
  kind: string;
  consented?: boolean;
  closeCode?: number;
  closeReason?: string;
  errorBeforeClose?: boolean;
  errorMessage?: string;
  errorStack?: string;
  socketErrorMessage?: string;
  socketErrorStack?: string;
  sessionId?: string;
  seat?: number;
  phase?: string;
  signal?: string;
  cause?: string;
  reason?: string;
}

function sign(fields: Record<string, string>): string {
  const pairs = Object.entries(fields).sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  const dataCheckString = pairs.map(([key, value]) => `${key}=${value}`).join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  return new URLSearchParams([...pairs, ["hash", hash]]).toString();
}

function freshInitData(id: number): string {
  return sign({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: "Klemens", username: "klemens" }),
  });
}

function readEvents(dir: string, roomId: string): LoggedEvent[] {
  const path = join(dir, "sessions", roomId, "events.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LoggedEvent);
}

async function waitFor(ready: () => boolean, timeout = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timeout waiting for session log");
}

test("consented leave writes client_leave then session_end dispose", async () => {
  await withLoggedServer(async (endpoint, dir) => {
    const host = await new Client(endpoint).create("match", { initData: freshInitData(42) });
    const roomId = host.roomId;
    host.send("begin");
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "begin"));
    await host.leave();
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "session_end"));
    const events = readEvents(dir, roomId);
    const leave = events.find((event) => event.kind === "client_leave");
    assert.ok(leave);
    assert.equal(leave.consented, true);
    assert.equal(leave.closeCode, 4000);
    assert.equal(leave.seat, 0);
    assert.equal(events.at(-1)?.kind, "session_end");
    assert.equal(events.at(-1)?.reason, "dispose");
    assert.ok(events.findIndex((event) => event.kind === "client_leave") < events.findIndex((event) => event.kind === "session_end"));
  });
});

test("dropped websocket writes consented false and a close code", async () => {
  await withLoggedServer(async (endpoint, dir) => {
    const host = await new Client(endpoint).create("match", { initData: freshInitData(42) });
    const roomId = host.roomId;
    host.send("begin");
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "begin"));
    await host.leave(false);
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "session_end"));
    const leave = readEvents(dir, roomId).find((event) => event.kind === "client_leave");
    assert.ok(leave);
    assert.equal(leave.consented, false);
    assert.equal(typeof leave.closeCode, "number");
    assert.notEqual(leave.closeCode, 4000);
    assert.equal(typeof leave.closeReason, "string");
    assert.equal(leave.errorBeforeClose, false);
  });
});

test("dropped socket writes the close error text into the session log", async () => {
  await withLoggedServer(async (endpoint, dir) => {
    const host = await new Client(endpoint).create("match", { initData: freshInitData(42) });
    const roomId = host.roomId;
    host.send("begin");
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "begin"));
    const room = matchMaker.getLocalRoomById(roomId);
    const serverSocket = (room.clients[0]?.ref as { _socket?: { destroy(error?: Error): void } })._socket;
    assert.ok(serverSocket);
    serverSocket.destroy(new Error("dropped socket"));
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "client_leave"));
    const leave = readEvents(dir, roomId).find((event) => event.kind === "client_leave");
    assert.ok(leave);
    assert.equal(leave.consented, false);
    assert.equal(typeof leave.closeCode, "number");
    assert.equal(typeof leave.closeReason, "string");
    assert.equal(leave.errorBeforeClose, true);
    assert.equal(leave.socketErrorMessage, "dropped socket");
    assert.equal(typeof leave.socketErrorStack, "string");
    assert.ok(leave.socketErrorStack?.includes("dropped socket"));
    assert.equal(leave.sessionId, host.sessionId);
    assert.equal(leave.seat, 0);
    assert.equal(leave.phase, "match");
  });
});

test("guest leave during a 1v1 does not end the session", async () => {
  await withLoggedServer(async (endpoint, dir) => {
    const client = new Client(endpoint);
    const host = await client.create("match", { initData: freshInitData(42) });
    const guest = await client.joinById(host.roomId, { initData: freshInitData(43) });
    const roomId = host.roomId;
    host.send("begin");
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "begin"));
    await guest.leave();
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "client_leave"));
    const events = readEvents(dir, roomId);
    assert.equal(events.some((event) => event.kind === "session_end"), false);
    const leave = events.find((event) => event.kind === "client_leave");
    assert.equal(leave?.consented, true);
    assert.equal(leave?.seat, 1);
    await host.leave();
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "session_end"));
  });
});

test("graceful shutdown writes room_shutdown and leave before dispose", async () => {
  const dir = mkdtempSync(join(tmpdir(), "legion-session-shutdown-"));
  const previousLog = process.env.SESSION_LOG_DIR;
  const previousToken = process.env.BOT_TOKEN;
  process.env.SESSION_LOG_DIR = dir;
  process.env.BOT_TOKEN = BOT_TOKEN;
  const { httpServer, gameServer } = createGameServer(false);
  try {
    await gameServer.listen(0);
    const address = httpServer.address();
    assert.ok(address && typeof address !== "string");
    const host = await new Client(`http://127.0.0.1:${address.port}`).create("match", { initData: freshInitData(42) });
    const roomId = host.roomId;
    host.send("begin");
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "begin"));
    await gameServer.gracefullyShutdown(false);
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "session_end"));
    const kinds = readEvents(dir, roomId).map((event) => event.kind);
    assert.ok(kinds.includes("room_shutdown"));
    assert.ok(kinds.includes("client_leave"));
    assert.ok(kinds.indexOf("room_shutdown") < kinds.indexOf("client_leave"));
    assert.ok(kinds.indexOf("client_leave") < kinds.indexOf("session_end"));
    assert.equal(readEvents(dir, roomId).find((event) => event.kind === "room_shutdown")?.cause, "graceful");
  } finally {
    if (previousLog === undefined) delete process.env.SESSION_LOG_DIR;
    else process.env.SESSION_LOG_DIR = previousLog;
    if (previousToken === undefined) delete process.env.BOT_TOKEN;
    else process.env.BOT_TOKEN = previousToken;
  }
});

test("SIGTERM writes process_signal and room_shutdown before session_end", async () => {
  const dir = mkdtempSync(join(tmpdir(), "legion-session-sigterm-"));
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { createGameServer } from ${JSON.stringify(join(repoRoot, "server/dist/game.js"))};
       const { httpServer, gameServer } = createGameServer(true);
       await gameServer.listen(0);
       const address = httpServer.address();
       console.log("ready " + address.port);`,
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, BOT_TOKEN, SESSION_LOG_DIR: dir },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    const port = await waitForReady(child);
    const host = await new Client(`http://127.0.0.1:${port}`).create("match", { initData: freshInitData(42) });
    const roomId = host.roomId;
    host.send("begin");
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "begin"));
    child.kill("SIGTERM");
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "session_end"), 5000);
    const events = readEvents(dir, roomId);
    const kinds = events.map((event) => event.kind);
    assert.ok(kinds.includes("process_signal"));
    assert.equal(events.find((event) => event.kind === "process_signal")?.signal, "SIGTERM");
    assert.ok(kinds.includes("room_shutdown"));
    assert.ok(kinds.indexOf("process_signal") < kinds.indexOf("room_shutdown"));
    assert.ok(kinds.indexOf("room_shutdown") < kinds.indexOf("session_end"));
    await waitForExit(child);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
});

test("debug observer history includes the new match leave events", async () => {
  await withLoggedServer(async (endpoint, dir) => {
    const host = await new Client(endpoint).create("match", { initData: freshInitData(42) });
    const roomId = host.roomId;
    host.send("begin");
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "begin"));
    await host.leave();
    await waitFor(() => readEvents(dir, roomId).some((event) => event.kind === "session_end"));

    const debugPort = await freePort();
    const debug = spawn(process.execPath, [join(repoRoot, "tools/debug-web.mjs")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        SESSION_LOG_DIR: dir,
        DEBUG_WEB_LOG_DIR: mkdtempSync(join(tmpdir(), "legion-debug-log-")),
        DEBUG_WEB_PORT: String(debugPort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      await waitForDebug(debug, debugPort);
      const response = await fetch(`http://127.0.0.1:${debugPort}/sessions/${roomId}`);
      assert.equal(response.status, 200);
      const body = (await response.json()) as { events: LoggedEvent[] };
      const kinds = body.events.map((event) => event.kind);
      assert.ok(kinds.includes("client_leave"));
      assert.ok(kinds.includes("session_end"));
      const leave = body.events.find((event) => event.kind === "client_leave");
      assert.equal(leave?.consented, true);
      assert.equal(leave?.closeCode, 4000);
    } finally {
      debug.kill("SIGTERM");
      await waitForExit(debug);
    }
  });
});

async function withLoggedServer(run: (endpoint: string, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "legion-session-drop-"));
  const previousLog = process.env.SESSION_LOG_DIR;
  const previousToken = process.env.BOT_TOKEN;
  process.env.SESSION_LOG_DIR = dir;
  process.env.BOT_TOKEN = BOT_TOKEN;
  const { httpServer, gameServer } = createGameServer(false);
  try {
    await gameServer.listen(0);
    const address = httpServer.address();
    assert.ok(address && typeof address !== "string");
    await run(`http://127.0.0.1:${address.port}`, dir);
  } finally {
    if (previousLog === undefined) delete process.env.SESSION_LOG_DIR;
    else process.env.SESSION_LOG_DIR = previousLog;
    if (previousToken === undefined) delete process.env.BOT_TOKEN;
    else process.env.BOT_TOKEN = previousToken;
    await gameServer.gracefullyShutdown(false);
  }
}

function waitForReady(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    const timer = setTimeout(() => reject(new Error(`server did not start: ${stdout}`)), 5000);
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
      const match = stdout.match(/ready (\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited before ready: ${code} ${stdout}`));
    });
  });
}

function waitForDebug(child: ChildProcess, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      void fetch(`http://127.0.0.1:${port}/health`)
        .then((response) => {
          if (response.ok) {
            clearInterval(timer);
            resolve();
          }
        })
        .catch(() => undefined);
      if (Date.now() - start > 5000) {
        clearInterval(timer);
        reject(new Error("debug-web did not start"));
      }
    }, 50);
    child.on("exit", (code) => {
      clearInterval(timer);
      reject(new Error(`debug-web exited: ${code}`));
    });
  });
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once("exit", () => resolve()));
}

async function freePort(): Promise<number> {
  const { createServer } = await import("node:net");
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("no port"));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}
