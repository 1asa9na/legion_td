import type { Command, MatchState, PlayerId } from "@legion/sim";
import { Client, type Room } from "colyseus.js";

export interface RoomReport {
  ok: boolean;
  reason?: string;
  id?: number;
}

export interface LobbyPlayer {
  seat: PlayerId;
  name: string;
}

/** Lobby snapshot from the room. `invite` is a full t.me link or the bot username. */
export interface LobbyState {
  code: string;
  hostSeat: PlayerId;
  players: LobbyPlayer[];
  invite?: string;
}

export interface MatchConnection {
  leave(): void;
  snapshot(): MatchState | undefined;
  seat(): PlayerId | undefined;
  lobby(): LobbyState | undefined;
  roomId(): string;
  send(command: Command): void;
  begin(): void;
  onState(listener: (state: MatchState) => void): () => void;
  onReport(listener: (report: RoomReport) => void): () => void;
  onSeat(listener: (seat: PlayerId) => void): () => void;
  onLobby(listener: (lobby: LobbyState) => void): () => void;
}

function endpoint(): string {
  return import.meta.env.DEV ? "http://127.0.0.1:2567" : window.location.origin;
}

function readLobby(message: unknown, fallbackCode: string): LobbyState | undefined {
  if (!message || typeof message !== "object") return undefined;
  const raw = message as Record<string, unknown>;
  const code = typeof raw.code === "string" && raw.code ? raw.code : fallbackCode;
  const hostSeat = raw.hostSeat === 1 ? 1 : 0;
  const players: LobbyPlayer[] = [];
  if (Array.isArray(raw.players)) {
    for (const entry of raw.players) {
      if (!entry || typeof entry !== "object") continue;
      const player = entry as Record<string, unknown>;
      if (player.seat !== 0 && player.seat !== 1) continue;
      if (typeof player.name !== "string") continue;
      players.push({ seat: player.seat, name: player.name });
    }
  }
  const lobby: LobbyState = { code, hostSeat, players };
  if (typeof raw.invite === "string" && raw.invite) lobby.invite = raw.invite;
  else if (typeof raw.botUsername === "string" && raw.botUsername) lobby.invite = raw.botUsername;
  else if (typeof raw.bot === "string" && raw.bot) lobby.invite = raw.bot;
  return lobby;
}

function bindRoom(room: Room): MatchConnection {
  let latest: MatchState | undefined;
  let mySeat: PlayerId | undefined;
  let latestLobby: LobbyState | undefined;
  const states = new Set<(state: MatchState) => void>();
  const reports = new Set<(report: RoomReport) => void>();
  const seats = new Set<(seat: PlayerId) => void>();
  const lobbies = new Set<(lobby: LobbyState) => void>();
  room.onMessage("state", (state: MatchState) => {
    latest = state;
    for (const listener of states) listener(state);
  });
  room.onMessage("report", (report: RoomReport) => {
    for (const listener of reports) listener(report);
  });
  room.onMessage("seat", (message: { seat: PlayerId }) => {
    mySeat = message.seat;
    for (const listener of seats) listener(message.seat);
  });
  room.onMessage("lobby", (message: unknown) => {
    const lobby = readLobby(message, room.roomId);
    if (!lobby) return;
    latestLobby = lobby;
    for (const listener of lobbies) listener(lobby);
  });
  return {
    snapshot: () => latest,
    seat: () => mySeat,
    lobby: () => latestLobby,
    roomId: () => room.roomId,
    send(command) {
      room.send("command", command);
    },
    begin() {
      room.send("begin");
    },
    onState(listener) {
      states.add(listener);
      if (latest) listener(latest);
      return () => states.delete(listener);
    },
    onReport(listener) {
      reports.add(listener);
      return () => reports.delete(listener);
    },
    onSeat(listener) {
      seats.add(listener);
      if (mySeat !== undefined) listener(mySeat);
      return () => seats.delete(listener);
    },
    onLobby(listener) {
      lobbies.add(listener);
      if (latestLobby) listener(latestLobby);
      return () => lobbies.delete(listener);
    },
    leave() {
      void room.leave();
    },
  };
}

/** Host creates a fresh match room. Does not join an existing lobby. */
export async function createLobby(initData: string): Promise<MatchConnection> {
  const client = new Client(endpoint());
  const room: Room = await client.create("match", { initData });
  return bindRoom(room);
}

/** Guest joins by Colyseus room id (the lobby code). */
export async function joinLobby(code: string, initData: string): Promise<MatchConnection> {
  const client = new Client(endpoint());
  const room: Room = await client.joinById(code, { initData });
  return bindRoom(room);
}

/** Share URL when the bot username (or a full invite) is known. */
export function lobbyInviteUrl(lobby: LobbyState): string | undefined {
  const invite = lobby.invite?.trim();
  if (!invite) return undefined;
  if (/^https:\/\/t\.me\//i.test(invite)) return invite;
  const username = invite.replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{5,}$/.test(username)) return undefined;
  return `https://t.me/${username}?startapp=${encodeURIComponent(lobby.code)}&mode=fullscreen`;
}
