import { useEffect, useRef, useState } from "react";
import { mountGame, ROOT_TOWER_LIST, type GameHandle, type Snapshot } from "./game";
import { bootTelegram } from "./telegram";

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

const SPEEDS = [1, 2, 4];

function formatTime(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1_000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<GameHandle | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // The Telegram shell is optional in a browser; the game does not wait for it.
    bootTelegram().catch(() => undefined);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancel = false;
    let handle: GameHandle | null = null;
    mountGame(host, {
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
  }, []);

  const game = handleRef.current;
  const placing = snapshot?.placing ?? null;
  const selected = snapshot?.selected ?? null;
  const speedIndex = Math.max(0, SPEEDS.indexOf(snapshot?.speed ?? 1));
  const outcome = snapshot?.outcome ?? "playing";
  const timeLeft = snapshot ? formatTime(snapshot.prepareMs) : "0:00";
  const kingRatio = snapshot && snapshot.kingMaxHp > 0 ? snapshot.kingHp / snapshot.kingMaxHp : 0;
  const waveAttack = snapshot ? ATTACK_LABEL[snapshot.wave.attackType] ?? snapshot.wave.attackType : "";
  const waveArmor = snapshot ? ARMOR_LABEL[snapshot.wave.armorType] ?? snapshot.wave.armorType : "";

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
              <div className="seg" role="group" aria-label="Арена">
                <button
                  type="button"
                  className={snapshot.focus === "yard" ? "on" : ""}
                  onClick={() => game?.setFocus("yard")}
                >
                  Поле
                </button>
                <button
                  type="button"
                  className={snapshot.focus === "king" ? "on" : ""}
                  onClick={() => game?.setFocus("king")}
                >
                  Король
                </button>
              </div>
              <div className="tools">
                <button
                  type="button"
                  className="icon"
                  onClick={() => game?.setPaused(!snapshot.paused)}
                  aria-label={snapshot.paused ? "Продолжить" : "Пауза"}
                >
                  {snapshot.paused ? "▶" : "❚❚"}
                </button>
                <button
                  type="button"
                  className="icon"
                  onClick={() => game?.setSpeed(SPEEDS[(speedIndex + 1) % SPEEDS.length])}
                  aria-label="Скорость"
                >
                  {snapshot.speed}×
                </button>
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
            <button type="button" onClick={() => game?.restart()}>
              Начать заново
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
