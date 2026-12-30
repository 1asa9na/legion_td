# Симуляция для агента

Локальный HTTP над `@legion/sim`. Без Telegram, Pixi и Colyseus. Слушает только `127.0.0.1`. Тики сами не идут: время крутит клиент через `/tick`.

## Запуск

```bash
npm run sim:debug
```

Сначала собираются `@legion/content` и `@legion/sim`, затем поднимается сервер. По умолчанию: `http://127.0.0.1:8787`. Порт — `SIM_DEBUG_PORT`.

## Протокол

Один матч на процесс. Ответы — JSON.

| Метод | Путь | Действие |
|---|---|---|
| `GET` | `/health` | `{ ok: true }` |
| `GET` | `/state` | полный `MatchState` |
| `POST` | `/command` | одна команда в очередь до следующего тика |
| `POST` | `/tick` | `{ n?: number }` — прокрутить `n` тиков (по умолчанию 1, потолок 600); ответ `{ reports, state }` |
| `POST` | `/reset` | новый матч; тело опционально `{ openingPrepareMs?, startingGold? }` |

Команды те же, что у комнаты:

- `{ "type": "build", "fighterId": "h00M", "col": 10, "row": 30 }`
- `{ "type": "upgrade", "id": 1, "fighterId": "h00T" }`
- `{ "type": "sell", "id": 1 }`
- `{ "type": "start" }`

Неверный JSON или неизвестный `type` → `400` и `{ ok: false, reason: "invalid" }`.

## Примеры

Сброс без 90 секунд подготовки:

```bash
curl -s -X POST http://127.0.0.1:8787/reset -H "content-type: application/json" -d "{\"openingPrepareMs\":0,\"startingGold\":100,\"startingLumber\":30,\"seats\":2}"
```

1v1: `seats: 2`. Команды `send` (`summonId`) и `kingUpgrade` (`upgradeId`) принимают опциональный `player` (0|1).

Peewee в клетку (10, 30):

```bash
curl -s -X POST http://127.0.0.1:8787/command -H "content-type: application/json" -d "{\"type\":\"build\",\"fighterId\":\"h00M\",\"col\":10,\"row\":30}"
curl -s -X POST http://127.0.0.1:8787/tick -H "content-type: application/json" -d "{\"n\":1}"
```

Старт волны и удержание 2 с (20 тиков по 100 мс), затем ещё ход:

```bash
curl -s -X POST http://127.0.0.1:8787/command -H "content-type: application/json" -d "{\"type\":\"start\"}"
curl -s -X POST http://127.0.0.1:8787/tick -H "content-type: application/json" -d "{\"n\":21}"
```

Снимок:

```bash
curl -s http://127.0.0.1:8787/state
```

В снимке смотри:

- `phase`, `prepareMs`, `holdMs`, `outcome`, `waveLevel`
- `towers[]`: `order`, `targetId`, `active`, `x`, `y`, `arena`
- `creeps[]`: `order`, `targetId`, `x`, `y`, `arena`, `leaked`
- `events[]` за последний тик: выстрелы, смерти, телепорты

## Зачем это

Агент читает поведение матча и шлёт команды без входа в Telegram. Прод-комната и проверка `initData` не меняются.

Браузерный UI с таблицами юнитов, комнаты и игроков: [DEBUG_WEB.md](DEBUG_WEB.md).
