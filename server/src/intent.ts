import type { Command, CommandFailure, PlayerId } from "@legion/sim";

export type RoomFailure = CommandFailure | "invalid" | "race" | "unsupported";

export interface RoomReport {
  ok: boolean;
  reason?: RoomFailure;
  id?: number;
}

export type Intent =
  | { kind: "queue"; command: Command }
  | { kind: "now"; report: RoomReport };

const invalid: Intent = { kind: "now", report: { ok: false, reason: "invalid" } };

function integer(value: unknown): value is number {
  return Number.isInteger(value);
}

function playerId(value: unknown): value is PlayerId {
  return value === 0 || value === 1;
}

/** Turn a client message into a sim command, or an immediate answer. */
export function readIntent(message: unknown, seat: PlayerId = 0): Intent {
  if (!message || typeof message !== "object") return invalid;
  const body = message as Record<string, unknown>;
  switch (body.type) {
    case "build":
      if (typeof body.fighterId !== "string" || !integer(body.col) || !integer(body.row)) {
        return invalid;
      }
      return {
        kind: "queue",
        command: {
          type: "build",
          fighterId: body.fighterId,
          col: body.col,
          row: body.row,
          player: seat,
        },
      };
    case "upgrade":
      if (!integer(body.id) || typeof body.fighterId !== "string") return invalid;
      return {
        kind: "queue",
        command: { type: "upgrade", id: body.id, fighterId: body.fighterId, player: seat },
      };
    case "sell":
      if (!integer(body.id)) return invalid;
      return { kind: "queue", command: { type: "sell", id: body.id, player: seat } };
    case "start":
      return { kind: "queue", command: { type: "start", player: seat } };
    case "send": {
      const summonId =
        typeof body.summonId === "string"
          ? body.summonId
          : typeof body.creepId === "string"
            ? body.creepId
            : null;
      if (!summonId) return invalid;
      return { kind: "queue", command: { type: "send", summonId, player: seat } };
    }
    case "kingUpgrade":
      if (typeof body.upgradeId !== "string") return invalid;
      return {
        kind: "queue",
        command: { type: "kingUpgrade", upgradeId: body.upgradeId, player: seat },
      };
    case "race":
      if (typeof body.race !== "string") return invalid;
      if (body.race === "mech") return { kind: "now", report: { ok: true } };
      return { kind: "now", report: { ok: false, reason: "race" } };
    default:
      return invalid;
  }
}

export function isPlayerId(value: unknown): value is PlayerId {
  return playerId(value);
}
