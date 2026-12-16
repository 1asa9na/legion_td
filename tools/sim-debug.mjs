/**
 * Local HTTP surface over @legion/sim for agent debugging.
 * Listens on 127.0.0.1 only. Ticks do not run by themselves — POST /tick.
 *
 * Start: npm run sim:debug
 */
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const simDist = join(root, "sim", "dist", "index.js");
const { createMatch, step } = existsSync(simDist)
  ? await import(pathToFileURL(simDist).href)
  : await import("@legion/sim");

const HOST = "127.0.0.1";
const PORT = Number(process.env.SIM_DEBUG_PORT || 8787);
const MAX_TICKS = 600;

/** @typedef {import("@legion/sim").Command} Command */
/** @typedef {import("@legion/sim").Match} Match */
/** @typedef {import("@legion/sim").MatchOptions} MatchOptions */
/** @typedef {import("@legion/sim").CommandReport} CommandReport */

/** @type {Match} */
let match = createMatch();
/** @type {Command[]} */
let queued = [];

function snapshot() {
  return structuredClone(match.state);
}

/** @param {unknown} value */
function integer(value) {
  return Number.isInteger(value);
}

/**
 * @param {unknown} body
 * @returns {{ ok: true, command: Command } | { ok: false, reason: "invalid" }}
 */
function readCommand(body) {
  if (!body || typeof body !== "object") return { ok: false, reason: "invalid" };
  const message = /** @type {Record<string, unknown>} */ (body);
  switch (message.type) {
    case "build":
      if (typeof message.fighterId !== "string" || !integer(message.col) || !integer(message.row)) {
        return { ok: false, reason: "invalid" };
      }
      return {
        ok: true,
        command: {
          type: "build",
          fighterId: message.fighterId,
          col: /** @type {number} */ (message.col),
          row: /** @type {number} */ (message.row),
        },
      };
    case "upgrade":
      if (!integer(message.id) || typeof message.fighterId !== "string") {
        return { ok: false, reason: "invalid" };
      }
      return {
        ok: true,
        command: {
          type: "upgrade",
          id: /** @type {number} */ (message.id),
          fighterId: message.fighterId,
        },
      };
    case "sell":
      if (!integer(message.id)) return { ok: false, reason: "invalid" };
      return { ok: true, command: { type: "sell", id: /** @type {number} */ (message.id) } };
    case "start":
      return { ok: true, command: { type: "start" } };
    default:
      return { ok: false, reason: "invalid" };
  }
}

/**
 * @param {import("node:http").IncomingMessage} req
 * @returns {Promise<unknown>}
 */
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

/**
 * @param {import("node:http").ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * @param {unknown} body
 * @returns {MatchOptions}
 */
function resetOptions(body) {
  /** @type {MatchOptions} */
  const options = {};
  if (!body || typeof body !== "object") return options;
  const message = /** @type {Record<string, unknown>} */ (body);
  if (integer(message.openingPrepareMs) && /** @type {number} */ (message.openingPrepareMs) >= 0) {
    options.openingPrepareMs = /** @type {number} */ (message.openingPrepareMs);
  }
  if (integer(message.startingGold) && /** @type {number} */ (message.startingGold) >= 0) {
    options.startingGold = /** @type {number} */ (message.startingGold);
  }
  if (integer(message.startingLumber) && /** @type {number} */ (message.startingLumber) >= 0) {
    options.startingLumber = /** @type {number} */ (message.startingLumber);
  }
  if (message.seats === 1 || message.seats === 2) {
    options.seats = message.seats;
  }
  return options;
}

/**
 * @param {number} n
 * @returns {{ reports: CommandReport[], state: ReturnType<typeof snapshot> }}
 */
function runTicks(n) {
  /** @type {CommandReport[]} */
  let reports = [];
  for (let index = 0; index < n; index += 1) {
    const commands = index === 0 ? queued.splice(0) : [];
    const tickReports = step(match, commands);
    if (index === 0) reports = tickReports;
  }
  return { reports, state: snapshot() };
}

const server = createServer(async (req, res) => {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  const path = url.pathname;

  try {
    if (method === "GET" && path === "/health") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === "GET" && path === "/state") {
      sendJson(res, 200, snapshot());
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
        const value = /** @type {Record<string, unknown>} */ (body).n;
        if (!integer(value) || /** @type {number} */ (value) < 1) {
          sendJson(res, 400, { ok: false, reason: "invalid" });
          return;
        }
        n = Math.min(MAX_TICKS, /** @type {number} */ (value));
      }
      sendJson(res, 200, runTicks(n));
      return;
    }

    if (method === "POST" && path === "/reset") {
      const body = await readBody(req);
      match = createMatch(resetOptions(body));
      queued = [];
      sendJson(res, 200, { state: snapshot() });
      return;
    }

    sendJson(res, 404, { ok: false, reason: "not_found" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "error";
    sendJson(res, 400, { ok: false, reason: "invalid", message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`sim-debug http://${HOST}:${PORT}`);
  console.log("GET /health /state  POST /command /tick /reset");
});
