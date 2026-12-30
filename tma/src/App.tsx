import { useEffect, useRef, useState } from "react";
import {
  KING_UPGRADE_LIST,
  mountGame,
  ROOT_TOWER_LIST,
  SEND_LIST,
  type GameHandle,
  type Snapshot,
} from "./game";
import type { MatchState } from "@legion/sim";
import {
  createLobby,
  joinLobby,
  lobbyInviteUrl,
  type LobbyState,
  type MatchConnection,
} from "./room";
import { bootTelegram, type ShellStatus } from "./telegram";

type Health = "unknown" | "up" | "down";
type RoomStatus = "browser" | "menu" | "joining" | "lobby" | "open" | "denied";

const ATTACK_LABEL: Record<string, string> = {
  pierce: "колющий",
  normal: "обычный",
  magic: "магия",
  siege: "осада",
  chaos: "хаос",
  hero: "герой",
  spells: "заклинания",
};

const ARMOR_LABEL: Record<string, string> = {
  light: "лёгкая",
  medium: "средняя",
  heavy: "тяжёлая",
  fortified: "укреплённая",
  unarmored: "без брони",
  hero: "герой",
  divine: "божественная",
};

const CHIP_COLORS = ["#7fd17f", "#e0b45a", "#6fb7ff", "#c58cff", "#ff9d6e", "#8ee3d8"];

function formatTime(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1_000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function isHostOf(lobby: LobbyState | null, seat: number | undefined, created: boolean): boolean {
  if (!lobby || lobby.players.length === 0) return created;
  if (lobby.players.length === 1) return true;
  if (seat !== undefined) return seat === lobby.hostSeat;
  return created;
}

export function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<GameHandle | null>(null);
  const matchRef = useRef<MatchConnection | null>(null);
  const stateRef = useRef<MatchState | null>(null);
  const initDataRef = useRef<string | null>(null);
  const createdRef = useRef(false);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [shell, setShell] = useState<ShellStatus>({
    insideTelegram: false,
    userLabel: null,
    initData: null,
    startParam: null,
  });
  const [health, setHealth] = useState<Health>("unknown");
  const [room, setRoom] = useState<RoomStatus>("browser");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [codeDraft, setCodeDraft] = useState("");
  const [entryError, setEntryError] = useState<string | null>(null);
  const [lobby, setLobby] = useState<LobbyState | null>(null);
  const [mySeat, setMySeat] = useState<number | undefined>(undefined);

  function dropMatch(): void {
    matchRef.current?.leave();
    matchRef.current = null;
    stateRef.current = null;
    createdRef.current = false;
    setSnapshot(null);
    setReady(false);
    setFailed(false);
    setLobby(null);
    setMySeat(undefined);
    setRefusal(null);
  }

  function attach(connection: MatchConnection, created: boolean): void {
    matchRef.current?.leave();
    matchRef.current = connection;
    createdRef.current = created;
    stateRef.current = connection.snapshot() ?? null;
    if (stateRef.current) handleRef.current?.setState(stateRef.current);
    const seat = connection.seat();
    if (seat !== undefined) setMySeat(seat);
    const opened = connection.lobby();
    setLobby(
      opened ?? {
        code: connection.roomId(),
        hostSeat: 0,
        players: [],
      },
    );
    connection.onLobby((next) => {
      if (matchRef.current !== connection) return;
      setLobby(next);
    });
    connection.onState((state) => {
      if (matchRef.current !== connection) return;
      stateRef.current = state;
      handleRef.current?.setState(state);
      setRoom("open");
    });
    connection.onSeat((next) => {
      if (matchRef.current !== connection) return;
      setMySeat(next);
      handleRef.current?.setSeat(next);
    });
    connection.onReport((report) => {
      if (matchRef.current !== connection) return;
      const failures: Record<string, string> = {
        auth: "Нужен вход через Telegram",
        gold: "Не хватает золота",
        lumber: "Не хватает дерева",
        opponent: "Нужен соперник",
        max: "Улучшение на максимуме",
        seat: "Нет места",
        occupied: "Клетка занята",
        unknown: "Неизвестная башня",
        root: "Сначала нужна базовая башня",
        path: "Такого улучшения нет",
        missing: "Башня не найдена",
        cell: "Здесь строить нельзя",
        round: "Только между волнами",
        invalid: "Команда отклонена",
      };
      setRefusal(report.ok ? null : failures[report.reason ?? ""] ?? "Так нельзя");
    });
    setSnapshot(null);
    setEntryError(null);
    setRoom(stateRef.current ? "open" : "lobby");
  }

  async function enterLobby(kind: "create" | "join", code?: string): Promise<void> {
    const initData = initDataRef.current;
    if (!initData) return;
    setRoom("joining");
    setEntryError(null);
    try {
      const connection =
        kind === "create" ? await createLobby(initData) : await joinLobby((code ?? "").trim(), initData);
      attach(connection, kind === "create");
    } catch {
      setRoom("menu");
      setEntryError(kind === "create" ? "Не удалось создать лобби" : "Не удалось войти по коду");
    }
  }

  useEffect(() => {
    let cancel = false;
    void fetch("/health")
      .then((response) => {
        if (!cancel) setHealth(response.ok ? "up" : "down");
      })
      .catch(() => {
        if (!cancel) setHealth("down");
      });
    void bootTelegram().then(async (status) => {
      if (cancel) return;
      setShell(status);
      if (!status.initData) {
        setRoom(status.insideTelegram ? "denied" : "browser");
        return;
      }
      initDataRef.current = status.initData;
      if (status.startParam) {
        setRoom("joining");
        try {
          const connection = await joinLobby(status.startParam, status.initData);
          if (cancel) connection.leave();
          else attach(connection, false);
        } catch {
          if (!cancel) {
            setRoom("menu");
            setEntryError("Не удалось войти по коду");
            setCodeDraft(status.startParam);
          }
        }
        return;
      }
      setRoom("menu");
    });
    return () => {
      cancel = true;
      matchRef.current?.leave();
    };
  }, []);

  useEffect(() => {
    if (room !== "open") return;
    const host = hostRef.current;
    if (!host) return;
    let cancel = false;
    let handle: GameHandle | null = null;
    mountGame(host, {
      remote: true,
      onCommand: (command) => matchRef.current?.send(command),
      onSnapshot: (next) => {
        if (!cancel) setSnapshot(next);
      },
    })
      .then((created) => {
        if (cancel) {
          created.dispose();
        } else {
          handle = created;
          handleRef.current = created;
          if (stateRef.current) created.setState(stateRef.current);
          const seated = matchRef.current?.seat();
          if (seated !== undefined) created.setSeat(seated);
          setReady(true);
        }
      })
      .catch((error: unknown) => {
        console.error("game failed", error);
        if (!cancel) setFailed(true);
      });
    return () => {
      cancel = true;
      handleRef.current = null;
      handle?.dispose();
    };
  }, [room]);

  function again(): void {
    dropMatch();
    setRoom(initDataRef.current ? "menu" : "browser");
  }

  async function copyCode(code: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      /* clipboard may be blocked outside a secure gesture */
    }
  }

  const game = handleRef.current;
  const placing = snapshot?.placing ?? null;
  const selected = snapshot?.selected ?? null;
  const outcome = snapshot?.outcome ?? "playing";
  const timeLeft = snapshot ? formatTime(snapshot.prepareMs) : "0:00";
  const kingRatio = snapshot && snapshot.kingMaxHp > 0 ? snapshot.kingHp / snapshot.kingMaxHp : 0;
  const waveAttack = snapshot ? ATTACK_LABEL[snapshot.wave.attackType] ?? snapshot.wave.attackType : "";
  const waveArmor = snapshot ? ARMOR_LABEL[snapshot.wave.armorType] ?? snapshot.wave.armorType : "";
  const telegramLine = shell.insideTelegram ? (shell.userLabel ?? "сессия Telegram") : "открой приложение из меню бота";
  const serverLine = health === "up" ? "на связи" : health === "down" ? "не запущен" : "проверка";

  if (room !== "open" && room !== "lobby") {
    const roomLine =
      room === "joining" ? "вход" : room === "denied" ? "доступ не подтверждён" : room === "menu" ? "лобби" : "нужен Telegram";
    return (
      <div className="app entry">
        <p className="eyebrow">Legion TD</p>
        <h1>Поле боя</h1>
        <p>{telegramLine}</p>
        <p>Сервер: {serverLine}</p>
        <p>Комната: {roomLine}</p>
        {room === "menu" && (
          <>
            <button type="button" className="primary" onClick={() => void enterLobby("create")}>
              Создать лобби
            </button>
            <input
              value={codeDraft}
              onChange={(event) => setCodeDraft(event.target.value)}
              placeholder="Код лобби"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
            <button
              type="button"
              className="secondary"
              disabled={!codeDraft.trim()}
              onClick={() => void enterLobby("join", codeDraft)}
            >
              Войти
            </button>
            {entryError && <p className="entry-error">{entryError}</p>}
          </>
        )}
      </div>
    );
  }

  if (room === "lobby") {
    const code = lobby?.code ?? matchRef.current?.roomId() ?? "";
    const host = isHostOf(lobby, mySeat, createdRef.current);
    const invite = lobby ? lobbyInviteUrl(lobby) : undefined;
    return (
      <div className="app entry">
        <p className="eyebrow">Legion TD</p>
        <h1>Лобби</h1>
        <p>{telegramLine}</p>
        <p className="lobby-code">{code}</p>
        <button type="button" className="secondary" onClick={() => void copyCode(code)}>
          Скопировать код
        </button>
        {invite && <p className="lobby-invite">{invite}</p>}
        <ul className="lobby-players">
          {(lobby?.players ?? []).map((player) => (
            <li key={`${player.seat}-${player.name}`}>{player.name}</li>
          ))}
        </ul>
        {host ? (
          <button type="button" className="primary" onClick={() => matchRef.current?.begin()}>
            Начать
          </button>
        ) : (
          <p>Ждём хоста</p>
        )}
      </div>
    );
  }

  return (
    <div className="app">
      <div ref={hostRef} className="stage" />

      {!ready && !failed && <div className="loading">Собираем поле…</div>}
      {failed && <div className="loading">Не удалось запустить Pixi</div>}

      {snapshot && (
        <>
          <header className="top">
            <div className="gold">
              <span className="coin" aria-hidden="true" />
              <b>{snapshot.gold}</b>
              <em>+{snapshot.income}/волна</em>
              <b className="lumber">{snapshot.lumber}</b>
              <em>дерево</em>
              {snapshot.seats > 1 && <em>слот {snapshot.seat + 1}</em>}
            </div>
            <div className="wave-chip">
              <b>
                Волна {snapshot.waveLevel}
                <small>/{snapshot.totalWaves}</small>
              </b>
              <span>
                {snapshot.wave.count}× {snapshot.wave.name}
              </span>
              <span className="muted">
                {waveAttack} · {waveArmor}
              </span>
            </div>
            <div className={`phase ${snapshot.phase}`}>
              {snapshot.phase === "prepare" ? timeLeft : `Бой · ${snapshot.creepCount}`}
            </div>
          </header>

          <div className="king-row">
            <span className="king-label">Король</span>
            <div className="king-hp">
              <i style={{ width: `${Math.max(0, Math.min(1, kingRatio)) * 100}%` }} />
            </div>
            <b>{snapshot.kingHp}</b>
          </div>

          {snapshot.message && (
            <div key={snapshot.message.at} className={`toast ${snapshot.message.tone}`}>
              {snapshot.message.text}
            </div>
          )}

          <footer className="bottom">
            <div className="toolbar">
              <div className="seg" role="group" aria-label="Вид">
                {(
                  [
                    ["yard", "Поле"],
                    ["corridor", "Коридор"],
                    ["king", "Король"],
                    ["map", "Вся карта"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={snapshot.focus === id ? "on" : ""}
                    onClick={() => game?.setFocus(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {selected ? (
              <section className="card">
                <div className="card-head">
                  <b>{selected.name}</b>
                  <span>
                    {selected.hp}/{selected.maxHp} HP
                  </span>
                </div>
                <div className="card-bar">
                  <i style={{ width: `${Math.max(0, selected.hp / selected.maxHp) * 100}%` }} />
                </div>
                <p className="card-stats">
                  Урон {selected.damage} · дальность {selected.range} · {ATTACK_LABEL[selected.attackType] ?? selected.attackType}
                </p>
                <div className="card-actions">
                  {selected.upgrades.map((upgrade) => (
                    <button
                      key={upgrade.fighterId}
                      type="button"
                      disabled={snapshot.gold < upgrade.cost}
                      onClick={() =>
                        game?.command({
                          type: "upgrade",
                          id: selected.id,
                          fighterId: upgrade.fighterId,
                        })
                      }
                    >
                      {upgrade.name} · {upgrade.cost}
                    </button>
                  ))}
                  {selected.upgrades.length === 0 && <span className="maxed">Максимальный уровень</span>}
                  <button
                    type="button"
                    className="sell"
                    disabled={snapshot.phase === "combat"}
                    onClick={() => game?.command({ type: "sell", id: selected.id })}
                  >
                    Продать +{selected.sellPrice}
                  </button>
                  <button type="button" className="ghost" onClick={() => game?.selectTower(null)}>
                    Закрыть
                  </button>
                </div>
              </section>
            ) : (
              <section className="palette">
                {ROOT_TOWER_LIST.map((tower, index) => (
                  <button
                    key={tower.fighterId}
                    type="button"
                    className={`chip ${placing === tower.fighterId ? "on" : ""} ${
                      snapshot.gold < tower.goldCost ? "poor" : ""
                    }`}
                    onClick={() => game?.selectTower(tower.fighterId)}
                  >
                    <span className="dot" style={{ background: CHIP_COLORS[index % CHIP_COLORS.length] }} />
                    <span className="chip-name">{tower.name}</span>
                    <span className="chip-cost">{tower.goldCost}</span>
                  </button>
                ))}
              </section>
            )}

            {!selected && (
              <p className="hint">
                {placing
                  ? "Тапни клетку в зелёной зоне"
                  : snapshot.phase === "combat"
                    ? "Новая башня вступит в бой со следующей волны"
                    : "Выбери башню и тапни клетку"}
              </p>
            )}

            {!selected && snapshot.seats > 1 && (
              <section className="palette send-palette">
                <p className="hint">
                  Сенд · входящие {snapshot.pendingIncoming}
                </p>
                {SEND_LIST.filter((unit) => unit.seller === "barracks").map((unit) => (
                  <button
                    key={unit.id}
                    type="button"
                    className={`chip ${snapshot.lumber < unit.lumberCost ? "poor" : ""}`}
                    onClick={() => game?.command({ type: "send", summonId: unit.id })}
                  >
                    <span className="chip-name">{unit.name}</span>
                    <span className="chip-cost">{unit.lumberCost}д · +{unit.income}</span>
                  </button>
                ))}
                {SEND_LIST.filter((unit) => unit.seller === "advanced").map((unit) => (
                  <button
                    key={unit.id}
                    type="button"
                    className={`chip ${snapshot.lumber < unit.lumberCost ? "poor" : ""}`}
                    onClick={() => game?.command({ type: "send", summonId: unit.id })}
                  >
                    <span className="chip-name">{unit.name}</span>
                    <span className="chip-cost">{unit.lumberCost}д · +{unit.income}</span>
                  </button>
                ))}
                <p className="hint">Король · HP {snapshot.kingHpLevel} · урон {snapshot.kingAttackLevel} · реген {snapshot.kingRegenLevel}</p>
                {KING_UPGRADE_LIST.map((upgrade) => (
                  <button
                    key={upgrade.id}
                    type="button"
                    className={`chip ${snapshot.lumber < upgrade.lumberCost ? "poor" : ""}`}
                    onClick={() => game?.command({ type: "kingUpgrade", upgradeId: upgrade.id })}
                  >
                    <span className="chip-name">{upgrade.name}</span>
                    <span className="chip-cost">{upgrade.lumberCost}д · +{upgrade.income}</span>
                  </button>
                ))}
              </section>
            )}

            {refusal && <p className="command-error">{refusal}</p>}

            {snapshot.phase === "prepare" && outcome === "playing" && (
              <button type="button" className="cta" onClick={() => game?.command({ type: "start" })}>
                Начать волну
                <span>{timeLeft}</span>
              </button>
            )}
          </footer>
        </>
      )}

      {outcome !== "playing" && snapshot && (
        <div className="outcome">
          <div className="outcome-card">
            <span className="eyebrow">{outcome === "defeated" ? "Поражение" : "Победа"}</span>
            <h2>{outcome === "defeated" ? "Король пал" : "Все волны отбиты"}</h2>
            <p>
              Волна {snapshot.waveLevel} из {snapshot.totalWaves}. Золото: {snapshot.gold}.
            </p>
            <button type="button" onClick={() => again()}>
              Начать заново
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
