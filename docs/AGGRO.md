# Агрессия

Документ для разработчика и для ИИ-агента. Здесь сказано: что есть в исходниках карты,
какая механика реализована в `sim/`, и что в файлах карты не задано.

## 1. Что найдено в исходниках карты

В `war3map.j` нет правила выбора цели, ответного агра и сигнала соседям.
`war3mapMisc.txt` содержит `CallForHelp=900.0`. Скрипт карты это число не объясняет.

Радиус `acquire` каждого юнита берётся из объектных данных (`war3map.w3u`) и лежит в каталоге.

## 2. Реализованная механика

Код: `sim/src/aggro.ts` и `resolveAggression` в `sim/src/match.ts`.

Стратегии, в этом порядке. Юнит берёт первую, которая даёт живую цель в той же арене:

1. **`hold`** — держать текущую цель, пока она жива в этой арене, даже вне `acquire`.
2. **`retaliate`** — если враг уже держит этого юнита целью, а своей цели нет, взять этого врага.
3. **`acquire`** — ближайший враг внутри своего `acquire`. Боец смотрит только свою линию, крип — только своего владельца.
4. **`signal`** — союзник, которого враг держит целью, передаёт свою текущую цель союзникам той же стороны и той же арены в радиусе `callRadius`, у которых цели ещё нет.

Крип, которого враг уже держит целью, не держит старую цель: он берёт ближайшую башню своей линии без радиуса `acquire`. Отдельного флага попадания в симе нет: «атакован» здесь значит, что враг сейчас держит крипа целью. У бойца порядок стратегий прежний.

Свойства:

- Один шаг сигнала за тик. Получивший сигнал не передаёт его дальше в тот же тик.
- Детерминизм: обход по `id`, равные расстояния — меньший `id`.
- `callRadius <= 0` отключает только сигнал. Удержание, ответ и захват остаются.
- Радиус по умолчанию `900`: число `CallForHelp` из `war3mapMisc.txt`. Правило сигнала в файлах карты не описано.

## 3. Тесты

`sim/src/match.test.ts`:

- `a fighter retaliates when a creep targets it from outside the fighter's acquire`
- `a creep retaliates when a fighter targets it from outside the creep's acquire`
- `an attacked creep switches to the nearest tower even outside acquire`
- `a creep stays on the road and does not hug the wall after leaving spawn`
- `an idle fighter hears a neighbour that was targeted, even beyond its own acquire range`
- `an idle creep hears a neighbour that a fighter targeted`
- `a fighter beyond the call radius stays held`
- `callRadius 0 turns the neighbour signal off`
- удержание цели после выхода из `acquire`
