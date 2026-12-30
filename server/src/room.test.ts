import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { field, mech } from "@legion/content";
import { Client, type Room } from "colyseus.js";
import type { MatchState } from "@legion/sim";
import { createGameServer } from "./game.js";
import type { RoomReport } from "./intent.js";
import { INIT_DATA_MAX_AGE_MS } from "./initData.js";

const BOT_TOKEN = "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";

interface LobbyPayload {
  code: string;
  hostSeat: number;
  players: { seat: number; name: string }[];
  invite?: string;
}

interface SeatPayload {
  seat: number;
  seats: number;
}

type InboxRoom = Room & { inbox: MessageInbox };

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

test("the match room rejects a browser without signed initData", async () => {
  await withServer(async (endpoint) => {
    const health = await fetch(`${endpoint}/health`);
    assert.equal((await health.json()).ok, true);

    const denied = await fetch(`${endpoint}/matchmake/joinOrCreate/match`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const deniedBody = (await denied.json()) as { error?: string };
    assert.equal(deniedBody.error, "auth");

    const stale = sign({
      auth_date: String(Math.floor((Date.now() - INIT_DATA_MAX_AGE_MS) / 1000) - 5),
      user: JSON.stringify({ id: 7, first_name: "Klemens" }),
    });
    const expired = await fetch(`${endpoint}/matchmake/joinOrCreate/match`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ initData: stale }),
    });
    assert.equal(((await expired.json()) as { error?: string }).error, "auth");
  });
});

test("host alone begins a solo match and wave 1 has 12 creeps", async () => {
  await withServer(async (endpoint) => {
    const host = await listeningClient(endpoint).create("match", { initData: freshInitData(42) });
    try {
      const lobby = await host.inbox.waitFor<LobbyPayload>("lobby", (payload) => payload.players.length === 1);
      assert.equal(lobby.code, host.roomId);
      assert.equal(lobby.hostSeat, 0);
      assert.equal(host.inbox.latest("state"), undefined);

      host.send("begin");
      const seat = await host.inbox.once<SeatPayload>("seat");
      assert.deepEqual(seat, { seat: 0, seats: 1 });

      const opened = await host.inbox.once<MatchState>("state");
      assert.equal(opened.phase, "prepare");
      assert.equal(opened.players.length, 1);
      assert.equal(opened.gold, 100);
      assert.equal(opened.lumber, 30);

      const start = host.inbox.once<RoomReport>("report");
      host.send("command", { type: "start" });
      assert.equal((await start).ok, true);

      const wave = await host.inbox.waitFor<MatchState>("state", (state) => state.phase === "combat");
      assert.equal(wave.creeps.length, 12);
    } finally {
      await host.leave();
    }
  });
});

test("host and guest start a 1v1 after joinById", async () => {
  await withServer(async (endpoint) => {
    const host = await listeningClient(endpoint).create("match", { initData: freshInitData(42) });
    let guest: InboxRoom | undefined;
    try {
      await host.inbox.waitFor<LobbyPayload>("lobby", (payload) => payload.players.length === 1);

      guest = await listeningClient(endpoint).joinById(host.roomId, { initData: freshInitData(43) });
      const lobby = await host.inbox.waitFor<LobbyPayload>("lobby", (payload) => payload.players.length === 2);
      assert.equal(lobby.code, host.roomId);
      assert.equal(guest.roomId, host.roomId);

      host.send("begin");
      const hostSeat = await host.inbox.once<SeatPayload>("seat");
      const guestSeat = await guest.inbox.once<SeatPayload>("seat");
      assert.deepEqual(hostSeat, { seat: 0, seats: 2 });
      assert.deepEqual(guestSeat, { seat: 1, seats: 2 });

      const opened = await host.inbox.once<MatchState>("state");
      assert.equal(opened.phase, "prepare");
      assert.equal(opened.income, 0);
      assert.equal(opened.gold, 100);
      assert.equal(opened.lumber, 30);
      assert.equal(opened.players.length, 2);
      assert.equal(opened.towers.length, 0);

      const peewee = mech.towers.find((tower) => tower.name === "Peewee");
      assert.ok(peewee);

      const reportPromise = host.inbox.once<RoomReport>("report");
      host.send("command", {
        type: "build",
        fighterId: peewee.fighterId,
        col: 10,
        row: (2272 - field.arenas.yard.originY) / field.cell + 30,
      });
      const report = await reportPromise;
      assert.equal(report.ok, true);

      const built = await host.inbox.waitFor<MatchState>("state", (state) => state.towers.length === 1);
      assert.equal(built.gold, 100 - peewee.goldCost);
      assert.equal(built.towers[0]?.fighterId, peewee.fighterId);
      assert.equal(built.towers[0]?.owner, 0);

      const race = host.inbox.once<RoomReport>("report");
      host.send("command", { type: "race", race: "elemental" });
      assert.deepEqual(await race, { ok: false, reason: "race" });

      const send = host.inbox.once<RoomReport>("report");
      host.send("command", { type: "send", summonId: "h04O" });
      assert.equal((await send).ok, true);
      const afterSend = await host.inbox.waitFor<MatchState>("state", (state) => state.players[0]?.income === 1);
      assert.equal(afterSend.players[0]?.lumber, 10);
      assert.deepEqual(afterSend.players[1]?.pendingSends, ["h04O"]);
    } finally {
      await guest?.leave();
      await host.leave();
    }
  });
});

test("joinOrCreate does not seat a stranger into an existing lobby", async () => {
  await withServer(async (endpoint) => {
    const host = await listeningClient(endpoint).create("match", { initData: freshInitData(42) });
    let stranger: InboxRoom | undefined;
    try {
      const hostLobby = await host.inbox.waitFor<LobbyPayload>("lobby", (payload) => payload.players.length === 1);

      stranger = await listeningClient(endpoint).joinOrCreate("match", { initData: freshInitData(99) });
      const strangerLobby = await stranger.inbox.waitFor<LobbyPayload>("lobby", (payload) => payload.players.length === 1);

      assert.notEqual(stranger.roomId, host.roomId);
      assert.equal(strangerLobby.code, stranger.roomId);
      assert.equal(host.inbox.latest<LobbyPayload>("lobby")?.players.length, 1);
      assert.equal(hostLobby.code, host.roomId);
    } finally {
      await stranger?.leave();
      await host.leave();
    }
  });
});

test("begin from a non-host is rejected", async () => {
  await withServer(async (endpoint) => {
    const host = await listeningClient(endpoint).create("match", { initData: freshInitData(42) });
    let guest: InboxRoom | undefined;
    try {
      await host.inbox.waitFor<LobbyPayload>("lobby", (payload) => payload.players.length === 1);

      guest = await listeningClient(endpoint).joinById(host.roomId, { initData: freshInitData(43) });
      await host.inbox.waitFor<LobbyPayload>("lobby", (payload) => payload.players.length === 2);

      const rejected = guest.inbox.once<RoomReport>("report");
      guest.send("begin");
      assert.deepEqual(await rejected, { ok: false, reason: "invalid" });
      assert.equal(host.inbox.latest("state"), undefined);
      assert.equal(guest.inbox.latest("state"), undefined);

      host.send("begin");
      const opened = await host.inbox.once<MatchState>("state");
      assert.equal(opened.players.length, 2);
    } finally {
      await guest?.leave();
      await host.leave();
    }
  });
});

test("join after lock is rejected", async () => {
  await withServer(async (endpoint) => {
    const host = await listeningClient(endpoint).create("match", { initData: freshInitData(42) });
    try {
      await host.inbox.waitFor<LobbyPayload>("lobby", (payload) => payload.players.length === 1);

      host.send("begin");
      const opened = await host.inbox.once<MatchState>("state");
      assert.equal(opened.players.length, 1);

      await assert.rejects(() => listeningClient(endpoint).joinById(host.roomId, { initData: freshInitData(44) }));
    } finally {
      await host.leave();
    }
  });
});

async function withServer(run: (endpoint: string) => Promise<void>): Promise<void> {
  const previous = process.env.BOT_TOKEN;
  process.env.BOT_TOKEN = BOT_TOKEN;
  const { httpServer, gameServer } = createGameServer(false);
  try {
    await gameServer.listen(0);
    const address = httpServer.address();
    assert.ok(address && typeof address !== "string");
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    if (previous === undefined) delete process.env.BOT_TOKEN;
    else process.env.BOT_TOKEN = previous;
    await gameServer.gracefullyShutdown(false);
  }
}

function listeningClient(endpoint: string) {
  const client = new Client(endpoint);
  const factory = client as unknown as {
    createRoom: (roomName: string, rootSchema?: unknown) => Room;
  };
  const createRoom = factory.createRoom.bind(client);
  factory.createRoom = (roomName, rootSchema) => {
    const room = createRoom(roomName, rootSchema) as InboxRoom;
    room.inbox = new MessageInbox(room);
    return room;
  };
  return {
    create: async (roomName: string, options?: { initData: string }) =>
      (await client.create(roomName, options)) as InboxRoom,
    joinById: async (roomId: string, options?: { initData: string }) =>
      (await client.joinById(roomId, options)) as InboxRoom,
    joinOrCreate: async (roomName: string, options?: { initData: string }) =>
      (await client.joinOrCreate(roomName, options)) as InboxRoom,
  };
}

class MessageInbox {
  private queues = new Map<string, unknown[]>();
  private consumed = new Map<string, number>();
  private waiters: {
    type: string;
    start: number;
    ready: (message: unknown) => boolean;
    resolve: (message: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }[] = [];

  constructor(room: Room) {
    room.onMessage("*", (type, message) => {
      const key = String(type);
      const queue = this.queues.get(key) ?? [];
      queue.push(message);
      this.queues.set(key, queue);
      this.flush(key);
    });
  }

  latest<T>(type: string): T | undefined {
    const queue = this.queues.get(type);
    return queue?.[queue.length - 1] as T | undefined;
  }

  once<T>(type: string, timeout = 2000): Promise<T> {
    const start = this.consumed.get(type) ?? 0;
    return this.waitFrom<T>(type, start, () => true, timeout).then((message) => {
      const queue = this.queues.get(type) ?? [];
      this.consumed.set(type, queue.indexOf(message) + 1);
      return message;
    });
  }

  waitFor<T>(type: string, ready: (message: T) => boolean, timeout = 2000): Promise<T> {
    return this.waitFrom(type, 0, ready, timeout);
  }

  private waitFrom<T>(
    type: string,
    start: number,
    ready: (message: T) => boolean,
    timeout: number,
  ): Promise<T> {
    const found = this.find(type, start, ready);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const waiter = {
        type,
        start,
        ready: (message: unknown) => ready(message as T),
        resolve: (message: unknown) => resolve(message as T),
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((item) => item !== waiter);
          reject(new Error(`no matching ${type}`));
        }, timeout),
      };
      this.waiters.push(waiter);
    });
  }

  private flush(type: string): void {
    this.waiters = this.waiters.filter((waiter) => {
      if (waiter.type !== type) return true;
      const found = this.find(type, waiter.start, waiter.ready);
      if (found === undefined) return true;
      clearTimeout(waiter.timer);
      waiter.resolve(found);
      return false;
    });
  }

  private find<T>(type: string, start: number, ready: (message: T) => boolean): T | undefined {
    const queue = this.queues.get(type) ?? [];
    return queue.slice(start).find((item) => ready(item as T)) as T | undefined;
  }
}
