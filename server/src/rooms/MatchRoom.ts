import { ClientState, ErrorCode, Room, ServerError, type AuthContext, type Client } from "colyseus";
import { TICK_MS, type CommandReport, type PlayerId } from "@legion/sim";
import { verifyInitData, type TelegramPlayer } from "../initData.js";
import { readIntent } from "../intent.js";
import { MatchSession } from "../session.js";

interface JoinOptions {
  initData?: unknown;
}

interface SeatClient {
  client: Client;
  seat: PlayerId;
}

/**
 * 1v1 match: two Telegram seats, shared tick, Mech only.
 * Seat 0 joins first; seat 1 is the opponent. Commands are stamped with the seat.
 */
export class MatchRoom extends Room {
  private session = new MatchSession({ seats: 2 });
  private waiters: Client[] = [];
  private seats = new Map<string, PlayerId>();

  static override async onAuth(
    _token: string,
    options: JoinOptions,
    _context: AuthContext,
  ): Promise<TelegramPlayer> {
    const botToken = process.env.BOT_TOKEN;
    if (!botToken || typeof options?.initData !== "string") {
      throw new ServerError(ErrorCode.AUTH_FAILED, "auth");
    }
    const player = verifyInitData(options.initData, botToken, Date.now());
    if (!player) throw new ServerError(ErrorCode.AUTH_FAILED, "auth");
    return player;
  }

  override onCreate(): void {
    this.maxClients = 2;
    this.onMessage("command", (client, message: unknown) => {
      const seat = this.seats.get(client.sessionId);
      if (seat === undefined) {
        client.send("report", { ok: false, reason: "seat" });
        return;
      }
      const intent = readIntent(message, seat);
      if (intent.kind === "now") {
        client.send("report", intent.report);
        return;
      }
      this.waiters.push(client);
      this.session.push(intent.command);
    });
    this.setSimulationInterval(() => this.tick(), TICK_MS);
  }

  override onJoin(client: Client): void {
    const seat = this.nextSeat();
    if (seat === undefined) {
      client.leave();
      return;
    }
    this.seats.set(client.sessionId, seat);
    client.send("seat", { seat, seats: 2 });
    client.send("state", this.session.snapshot());
  }

  override onLeave(client: Client): void {
    this.seats.delete(client.sessionId);
  }

  private nextSeat(): PlayerId | undefined {
    const taken = new Set(this.seats.values());
    if (!taken.has(0)) return 0;
    if (!taken.has(1)) return 1;
    return undefined;
  }

  private tick(): void {
    const waiters = this.waiters;
    this.waiters = [];
    const reports = this.session.tick();
    for (let index = 0; index < waiters.length; index += 1) {
      sendReport(waiters[index], reports[index]);
    }
    this.broadcast("state", this.session.snapshot());
  }
}

function sendReport(client: Client | undefined, report: CommandReport | undefined): void {
  if (!client || !report || client.state !== ClientState.JOINED) return;
  client.send("report", report);
}
