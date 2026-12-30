const canvas = document.getElementById("map");
const ctx = canvas.getContext("2d");
const statusEl = document.getElementById("status");
const stallEl = document.getElementById("stall");
const playersEl = document.getElementById("players");
const unitsEl = document.getElementById("units");
const pathsEl = document.getElementById("paths");
const roomEl = document.getElementById("room");
const eventsEl = document.getElementById("events");
const ticklogEl = document.getElementById("ticklog");
const towerEl = document.getElementById("tower");
const playBtn = document.getElementById("play");

let field = null;
let view = null;
let playing = false;
let playTimer = 0;
let selectedTower = "h00M";
let lastStateAt = 0;
let lastStateTick = null;
let watchTimer = 0;

async function api(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.reason || body.message || "error");
  return body;
}

function post(path, body) {
  return api(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
}

function setStatus(text) {
  statusEl.textContent = text;
}

function debugById(debug, id, kind) {
  return debug.units.find((unit) => unit.id === id && unit.kind === kind);
}

function yn(value) {
  if (value == null) return "—";
  return value ? "да" : "нет";
}

function num(value, digits = 0) {
  return value == null || Number.isNaN(value) ? "—" : Number(value).toFixed(digits);
}

function renderPlayers(state) {
  const rows = [
    "<tr><th>seat</th><th>gold</th><th>lumber</th><th>income</th><th>king hp</th><th>king target</th></tr>",
  ];
  for (const player of state.players) {
    rows.push(
      `<tr><td>${player.id}</td><td>${player.gold}</td><td>${player.lumber}</td><td>${player.income}</td><td>${player.kingHp}/${player.kingMaxHp}</td><td>${player.kingTargetId ?? "—"}</td></tr>`,
    );
  }
  playersEl.innerHTML = rows.join("");
}

function renderUnits(state, debug) {
  const rows = [
    "<tr><th>id</th><th>тип</th><th>кто</th><th>xy</th><th>приказ</th><th>цель до</th><th>цель</th><th>hp</th><th>арена</th><th>агр</th><th>в агре</th><th>агрессоры</th><th>acquire</th><th>ближ.башня</th><th>canHit ближ.</th><th>выстрел</th><th>finite</th></tr>",
  ];
  for (const tower of state.towers) {
    const note = debugById(debug, tower.id, "fighter") || {};
    const aggressors = (note.aggressors || []).map((item) => `${item.id}:${item.dist.toFixed(0)}`).join(" ") || "—";
    rows.push(
      `<tr><td>${tower.id}</td><td>${tower.fighterId}</td><td>p${tower.owner}</td><td>${num(tower.x)},${num(tower.y)}</td><td>${tower.order}</td><td>${note.targetBefore ?? "—"}</td><td>${tower.targetId ?? "—"}</td><td>${tower.hp}/${tower.maxHp}</td><td>${tower.arena}</td><td>${note.strategy ?? "—"}</td><td>${note.inAggro ? "да" : "нет"}</td><td>${aggressors}</td><td>${note.acquire ?? "—"}</td><td>—</td><td>—</td><td>${note.shot ? "да" : "нет"}</td><td>${yn(note.finite)}</td></tr>`,
    );
  }
  for (const creep of state.creeps) {
    const note = debugById(debug, creep.id, "creep") || {};
    const aggressors = (note.aggressors || []).map((item) => `${item.id}:${item.dist.toFixed(0)}`).join(" ") || "—";
    const nearest =
      note.nearestTowerId == null ? "—" : `${note.nearestTowerId} @ ${num(note.nearestTowerDist)}`;
    rows.push(
      `<tr><td>${creep.id}</td><td>${creep.creepId}</td><td>lane ${creep.lane}</td><td>${num(creep.x, 1)},${num(creep.y, 1)}</td><td>${creep.order}</td><td>${note.targetBefore ?? "—"}</td><td>${creep.targetId ?? "—"}</td><td>${creep.hp}/${creep.maxHp}</td><td>${creep.arena}</td><td>${note.strategy ?? "—"}</td><td>${note.inAggro ? "да" : "нет"}</td><td>${aggressors}</td><td>${creep.acquire}</td><td>${nearest}</td><td>${yn(note.canHitNearest)}</td><td>${note.shot ? "да" : "нет"}</td><td>${yn(note.finite)}</td></tr>`,
    );
  }
  unitsEl.innerHTML = rows.join("");
}

function renderPaths(state, debug) {
  const rows = [
    "<tr><th>id</th><th>x</th><th>y</th><th>wp</th><th>приказ</th><th>цель пути</th><th>dist</th><th>&lt;96</th><th>lineOpen</th><th>flow</th><th>gate</th><th>dx -5696</th><th>dx -5120</th></tr>",
  ];
  for (const creep of state.creeps) {
    const note = debugById(debug, creep.id, "creep") || {};
    const goal = note.pathGoalX == null ? "—" : `${num(note.pathGoalX)},${num(note.pathGoalY)}`;
    const flow = note.flowX == null ? "—" : `${note.flowX},${note.flowY}`;
    rows.push(
      `<tr><td>${creep.id}</td><td>${num(creep.x, 1)}</td><td>${num(creep.y, 1)}</td><td>${creep.waypoint}</td><td>${creep.order}</td><td>${goal}</td><td>${num(note.distToGoal, 1)}</td><td>${yn(note.nearGoal)}</td><td>${yn(note.lineOpen)}</td><td>${flow}</td><td>${yn(note.inGate)}</td><td>${num(note.dxRoadCenter, 1)}</td><td>${num(note.dxRoadEdge, 1)}</td></tr>`,
    );
  }
  pathsEl.innerHTML = rows.join("");
}

function clientAge() {
  return lastStateAt === 0 ? null : Date.now() - lastStateAt;
}

function renderRoom(data) {
  const room = {
    ...data.room,
    holdMs: data.state.holdMs,
    prepareMs: data.state.prepareMs,
    waveLevel: data.state.waveLevel,
    lastClientTick: lastStateTick,
    msSinceClientState: clientAge(),
    stall: data.stall,
  };
  roomEl.textContent = JSON.stringify(room, null, 2);
  eventsEl.textContent = JSON.stringify(data.state.events, null, 2);
  ticklogEl.textContent = JSON.stringify(
    {
      tick: data.state.tick,
      holdMs: data.state.holdMs,
      debug: data.debug,
      shots: data.state.events.filter((event) => event.kind === "shot" || event.kind === "warp"),
    },
    null,
    2,
  );
}

function renderStall(stall, playingNow) {
  const reasons = [];
  if (playingNow && stall.ticksIdle) reasons.push("тики сервера не идут");
  if (playingNow && clientAge() != null && clientAge() > 1500) {
    reasons.push(`нет state ${clientAge()} мс`);
  }
  if (stall.positionsFrozen) reasons.push(`позиции не менялись ${stall.unchangedTicks} тиков`);
  if (stall.exception) reasons.push(`исключение: ${stall.exception.message}`);
  if (stall.nonFinite?.length) reasons.push(`нечисловые поля: ${stall.nonFinite.join(", ")}`);
  if (reasons.length === 0) {
    stallEl.classList.add("hidden");
    stallEl.textContent = "";
    return;
  }
  stallEl.classList.remove("hidden");
  stallEl.textContent = `Стоп: ${reasons.join("; ")}`;
}

function worldToCanvas(x, y) {
  const yard = field.yard;
  const minX = yard.originX;
  const maxY = yard.originY + yard.rows * field.cell;
  const scaleX = canvas.width / (yard.cols * field.cell);
  const scaleY = canvas.height / (yard.rows * field.cell);
  return { x: (x - minX) * scaleX, y: (maxY - y) * scaleY, scaleX, scaleY };
}

function draw() {
  if (!field || !view) return;
  const yard = field.yard;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const cellW = canvas.width / yard.cols;
  const cellH = canvas.height / yard.rows;
  for (let row = 0; row < yard.rows; row += 1) {
    for (let col = 0; col < yard.cols; col += 1) {
      const walk = yard.walkable[row][col] === "1";
      const build = yard.buildable[row][col] === "1";
      ctx.fillStyle = build ? "#1f4d32" : walk ? "#243044" : "#0b0d12";
      ctx.fillRect(col * cellW, (yard.rows - 1 - row) * cellH, cellW + 0.5, cellH + 0.5);
    }
  }
  ctx.strokeStyle = "#d6c27a";
  ctx.beginPath();
  field.yardPath.forEach((point, index) => {
    const p = worldToCanvas(point.x, point.y);
    if (index === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.stroke();
  const spawn = worldToCanvas(field.spawn.x, field.spawn.y);
  ctx.fillStyle = "#f0d060";
  ctx.fillRect(spawn.x - 3, spawn.y - 3, 6, 6);

  for (const tower of view.state.towers) {
    const p = worldToCanvas(tower.homeX, tower.homeY);
    ctx.fillStyle = "#88c0a0";
    ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
    const f = worldToCanvas(tower.x, tower.y);
    ctx.fillStyle = tower.fighting ? "#6cb6ff" : "#3d6f99";
    ctx.beginPath();
    ctx.arc(f.x, f.y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const creep of view.state.creeps) {
    const p = worldToCanvas(creep.x, creep.y);
    ctx.fillStyle = "#ef6b6b";
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctx.fill();
    const note = debugById(view.debug, creep.id, "creep");
    if (note && note.pathGoalX != null) {
      const g = worldToCanvas(note.pathGoalX, note.pathGoalY);
      ctx.strokeStyle = "#ef6b6b88";
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(g.x, g.y);
      ctx.stroke();
    }
  }
}

function apply(data) {
  view = data;
  lastStateAt = Date.now();
  lastStateTick = data.state.tick;
  renderPlayers(data.state);
  renderUnits(data.state, data.debug);
  renderPaths(data.state, data.debug);
  renderRoom(data);
  renderStall(data.stall, playing);
  draw();
  setStatus(
    `тик ${data.state.tick} · ${data.state.phase} · волна ${data.state.waveLevel} · крипов ${data.state.creeps.length} · state ${clientAge() ?? 0} мс назад`,
  );
}

async function reset() {
  stopPlay();
  apply(
    await post("/reset", {
      openingPrepareMs: Number(document.getElementById("prepare").value),
      startingGold: Number(document.getElementById("gold").value),
      startingLumber: 30,
      seats: Number(document.getElementById("seats").value),
    }),
  );
}

async function command(body) {
  await post("/command", body);
  apply(await post("/tick", { n: 1 }));
}

async function ticks(n) {
  apply(await post("/tick", { n }));
}

function stopPlay() {
  playing = false;
  playBtn.textContent = "Играть";
  if (playTimer) {
    clearInterval(playTimer);
    playTimer = 0;
  }
}

function startPlay() {
  playing = true;
  playBtn.textContent = "Пауза";
  playTimer = setInterval(() => {
    ticks(1).catch((error) => {
      stopPlay();
      setStatus(String(error));
    });
  }, field?.tickMs ?? 100);
}

canvas.addEventListener("click", async (event) => {
  if (!field || !view) return;
  const rect = canvas.getBoundingClientRect();
  const cx = ((event.clientX - rect.left) / rect.width) * canvas.width;
  const cy = ((event.clientY - rect.top) / rect.height) * canvas.height;
  const yard = field.yard;
  const col = Math.floor((cx / canvas.width) * yard.cols);
  const rowFromTop = Math.floor((cy / canvas.height) * yard.rows);
  const row = yard.rows - 1 - rowFromTop;
  try {
    await command({ type: "build", fighterId: selectedTower, col, row });
  } catch (error) {
    setStatus(String(error));
  }
});

document.getElementById("reset").addEventListener("click", () => reset().catch((error) => setStatus(String(error))));
document.getElementById("start").addEventListener("click", () =>
  command({ type: "start" }).catch((error) => setStatus(String(error))),
);
document.getElementById("tick").addEventListener("click", () => ticks(1).catch((error) => setStatus(String(error))));
document.getElementById("tick10").addEventListener("click", () => ticks(10).catch((error) => setStatus(String(error))));
playBtn.addEventListener("click", () => {
  if (playing) stopPlay();
  else startPlay();
});
towerEl.addEventListener("change", () => {
  selectedTower = towerEl.value;
});

watchTimer = setInterval(() => {
  if (!view) return;
  renderRoom(view);
  renderStall(view.stall, playing);
}, 500);

field = await api("/field");
for (const tower of field.towers) {
  const option = document.createElement("option");
  option.value = tower.fighterId;
  option.textContent = `${tower.name} (${tower.goldCost})`;
  towerEl.append(option);
}
selectedTower = field.towers[0]?.fighterId ?? "h00M";
await reset();
void watchTimer;
