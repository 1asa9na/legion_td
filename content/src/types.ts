export type AttackType =
  | "pierce"
  | "normal"
  | "magic"
  | "siege"
  | "chaos"
  | "hero"
  | "spells";

export type ArmorType =
  | "light"
  | "medium"
  | "heavy"
  | "fortified"
  | "unarmored"
  | "hero"
  | "divine";

export interface CombatStats {
  hp: number;
  armor: number;
  armorType: ArmorType;
  attackType: AttackType;
  damageMin: number;
  damageMax: number;
  cooldown: number;
  range: number;
  moveSpeed: number;
  collision: number;
  acquire: number;
}

export interface Tower {
  buildingId: string;
  fighterId: string;
  name: string;
  goldCost: number;
  value: number;
  sellGold: number;
  food: number;
  upgradesTo: string[];
  /** Move speed of the mobile fighter the map creates from this building. */
  moveSpeed: number;
  /** Collision radius of that fighter, in world units. */
  collision: number;
  /** Combat block of the building. Damage, armor, range and cooldown stay as the map sets them. */
  stats: CombatStats;
}

export interface Creep {
  id: string;
  name: string;
  stats: CombatStats;
}

export interface Wave {
  level: number;
  creepId: string;
  count: number;
  bounty: number;
  prepareSeconds: number;
  endRoundGold: number;
  attackType: AttackType;
  armorType: ArmorType;
  boss: boolean;
  air: boolean;
  ranged: boolean;
}

export interface King {
  id: string;
  name: string;
  stats: CombatStats;
}

export interface BonusWave {
  level: number;
  creepId: string;
  count: number;
  bounty: number;
  attackType: AttackType;
  armorType: ArmorType;
}

/** Barracks / Advanced Barracks summon. Paid in lumber; raises income by `income` (upoi). */
export interface SendUnit {
  id: string;
  name: string;
  seller: "barracks" | "advanced";
  lumberCost: number;
  /** Added to the sender's persistent income (war3map point value). */
  income: number;
  stats: CombatStats;
}

export type KingUpgradeKind = "hp" | "attack" | "regen";

/** Town king upgrade purchase. Costs lumber; each buy adds +3 income on the map. */
export interface KingUpgrade {
  id: string;
  name: string;
  lumberCost: number;
  income: number;
  kind: KingUpgradeKind;
  maxLevel: number;
}

export interface CatalogData {
  builderId: string;
  sellPercent: number;
  towers: Tower[];
  creeps: Record<string, Creep>;
  waves: Wave[];
  bonus: BonusWave;
  king: King;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * A cropped piece of the map's pathing grid.
 * `walkable` and `buildable` hold one row per line, one character per cell:
 * "1" is true, "0" is false. Rows run south to north, cells west to east.
 */
export interface ArenaData {
  originX: number;
  originY: number;
  cols: number;
  rows: number;
  walkable: readonly string[];
  buildable: readonly string[];
}

/**
 * The whole playable map, one character per cell: "0" wall, "1" walkable,
 * "2" walkable and buildable by some player. Used for drawing, not for the sim.
 */
export interface WorldMap {
  originX: number;
  originY: number;
  cols: number;
  rows: number;
  cells: readonly string[];
}

/**
 * The playing field the sim uses. Everything is in Warcraft world coordinates,
 * the same ones the map triggers pass around. P1's quarter of the map is split
 * into the yard, where the wave and the towers meet, and the king's platform.
 */
export interface FieldData {
  /** Build and movement cell, in world units. */
  cell: number;
  /** Size of a tower footprint, in cells. */
  footprint: number;
  arenas: {
    yard: ArenaData;
    king: ArenaData;
  };
  /** Where the wave appears. */
  spawn: Point;
  spawnRect: Rect;
  /** Attack-move points: the mid band, the gate on the road, then the corridor to the king. */
  yardPath: readonly Point[];
  /**
   * While a living creep is inside this rect the fighters stay on the field.
   * When none is, they are warped to the king (hull of WarpCheck1 and LWarpCheckMid).
   */
  warpZone: Rect;
  world: WorldMap;
  /** Rect on the east edge of the yard where a creep stops paying bounty. */
  gate: Rect;
  /** Where the corridor meets the king's platform. Creeps hand over to the king arena here. */
  kingWarp: Point;
  /** The king's position and the spot fighters are warped to. */
  king: Point;
  kingDefend: Point;
  /** Creeps that enter this rect stop paying bounty, as in the map. */
  noBounty: Rect;
  /** P1BuildArea, used by the client to outline the build zone. */
  buildArea: Rect;
}
