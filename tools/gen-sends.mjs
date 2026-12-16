/**
 * One-off: read war3map.w3u / war3map.wts and write content/src/sends.ts.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const STOCK = {
  hfoo: {
    dmgplus1: 11,
    dice1: 1,
    sides1: 2,
    cool1: 1.35,
    rangeN1: 90,
    atkType1: "normal",
    def: 2,
    defType: "large",
    HP: 420,
    move: 270,
    collision: 16,
    acquire: 600,
  },
  hrif: {
    dmgplus1: 16,
    dice1: 2,
    sides1: 4,
    cool1: 1.5,
    rangeN1: 400,
    atkType1: "pierce",
    def: 0,
    defType: "medium",
    HP: 520,
    move: 270,
    collision: 16,
    acquire: 600,
  },
};

const ARMOR = {
  small: "light",
  medium: "medium",
  large: "heavy",
  fort: "fortified",
  normal: "fortified",
  none: "unarmored",
  hero: "hero",
  divine: "divine",
};

const FIELD = {
  ua1b: "dmgplus1",
  ua1d: "dice1",
  ua1s: "sides1",
  ua1c: "cool1",
  ua1r: "rangeN1",
  ua1t: "atkType1",
  udef: "def",
  udty: "defType",
  uhpm: "HP",
  umvs: "move",
  ucol: "collision",
  uacq: "acquire",
};

const data = readFileSync(join(root, "war3map.w3u"));
let pos = 0;
const u32 = () => {
  const v = data.readUInt32LE(pos);
  pos += 4;
  return v;
};
const i32 = () => {
  const v = data.readInt32LE(pos);
  pos += 4;
  return v;
};
const f32 = () => {
  const v = data.readFloatLE(pos);
  pos += 4;
  return v;
};
const raw4 = () => {
  const s = data.toString("latin1", pos, pos + 4);
  pos += 4;
  return s;
};
const cstr = () => {
  let e = pos;
  while (data[e] !== 0) e += 1;
  const s = data.toString("utf8", pos, e);
  pos = e + 1;
  return s;
};

u32();
const objects = {};
for (let t = 0; t < 2; t += 1) {
  const count = u32();
  for (let i = 0; i < count; i += 1) {
    const base = raw4();
    const neu = raw4();
    const mods = {};
    const n = u32();
    for (let m = 0; m < n; m += 1) {
      const field = raw4();
      const kind = u32();
      let value;
      if (kind === 0) value = i32();
      else if (kind === 1 || kind === 2) value = f32();
      else if (kind === 3) value = cstr();
      else throw new Error(`kind ${kind}`);
      u32();
      mods[field] = value;
    }
    objects[neu.includes("\0") ? base : neu] = { base, mods };
  }
}

const wts = readFileSync(join(root, "war3map.wts"), "utf8");
const names = new Map();
let cur = null;
let body = [];
let inside = false;
for (const line of wts.split(/\r?\n/)) {
  const match = line.match(/^STRING (\d+)/);
  if (match) {
    if (cur != null) names.set(cur, body.join("\n").trim());
    cur = Number(match[1]);
    body = [];
    inside = false;
    continue;
  }
  if (cur != null && !inside && line.trim() === "{") {
    inside = true;
    continue;
  }
  if (cur != null && inside && line.trim() === "}") {
    names.set(cur, body.join("\n").trim());
    cur = null;
    body = [];
    inside = false;
    continue;
  }
  if (inside) body.push(line);
}

function nameOf(unam) {
  if (typeof unam === "string" && unam.startsWith("TRIGSTR_")) {
    return names.get(Number(unam.split("_")[1])) || unam;
  }
  return String(unam || "");
}

function num(value) {
  const x = Number(value);
  return Number.isInteger(x) ? x : Math.round(x * 1e5) / 1e5;
}

function combat(base, mods) {
  const stock = STOCK[base];
  if (!stock) throw new Error(`no stock ${base}`);
  const merged = { ...stock };
  for (const [field, key] of Object.entries(FIELD)) {
    if (mods[field] !== undefined && mods[field] !== "") merged[key] = mods[field];
  }
  const dice = Number(merged.dice1);
  const sides = Number(merged.sides1);
  const dmg = Number(merged.dmgplus1);
  return {
    hp: Number(merged.HP),
    armor: Number(merged.def),
    armorType: ARMOR[merged.defType],
    attackType: merged.atkType1,
    damageMin: dmg + dice,
    damageMax: dmg + dice * sides,
    cooldown: num(merged.cool1),
    range: num(merged.rangeN1),
    moveSpeed: num(merged.move),
    collision: num(merged.collision),
    acquire: num(merged.acquire),
  };
}

const barracksIds =
  "h04O,h04P,h04R,h04S,h04Q,h04T,h04U,h04V,h04W,h04X,h04Y,h04Z".split(",");
const advIds = "h050,h051,h052,h053,h054,h055,h056,h057,h05M,h059,h05A,h05B".split(",");

function sendOf(id, seller) {
  const object = objects[id];
  return {
    id,
    name: nameOf(object.mods.unam),
    seller,
    lumberCost: Number(object.mods.ulum),
    income: Number(object.mods.upoi),
    stats: combat(object.base, object.mods),
  };
}

const sends = [
  ...barracksIds.map((id) => sendOf(id, "barracks")),
  ...advIds.map((id) => sendOf(id, "advanced")),
];

const kingUpgrades = [
  {
    id: "u008",
    name: nameOf(objects.u008.mods.unam),
    lumberCost: 100,
    income: 3,
    kind: "hp",
    maxLevel: 20,
  },
  {
    id: "u009",
    name: nameOf(objects.u009.mods.unam),
    lumberCost: 100,
    income: 3,
    kind: "attack",
    maxLevel: 30,
  },
  {
    id: "u00A",
    name: nameOf(objects.u00A.mods.unam),
    lumberCost: 100,
    income: 3,
    kind: "regen",
    maxLevel: 20,
  },
];

const out = `import type { KingUpgrade, SendUnit } from "./types.js";

/** Starting lumber from war3map.j SetPlayerStateBJ(... LUMBER, 30). */
export const STARTING_LUMBER = 30;

/** Income added per successful king upgrade purchase (war3map.j King Upgrades). */
export const KING_UPGRADE_INCOME = 3;

/** Barracks / Advanced Barracks summons from war3map.w3u (ulum, upoi, combat). */
export const sends: SendUnit[] = ${JSON.stringify(sends, null, 2)};

export const kingUpgrades: KingUpgrade[] = ${JSON.stringify(kingUpgrades, null, 2)};

export const sendById: Record<string, SendUnit> = Object.fromEntries(
  sends.map((unit) => [unit.id, unit]),
);

export const kingUpgradeById: Record<string, KingUpgrade> = Object.fromEntries(
  kingUpgrades.map((upgrade) => [upgrade.id, upgrade]),
);
`;

writeFileSync(join(root, "content/src/sends.ts"), out);
console.log(`wrote ${sends.length} sends, ${kingUpgrades.length} king upgrades`);
for (const unit of sends) console.log(`${unit.id} ${unit.name} lumber=${unit.lumberCost} income=${unit.income}`);
