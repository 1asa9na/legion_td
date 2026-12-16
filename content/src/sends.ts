import type { KingUpgrade, SendUnit } from "./types.js";

/** Starting lumber from war3map.j SetPlayerStateBJ(... LUMBER, 30). */
export const STARTING_LUMBER = 30;

/** Income added per successful king upgrade purchase (war3map.j King Upgrades). */
export const KING_UPGRADE_INCOME = 3;

/** Barracks / Advanced Barracks summons from war3map.w3u (ulum, upoi, combat). */
export const sends: SendUnit[] = [
  {
    "id": "h04O",
    "name": "Militia",
    "seller": "barracks",
    "lumberCost": 20,
    "income": 1,
    "stats": {
      "hp": 50,
      "armor": 0,
      "armorType": "light",
      "attackType": "normal",
      "damageMin": 5,
      "damageMax": 5,
      "cooldown": 1,
      "range": 90,
      "moveSpeed": 270,
      "collision": 8,
      "acquire": 600
    }
  },
  {
    "id": "h04P",
    "name": "Bowman",
    "seller": "barracks",
    "lumberCost": 40,
    "income": 2,
    "stats": {
      "hp": 70,
      "armor": 0,
      "armorType": "light",
      "attackType": "pierce",
      "damageMin": 5,
      "damageMax": 7,
      "cooldown": 0.9,
      "range": 400,
      "moveSpeed": 250,
      "collision": 8,
      "acquire": 600
    }
  },
  {
    "id": "h04R",
    "name": "Ghoul",
    "seller": "barracks",
    "lumberCost": 40,
    "income": 2,
    "stats": {
      "hp": 105,
      "armor": 0,
      "armorType": "medium",
      "attackType": "normal",
      "damageMin": 10,
      "damageMax": 14,
      "cooldown": 1,
      "range": 90,
      "moveSpeed": 385,
      "collision": 12,
      "acquire": 600
    }
  },
  {
    "id": "h04S",
    "name": "Warrior",
    "seller": "barracks",
    "lumberCost": 60,
    "income": 2,
    "stats": {
      "hp": 155,
      "armor": 0,
      "armorType": "heavy",
      "attackType": "normal",
      "damageMin": 21,
      "damageMax": 23,
      "cooldown": 1.3,
      "range": 90,
      "moveSpeed": 270,
      "collision": 12,
      "acquire": 600
    }
  },
  {
    "id": "h04Q",
    "name": "Whelp",
    "seller": "barracks",
    "lumberCost": 100,
    "income": 5,
    "stats": {
      "hp": 260,
      "armor": 0,
      "armorType": "light",
      "attackType": "pierce",
      "damageMin": 37,
      "damageMax": 43,
      "cooldown": 1.4,
      "range": 90,
      "moveSpeed": 270,
      "collision": 5,
      "acquire": 600
    }
  },
  {
    "id": "h04T",
    "name": "Hermit",
    "seller": "barracks",
    "lumberCost": 100,
    "income": 4,
    "stats": {
      "hp": 230,
      "armor": 0,
      "armorType": "light",
      "attackType": "magic",
      "damageMin": 25,
      "damageMax": 27,
      "cooldown": 1.1,
      "range": 250,
      "moveSpeed": 250,
      "collision": 12,
      "acquire": 600
    }
  },
  {
    "id": "h04U",
    "name": "Dino",
    "seller": "barracks",
    "lumberCost": 120,
    "income": 6,
    "stats": {
      "hp": 275,
      "armor": 0,
      "armorType": "medium",
      "attackType": "pierce",
      "damageMin": 41,
      "damageMax": 45,
      "cooldown": 1.2,
      "range": 250,
      "moveSpeed": 200,
      "collision": 24,
      "acquire": 600
    }
  },
  {
    "id": "h04V",
    "name": "Commander",
    "seller": "barracks",
    "lumberCost": 120,
    "income": 5,
    "stats": {
      "hp": 260,
      "armor": 0,
      "armorType": "fortified",
      "attackType": "pierce",
      "damageMin": 30,
      "damageMax": 32,
      "cooldown": 1.2,
      "range": 300,
      "moveSpeed": 250,
      "collision": 24,
      "acquire": 600
    }
  },
  {
    "id": "h04W",
    "name": "Furbolg",
    "seller": "barracks",
    "lumberCost": 150,
    "income": 6,
    "stats": {
      "hp": 390,
      "armor": 0,
      "armorType": "medium",
      "attackType": "normal",
      "damageMin": 36,
      "damageMax": 50,
      "cooldown": 1,
      "range": 90,
      "moveSpeed": 285,
      "collision": 24,
      "acquire": 600
    }
  },
  {
    "id": "h04X",
    "name": "Wyvern",
    "seller": "barracks",
    "lumberCost": 180,
    "income": 9,
    "stats": {
      "hp": 390,
      "armor": 0,
      "armorType": "light",
      "attackType": "pierce",
      "damageMin": 37,
      "damageMax": 43,
      "cooldown": 1,
      "range": 300,
      "moveSpeed": 270,
      "collision": 5,
      "acquire": 600
    }
  },
  {
    "id": "h04Y",
    "name": "Chariot",
    "seller": "barracks",
    "lumberCost": 200,
    "income": 10,
    "stats": {
      "hp": 260,
      "armor": 0,
      "armorType": "fortified",
      "attackType": "siege",
      "damageMin": 43,
      "damageMax": 47,
      "cooldown": 1.8,
      "range": 700,
      "moveSpeed": 270,
      "collision": 12,
      "acquire": 600
    }
  },
  {
    "id": "h04Z",
    "name": "Blood Orc",
    "seller": "barracks",
    "lumberCost": 200,
    "income": 10,
    "stats": {
      "hp": 515,
      "armor": 0,
      "armorType": "heavy",
      "attackType": "normal",
      "damageMin": 66,
      "damageMax": 72,
      "cooldown": 1.2,
      "range": 90,
      "moveSpeed": 475,
      "collision": 18,
      "acquire": 600
    }
  },
  {
    "id": "h050",
    "name": "Frost Wolf",
    "seller": "advanced",
    "lumberCost": 250,
    "income": 10,
    "stats": {
      "hp": 650,
      "armor": 0,
      "armorType": "medium",
      "attackType": "normal",
      "damageMin": 46,
      "damageMax": 54,
      "cooldown": 0.7,
      "range": 90,
      "moveSpeed": 270,
      "collision": 24,
      "acquire": 600
    }
  },
  {
    "id": "h051",
    "name": "Ice Troll",
    "seller": "advanced",
    "lumberCost": 250,
    "income": 12,
    "stats": {
      "hp": 545,
      "armor": 0,
      "armorType": "medium",
      "attackType": "pierce",
      "damageMin": 54,
      "damageMax": 62,
      "cooldown": 1.2,
      "range": 275,
      "moveSpeed": 250,
      "collision": 18,
      "acquire": 600
    }
  },
  {
    "id": "h052",
    "name": "Warlock",
    "seller": "advanced",
    "lumberCost": 300,
    "income": 15,
    "stats": {
      "hp": 585,
      "armor": 0,
      "armorType": "light",
      "attackType": "magic",
      "damageMin": 59,
      "damageMax": 67,
      "cooldown": 1.25,
      "range": 400,
      "moveSpeed": 250,
      "collision": 18,
      "acquire": 600
    }
  },
  {
    "id": "h053",
    "name": "Pandaren",
    "seller": "advanced",
    "lumberCost": 300,
    "income": 15,
    "stats": {
      "hp": 775,
      "armor": 0,
      "armorType": "heavy",
      "attackType": "normal",
      "damageMin": 82,
      "damageMax": 90,
      "cooldown": 1,
      "range": 90,
      "moveSpeed": 270,
      "collision": 24,
      "acquire": 600
    }
  },
  {
    "id": "h054",
    "name": "Dark Draenei",
    "seller": "advanced",
    "lumberCost": 300,
    "income": 12,
    "stats": {
      "hp": 740,
      "armor": 0,
      "armorType": "medium",
      "attackType": "normal",
      "damageMin": 65,
      "damageMax": 71,
      "cooldown": 0.8,
      "range": 90,
      "moveSpeed": 270,
      "collision": 12,
      "acquire": 600
    }
  },
  {
    "id": "h055",
    "name": "Ballista",
    "seller": "advanced",
    "lumberCost": 350,
    "income": 17,
    "stats": {
      "hp": 530,
      "armor": 0,
      "armorType": "medium",
      "attackType": "siege",
      "damageMin": 88,
      "damageMax": 98,
      "cooldown": 1.6,
      "range": 700,
      "moveSpeed": 270,
      "collision": 18,
      "acquire": 600
    }
  },
  {
    "id": "h056",
    "name": "Shaman",
    "seller": "advanced",
    "lumberCost": 400,
    "income": 18,
    "stats": {
      "hp": 770,
      "armor": 0,
      "armorType": "light",
      "attackType": "magic",
      "damageMin": 65,
      "damageMax": 73,
      "cooldown": 0.9,
      "range": 400,
      "moveSpeed": 250,
      "collision": 18,
      "acquire": 600
    }
  },
  {
    "id": "h057",
    "name": "Pudge",
    "seller": "advanced",
    "lumberCost": 400,
    "income": 17,
    "stats": {
      "hp": 1050,
      "armor": 0,
      "armorType": "heavy",
      "attackType": "normal",
      "damageMin": 141,
      "damageMax": 159,
      "cooldown": 1.3,
      "range": 90,
      "moveSpeed": 270,
      "collision": 24,
      "acquire": 600
    }
  },
  {
    "id": "h05M",
    "name": "Gargoyle",
    "seller": "advanced",
    "lumberCost": 450,
    "income": 22,
    "stats": {
      "hp": 920,
      "armor": 0,
      "armorType": "light",
      "attackType": "normal",
      "damageMin": 92,
      "damageMax": 102,
      "cooldown": 1,
      "range": 250,
      "moveSpeed": 270,
      "collision": 5,
      "acquire": 600
    }
  },
  {
    "id": "h059",
    "name": "Behemoth",
    "seller": "advanced",
    "lumberCost": 500,
    "income": 25,
    "stats": {
      "hp": 1420,
      "armor": 0,
      "armorType": "fortified",
      "attackType": "siege",
      "damageMin": 145,
      "damageMax": 155,
      "cooldown": 1.3,
      "range": 90,
      "moveSpeed": 270,
      "collision": 48,
      "acquire": 600
    }
  },
  {
    "id": "h05A",
    "name": "Warden",
    "seller": "advanced",
    "lumberCost": 550,
    "income": 27,
    "stats": {
      "hp": 1280,
      "armor": 0,
      "armorType": "medium",
      "attackType": "normal",
      "damageMin": 165,
      "damageMax": 183,
      "cooldown": 1.2,
      "range": 90,
      "moveSpeed": 325,
      "collision": 18,
      "acquire": 600
    }
  },
  {
    "id": "h05B",
    "name": "Kraken",
    "seller": "advanced",
    "lumberCost": 600,
    "income": 30,
    "stats": {
      "hp": 1285,
      "armor": 0,
      "armorType": "heavy",
      "attackType": "pierce",
      "damageMin": 131,
      "damageMax": 145,
      "cooldown": 1.2,
      "range": 400,
      "moveSpeed": 270,
      "collision": 48,
      "acquire": 600
    }
  }
];

export const kingUpgrades: KingUpgrade[] = [
  {
    "id": "u008",
    "name": "Upgrade King Hit Points",
    "lumberCost": 100,
    "income": 3,
    "kind": "hp",
    "maxLevel": 20
  },
  {
    "id": "u009",
    "name": "Upgrade King Attack",
    "lumberCost": 100,
    "income": 3,
    "kind": "attack",
    "maxLevel": 30
  },
  {
    "id": "u00A",
    "name": "Upgrade King Regeneration",
    "lumberCost": 100,
    "income": 3,
    "kind": "regen",
    "maxLevel": 20
  }
];

export const sendById: Record<string, SendUnit> = Object.fromEntries(
  sends.map((unit) => [unit.id, unit]),
);

export const kingUpgradeById: Record<string, KingUpgrade> = Object.fromEntries(
  kingUpgrades.map((upgrade) => [upgrade.id, upgrade]),
);
