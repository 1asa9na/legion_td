export type {
  ArenaData,
  ArmorType,
  AttackType,
  BonusWave,
  CombatStats,
  Creep,
  FieldData,
  WorldMap,
  King,
  KingUpgrade,
  KingUpgradeKind,
  Point,
  Rect,
  SendUnit,
  Tower,
  Wave,
} from "./types.js";
export { ARMOR_COLUMN, damageBonus, damageMultiplier } from "./armor.js";
import { data } from "./data.js";
import { field } from "./field.js";
export {
  KING_UPGRADE_INCOME,
  STARTING_LUMBER,
  kingUpgradeById,
  kingUpgrades,
  sendById,
  sends,
} from "./sends.js";

export { field };

export const mech = {
  id: "mech" as const,
  builderId: data.builderId,
  sellPercent: data.sellPercent,
  towers: data.towers,
};

export const waves = data.waves;
export const bonusWave = data.bonus;
export const creeps = data.creeps;
export const king = data.king;

export const catalog = {
  race: mech.id,
  builderId: mech.builderId,
  towers: mech.towers,
  waves,
  bonusWave,
  creeps,
  king,
};
