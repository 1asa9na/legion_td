import { ClientState, ErrorCode, Protocol, Room, ServerError, type AuthContext, type Client } from "colyseus";
import { TICK_MS, type CommandReport, type PlayerId } from "@legion/sim";
import { verifyInitData, type TelegramPlayer } from "../initData.js";
import { readIntent } from "../intent.js";
import { MatchSession } from "../session.js";
import { openRoomLog, type RoomLog } from "../sessionLog.js";
import { botUsername } from "../telegram.js";

interface JoinOptions {
  initData?: unknown;
}

type Phase = "lobby" | "match";

interface LobbyPayload {
  code: string;
  hostSeat: PlayerId;
  players: { seat: PlayerId; name: string }[];
  invite?: string;
}

/**
 * Match room: lobby until the host begins, then a shared tick.
 * First joiner is host. Seat 0 / 1 are lobby slots; on begin they are renumbered
 * 0..N-1 in join order. Commands are stamped with the match seat.
 */
export class MatchRoom extends Room {
  private phase: Phase = "lobby";
  private session: MatchSession | undefined;
  private waiters: Client[] = [];
  private seats = new Map<string, PlayerId>();
  private names = new Map<string, string>();
  private joinOrder: string[] = [];
  private hostSessionId: string | undefined;
  private starting = false;
  private log: RoomLog | null = null;
  private crashed = false;
  private closes = new Map<string, SocketCloseLog>();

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

  override async onCreate(): Promise<void> {
    this.maxClients = 2;
    // Keep the lobby off join/joinOrCreate. Guests enter with joinById(roomId).
    await this.setPrivate(true);
    this.log = openRoomLog(this.roomId);
    this.onMessage("begin", (client) => {
      void this.begin(client);
    });
    this.onMessage("command", (client, message: unknown) => {
      if (this.phase !== "match" || !this.session) {
        client.send("report", { ok: false, reason: "invalid" });
        return;
      }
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
      this.log?.command(intent.command, seat);
    });
  }

  override onBeforeShutdown(): void {
    this.log?.shutdown("graceful");
    super.onBeforeShutdown();
  }

  override onDispose(): void {
    this.log?.end("dispose");
  }

  override onJoin(client: Client, _options?: unknown, auth?: TelegramPlayer): void {
    this.watchClose(client);
    if (this.phase !== "lobby" || this.starting) {
      client.leave();
      return;
    }
    const seat = this.nextSeat();
    if (seat === undefined) {
      client.leave();
      return;
    }
    this.seats.set(client.sessionId, seat);
    this.names.set(client.sessionId, displayName(auth ?? (client.auth as TelegramPlayer | undefined)));
    this.joinOrder.push(client.sessionId);
    if (this.hostSessionId === undefined) this.hostSessionId = client.sessionId;
    this.broadcastLobby();
  }

  override onLeave(client: Client, consented?: boolean): void {
    this.logLeave(client, consented === true);
    if (this.phase === "lobby") {
      this.dropLobbySeat(client.sessionId);
      if (this.seats.size > 0) this.broadcastLobby();
      return;
    }
    this.seats.delete(client.sessionId);
  }

  private async begin(client: Client): Promise<void> {
    if (
      this.phase !== "lobby" ||
      this.starting ||
      client.sessionId !== this.hostSessionId ||
      this.seats.size < 1
    ) {
      client.send("report", { ok: false, reason: "invalid" });
      return;
    }
    this.starting = true;
    await this.lock();
    if (this.seats.size < 1) {
      this.starting = false;
      return;
    }
    this.renumberSeats();
    const seats = this.seats.size;
    if (seats !== 1 && seats !== 2) {
      this.starting = false;
      client.send("report", { ok: false, reason: "invalid" });
      return;
    }
    this.phase = "match";
    this.session = new MatchSession({ seats });
    this.log?.begin(seats);
    this.setSimulationInterval(() => this.tick(), TICK_MS);
    for (const sessionId of this.joinOrder) {
      const seated = this.clients.find((item) => item.sessionId === sessionId);
      const seat = this.seats.get(sessionId);
      if (!seated || seat === undefined) continue;
      seated.send("seat", { seat, seats });
    }
    this.broadcast("state", this.session.snapshot());
  }

  private watchClose(client: Client): void {
    const ref = client.ref as WsSocketRef;
    const close: SocketCloseLog = { errorBeforeClose: false };
    this.closes.set(client.sessionId, close);
    if (typeof ref.on === "function") {
      ref.on("error", (error: unknown) => {
        if (close.closed) return;
        close.errorBeforeClose = true;
        const text = errorText(error);
        if (close.errorMessage === undefined) {
          close.errorMessage = text.message;
          if (text.stack !== undefined) close.errorStack = text.stack;
        }
      });
    }
    // ws does not re-emit the underlying net/tls socket "error" on the WebSocket.
    const socket = ref._socket;
    if (socket && typeof socket.on === "function") {
      socket.on("error", (error: unknown) => {
        if (close.closed) return;
        close.errorBeforeClose = true;
        const text = errorText(error);
        if (close.socketErrorMessage === undefined) {
          close.socketErrorMessage = text.message;
          if (text.stack !== undefined) close.socketErrorStack = text.stack;
        }
      });
    }
    if (typeof ref.once !== "function") return;
    ref.once("close", (...args: unknown[]) => {
      close.closed = true;
      close.code = typeof args[0] === "number" ? args[0] : undefined;
      close.reason = closeReason(args[1]);
    });
  }

  private logLeave(client: Client, consented: boolean): void {
    const close = this.closes.get(client.sessionId);
    const closeCode = close?.code ?? (consented ? Protocol.WS_CLOSE_CONSENTED : undefined);
    this.log?.leave({
      sessionId: client.sessionId,
      seat: this.seats.get(client.sessionId),
      phase: this.phase,
      consented,
      closeCode,
      closeReason: close?.reason,
      errorBeforeClose: close?.errorBeforeClose,
      errorMessage: close?.errorMessage,
      errorStack: close?.errorStack,
      socketErrorMessage: close?.socketErrorMessage,
      socketErrorStack: close?.socketErrorStack,
    });
    this.closes.delete(client.sessionId);
  }

  private dropLobbySeat(sessionId: string): void {
    this.seats.delete(sessionId);
    this.names.delete(sessionId);
    this.joinOrder = this.joinOrder.filter((id) => id !== sessionId);
    if (this.hostSessionId === sessionId) {
      this.hostSessionId = this.joinOrder[0];
    }
  }

  private renumberSeats(): void {
    this.joinOrder.forEach((sessionId, index) => {
      this.seats.set(sessionId, index as PlayerId);
    });
  }

  private nextSeat(): PlayerId | undefined {
    const taken = new Set(this.seats.values());
    if (!taken.has(0)) return 0;
    if (!taken.has(1)) return 1;
    return undefined;
  }

  private lobbyPlayers(): { seat: PlayerId; name: string }[] {
    return this.joinOrder.flatMap((sessionId) => {
      const seat = this.seats.get(sessionId);
      const name = this.names.get(sessionId);
      if (seat === undefined || name === undefined) return [];
      return [{ seat, name }];
    });
  }

  private broadcastLobby(): void {
    const hostSeat = this.hostSessionId !== undefined ? this.seats.get(this.hostSessionId) : undefined;
    if (hostSeat === undefined) return;
    const payload: LobbyPayload = {
      code: this.roomId,
      hostSeat,
      players: this.lobbyPlayers(),
    };
    const username = botUsername();
    if (username) {
      payload.invite = `https://t.me/${username}?startapp=${this.roomId}&mode=fullscreen`;
    }
    this.broadcast("lobby", payload);
    this.log?.lobby(payload.players);
  }

  private tick(): void {
    if (!this.session || this.crashed) return;
    const waiters = this.waiters;
    this.waiters = [];
    const commands = this.session.pendingCommands();
    this.log?.tickStart(this.session.match.state.tick, commands);
    try {
      const reports = this.session.tick();
      const state = this.session.snapshot();
      this.log?.tickEnd(state, reports);
      for (let index = 0; index < waiters.length; index += 1) {
        sendReport(waiters[index], reports[index]);
      }
      this.broadcast("state", state);
    } catch (error) {
      this.crashed = true;
      this.log?.exception(error, this.session.snapshot());
    }
  }
}

interface SocketCloseLog {
  closed?: boolean;
  code?: number;
  reason?: string;
  errorBeforeClose: boolean;
  errorMessage?: string;
  errorStack?: string;
  socketErrorMessage?: string;
  socketErrorStack?: string;
}

interface WsSocketRef {
  once?: (event: string, listener: (...args: unknown[]) => void) => void;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  _socket?: { on?: (event: string, listener: (error: unknown) => void) => void };
}

function closeReason(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  return undefined;
}

function errorText(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    return error.stack !== undefined ? { message: error.message, stack: error.stack } : { message: error.message };
  }
  return { message: String(error) };
}

function displayName(player: TelegramPlayer | undefined): string {
  if (player?.firstName) return player.firstName;
  if (player?.username) return player.username;
  return "";
}

function sendReport(client: Client | undefined, report: CommandReport | undefined): void {
  if (!client || !report || client.state !== ClientState.JOINED) return;
  client.send("report", report);
}
