/**
 * Browser debug app over @legion/sim. No Telegram, no Colyseus, no bot.
 * Default listen is 127.0.0.1. The container binds 0.0.0.0 so a host
 * publish of 127.0.0.1:8790 can reach it. Open through an SSH tunnel.
 *
 * Start: npm run debug:web
 */
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const uiDir = join(root, "tools", "debug-web");
const simDist = join(root, "sim", "dist", "index.js");
const contentDist = join(root, "content", "dist", "index.js");

const sim = existsSync(simDist)
  ? await import(pathToFileURL(simDist).href)
  : await import("@legion/sim");
const content = existsSync(contentDist)
  ? await import(pathToFileURL(contentDist).href)
  : await import("@legion/content");

const { createMatch, step, TICK_MS } = sim;
const { field, mech, waves } = content;

const HOST = process.env.DEBUG_WEB_BIND === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1";
const PORT = Number(process.env.DEBUG_WEB_PORT || 8790);
const MAX_TICKS = 600;
const STALL_TICKS = 8;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

let match = createMatch();
let queued = [];
let lastTickAt = Date.now();
let unchangedTicks = 0;
let lastPositions = positionKey(match.state);
let lastError = null;

function snapshot() {
  return structuredClone(match.state);
}

function debugSnapshot() {
  return structuredClone(match.debug);
}

function integer(value) {
  return Number.isInteger(value);
}

function seatOf(message) {
  return message.player === 1 ? 1 : message.player === 0 ? 0 : undefined;
}

function readCommand(body) {
  if (!body || typeof body !== "object") return { ok: false, reason: "invalid" };
  const message = body;
  const player = seatOf(message);
  switch (message.type) {
    case "build":
      if (typeof message.fighterId !== "string" || !integer(message.col) || !integer(message.row)) {
        return { ok: false, reason: "invalid" };
      }
      return {
        ok: true,
        command: { type: "build", fighterId: message.fighterId, col: message.col, row: message.row, player },
      };
    case "upgrade":
      if (!integer(message.id) || typeof message.fighterId !== "string") {
        return { ok: false, reason: "invalid" };
      }
      return { ok: true, command: { type: "upgrade", id: message.id, fighterId: message.fighterId, player } };
    case "sell":
      if (!integer(message.id)) return { ok: false, reason: "invalid" };
      return { ok: true, command: { type: "sell", id: message.id, player } };
    case "start":
      return { ok: true, command: { type: "start", player } };
    case "send":
      if (typeof message.summonId !== "string") return { ok: false, reason: "invalid" };
      return { ok: true, command: { type: "send", summonId: message.summonId, player } };
    case "kingUpgrade":
      if (typeof message.upgradeId !== "string") return { ok: false, reason: "invalid" };
      return { ok: true, command: { type: "kingUpgrade", upgradeId: message.upgradeId, player } };
    default:
      return { ok: false, reason: "invalid" };
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function sendFile(res, filePath) {
  const ext = extname(filePath);
  const type = MIME[ext];
  if (!type) {
    sendJson(res, 404, { ok: false, reason: "not_found" });
    return;
  }
  const payload = readFileSync(filePath);
  res.writeHead(200, { "content-type": type, "content-length": payload.length });
  res.end(payload);
}

function resetOptions(body) {
  const options = {};
  if (!body || typeof body !== "object") return options;
  if (integer(body.openingPrepareMs) && body.openingPrepareMs >= 0) {
    options.openingPrepareMs = body.openingPrepareMs;
  }
  if (integer(body.startingGold) && body.startingGold >= 0) options.startingGold = body.startingGold;
  if (integer(body.startingLumber) && body.startingLumber >= 0) {
    options.startingLumber = body.startingLumber;
  }
  if (body.seats === 1 || body.seats === 2) options.seats = body.seats;
  return options;
}

function positionKey(state) {
  const parts = [];
  for (const tower of state.towers) {
    if (tower.fighting && tower.hp > 0) parts.push(`f${tower.id}:${tower.x.toFixed(2)},${tower.y.toFixed(2)}`);
  }
  for (const creep of state.creeps) {
    if (creep.hp > 0) parts.push(`c${creep.id}:${creep.x.toFixed(2)},${creep.y.toFixed(2)}`);
  }
  return parts.join("|");
}

function stallState(state) {
  const now = Date.now();
  const movingExpected =
    state.outcome === "playing" &&
    state.phase === "combat" &&
    state.holdMs <= 0 &&
    (state.creeps.some((creep) => creep.hp > 0 && creep.order !== "attack") ||
      state.towers.some((tower) => tower.fighting && tower.hp > 0 && tower.active && tower.order !== "attack" && tower.order !== "held"));
  return {
    lastTickAt,
    msSinceTick: now - lastTickAt,
    tick: state.tick,
    unchangedTicks,
    positionsFrozen: movingExpected && unchangedTicks >= STALL_TICKS,
    positionsEqualWhileTickAdvances: unchangedTicks > 0,
    ticksIdle: now - lastTickAt > 1500,
    exception: lastError,
    nonFinite: match.debug.nonFinite ?? [],
  };
}

function roomLog(state) {
  return {
    wallTime: new Date().toISOString(),
    tick: state.tick,
    phase: state.phase,
    holdMs: state.holdMs,
    outcome: state.outcome,
    creeps: state.creeps.length,
    fighters: state.towers.filter((tower) => tower.fighting && tower.hp > 0).length,
    exception: lastError,
    nonFinite: match.debug.nonFinite ?? [],
    towerCells: match.debug.towerCells ?? [],
    unchangedTicks,
  };
}

function payload(reports) {
  const state = snapshot();
  return {
    reports: reports ?? [],
    state,
    debug: debugSnapshot(),
    stall: stallState(state),
    room: roomLog(state),
  };
}

function runTicks(n) {
  let reports = [];
  lastError = null;
  for (let index = 0; index < n; index += 1) {
    const before = match.state.tick;
    const commands = index === 0 ? queued.splice(0) : [];
    try {
      const tickReports = step(match, commands);
      if (index === 0) reports = tickReports;
    } catch (error) {
      lastError = {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack ?? "" : "",
      };
      break;
    }
    lastTickAt = Date.now();
    const key = positionKey(match.state);
    if (match.state.tick !== before && key === lastPositions) unchangedTicks += 1;
    else unchangedTicks = 0;
    lastPositions = key;
  }
  return payload(reports);
}

function roots() {
  const upgraded = new Set(mech.towers.flatMap((tower) => tower.upgradesTo));
  return mech.towers
    .filter((tower) => !upgraded.has(tower.fighterId))
    .map((tower) => ({
      fighterId: tower.fighterId,
      name: tower.name,
      goldCost: tower.goldCost,
    }));
}

function fieldPayload() {
  return {
    cell: field.cell,
    footprint: field.footprint,
    spawn: field.spawn,
    yardPath: field.yardPath,
    gate: field.gate,
    roadCenterX: -5696,
    leftRoadRightX: -5120,
    king: field.king,
    kingDefend: field.kingDefend,
    buildArea: field.buildArea,
    yard: {
      originX: field.arenas.yard.originX,
      originY: field.arenas.yard.originY,
      cols: field.arenas.yard.cols,
      rows: field.arenas.yard.rows,
      walkable: field.arenas.yard.walkable,
      buildable: field.arenas.yard.buildable,
    },
    kingArena: {
      originX: field.arenas.king.originX,
      originY: field.arenas.king.originY,
      cols: field.arenas.king.cols,
      rows: field.arenas.king.rows,
      walkable: field.arenas.king.walkable,
    },
    waves: waves.map((wave) => ({ level: wave.level, creepId: wave.creepId, count: wave.count })),
    towers: roots(),
    tickMs: TICK_MS,
  };
}

const server = createServer(async (req, res) => {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  const path = url.pathname;

  try {
    if (method === "GET" && (path === "/" || path === "/index.html")) {
      sendFile(res, join(uiDir, "index.html"));
      return;
    }
    if (method === "GET" && (path === "/app.js" || path === "/styles.css")) {
      sendFile(res, join(uiDir, path.slice(1)));
      return;
    }

    if (method === "GET" && path === "/health") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === "GET" && path === "/field") {
      sendJson(res, 200, fieldPayload());
      return;
    }

    if (method === "GET" && path === "/state") {
      sendJson(res, 200, payload());
      return;
    }

    if (method === "POST" && path === "/command") {
      const body = await readBody(req);
      const parsed = readCommand(body);
      if (!parsed.ok) {
        sendJson(res, 400, { ok: false, reason: "invalid" });
        return;
      }
      queued.push(parsed.command);
      sendJson(res, 200, { queued: true });
      return;
    }

    if (method === "POST" && path === "/tick") {
      const body = await readBody(req);
      let n = 1;
      if (body && typeof body === "object" && "n" in body) {
        if (!integer(body.n) || body.n < 1) {
          sendJson(res, 400, { ok: false, reason: "invalid" });
          return;
        }
        n = Math.min(MAX_TICKS, body.n);
      }
      sendJson(res, 200, runTicks(n));
      return;
    }

    if (method === "POST" && path === "/reset") {
      const body = await readBody(req);
      match = createMatch(resetOptions(body));
      queued = [];
      lastTickAt = Date.now();
      unchangedTicks = 0;
      lastPositions = positionKey(match.state);
      lastError = null;
      sendJson(res, 200, payload());
      return;
    }

    sendJson(res, 404, { ok: false, reason: "not_found" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "error";
    sendJson(res, 400, { ok: false, reason: "invalid", message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`debug-web http://${HOST}:${PORT}`);
  console.log("UI /  GET /health /state /field  POST /command /tick /reset");
});
