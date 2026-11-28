"""One-off reader for the Legion TD War v1.50c field.

Reads war3map.wpm, war3map.w3r and war3map.j from a map extract and writes
content/src/field.ts. It is not part of the game runtime.

The pathing map is 512 x 512 cells of 32 units. The sim plays on a 64-unit
grid, so every sim cell is walkable only when all four of its pathing cells
are walkable. Walls, the build zone, the spawn and the king all come from the
map; only the two crops below are chosen by hand, and both are checked to
cover the regions the map uses for player 1.
"""

from __future__ import annotations

import json
import re
import struct
import sys
from pathlib import Path

CELL = 64
SOURCE_CELL = 32
MAP_ORIGIN = (-8192, -6144)
MAP_CELLS = (512, 512)

# Pathing flags, from the Warcraft III wpm format.
NO_WALK = 0x02
NO_BUILD = 0x08

# Crops around P1's regions. Walls inside them are read from wpm.
YARD = {"originX": -6464, "originY": 2272, "cols": 40, "rows": 69}
KING = {"originX": -4608, "originY": -4160, "cols": 34, "rows": 41}

# The arm of the build zone ends at x -4032, and the mid corridor starts there.
GATE = {"minX": -4096, "minY": 2336, "maxX": -3904, "maxY": 3296}

REGIONS = (
    "1",
    "P1BuildArea",
    "LMidLeft",
    "LNoBounty",
    "LKing",
    "LKingSpawn",
    "LKingSpawnWide",
)


def half_open(rect: dict) -> dict:
    return {
        "minX": rect["minX"],
        "minY": rect["minY"],
        "maxX": rect["maxX"],
        "maxY": rect["maxY"],
    }


def center(rect: dict) -> dict:
    return {
        "x": (rect["minX"] + rect["maxX"]) / 2,
        "y": (rect["minY"] + rect["maxY"]) / 2,
    }


def parse_w3r(data: bytes) -> dict[str, dict]:
    """Regions: version, count, then four floats, a C string name, 16 fixed bytes."""
    version, count = struct.unpack_from("<ii", data, 0)
    if version not in (1, 2, 3, 4, 5):
        raise SystemExit(f"unexpected w3r version {version}")
    regions: dict[str, dict] = {}
    pos = 8
    for _ in range(count):
        left, bottom, right, top = struct.unpack_from("<ffff", data, pos)
        pos += 16
        end = data.index(b"\x00", pos)
        name = data[pos:end].decode("latin1")
        pos = end + 1
        # creation number, sound, a single byte, and the 4-byte minimap color
        pos += 13
        if name:
            regions[name] = {"minX": left, "minY": bottom, "maxX": right, "maxY": top}
    if pos != len(data):
        raise SystemExit(f"w3r parse stopped at {pos} of {len(data)}")
    return regions


def parse_wpm(data: bytes) -> tuple[int, int, bytes]:
    if data[:4] != b"MP3W":
        raise SystemExit("wpm magic is not MP3W")
    _version, width, height = struct.unpack_from("<iii", data, 4)
    if (width, height) != MAP_CELLS:
        raise SystemExit(f"expected a {MAP_CELLS} pathing map, got {width}x{height}")
    payload = data[16:]
    if len(payload) != width * height:
        raise SystemExit(f"wpm payload is {len(payload)} bytes, expected {width * height}")
    return width, height, payload


def jass_rects(jass: str) -> dict[str, dict]:
    pattern = re.compile(
        r"set\s+gg_rct_([A-Za-z0-9_]+)\s*=\s*Rect\(\s*"
        r"(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)"
    )
    found = {}
    for match in pattern.finditer(jass):
        name = match.group(1)
        left, bottom, right, top = (float(value) for value in match.groups()[1:])
        found[name] = {"minX": left, "minY": bottom, "maxX": right, "maxY": top}
    return found


class Pathing:
    def __init__(self, width: int, height: int, payload: bytes) -> None:
        self.width = width
        self.height = height
        self.payload = payload

    def flags(self, x: float, y: float) -> int:
        col = int((x - MAP_ORIGIN[0]) // SOURCE_CELL)
        row = int((y - MAP_ORIGIN[1]) // SOURCE_CELL)
        if not (0 <= col < self.width and 0 <= row < self.height):
            raise SystemExit(f"point ({x}, {y}) is outside the pathing map")
        return self.payload[row * self.width + col]

    def walkable(self, x: float, y: float) -> bool:
        return not (self.flags(x, y) & NO_WALK)

    def buildable(self, x: float, y: float) -> bool:
        return not (self.flags(x, y) & (NO_WALK | NO_BUILD))

    def arena(self, crop: dict, build_rect: dict) -> dict:
        origin_x = crop["originX"]
        origin_y = crop["originY"]
        cols = crop["cols"]
        rows = crop["rows"]
        walkable_rows = []
        buildable_rows = []
        for row in range(rows):
            walkable = []
            buildable = []
            for col in range(cols):
                x = origin_x + col * CELL
                y = origin_y + row * CELL
                # Every one of the four 32-unit sub-cells has to agree.
                samples = [
                    (x + SOURCE_CELL / 2 + sx * SOURCE_CELL, y + SOURCE_CELL / 2 + sy * SOURCE_CELL)
                    for sx in (0, 1)
                    for sy in (0, 1)
                ]
                walkable.append("1" if all(self.walkable(px, py) for px, py in samples) else "0")
                center = {"x": x + CELL / 2, "y": y + CELL / 2}
                allowed = inside(center, build_rect)
                buildable.append(
                    "1"
                    if allowed and all(self.buildable(px, py) for px, py in samples)
                    else "0"
                )
            walkable_rows.append("".join(walkable))
            buildable_rows.append("".join(buildable))
        return {
            "originX": origin_x,
            "originY": origin_y,
            "cols": cols,
            "rows": rows,
            "walkable": walkable_rows,
            "buildable": buildable_rows,
        }


def inside(point: dict, rect: dict) -> bool:
    return (
        rect["minX"] <= point["x"] <= rect["maxX"]
        and rect["minY"] <= point["y"] <= rect["maxY"]
    )


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: extract-field.py <extract-dir>")
    root = Path(sys.argv[1])
    jass = (root / "war3map.j").read_text("utf-8", errors="replace")
    w3r = parse_w3r((root / "war3map.w3r").read_bytes())
    width, height, payload = parse_wpm((root / "war3map.wpm").read_bytes())
    trig = jass_rects(jass)

    regions = {}
    for name in REGIONS:
        if name not in trig:
            raise SystemExit(f"missing gg_rct_{name} in war3map.j")
        regions[name] = trig[name]
        if name in w3r:
            a = regions[name]
            b = w3r[name]
            if any(abs(a[key] - b[key]) > 0.5 for key in ("minX", "minY", "maxX", "maxY")):
                raise SystemExit(f"w3r and jass disagree about region {name}: {a} vs {b}")

    spawn = center(regions["1"])
    mid = center(regions["LMidLeft"])
    king = center(regions["LKing"])
    king_spawn = center(regions["LKingSpawn"])
    gate = GATE
    gate_point = {"x": gate["minX"] + 32, "y": (gate["minY"] + gate["maxY"]) / 2}
    king_warp = {"x": king_spawn["x"], "y": regions["LKingSpawnWide"]["maxY"] + 32}

    for name, crop, required in (
        ("yard", YARD, ("1", "P1BuildArea", "LMidLeft")),
        ("king", KING, ("LKing", "LKingSpawnWide", "LKingSpawn")),
    ):
        x0 = crop["originX"]
        y0 = crop["originY"]
        x1 = x0 + crop["cols"] * CELL
        y1 = y0 + crop["rows"] * CELL
        for region_name in required:
            rect = regions[region_name]
            if rect["minX"] < x0 or rect["maxX"] > x1 or rect["minY"] < y0 or rect["maxY"] > y1:
                raise SystemExit(f"{name} crop {crop} does not cover region {region_name}: {rect}")

    pathing = Pathing(width, height, payload)
    build_rect = regions["P1BuildArea"]
    yard = pathing.arena(YARD, build_rect)
    king_arena = pathing.arena(KING, regions["LKing"])

    for label, point in (
        ("spawn", spawn),
        ("mid", mid),
        ("gate", gate_point),
        ("king", king),
        ("king_defend", king_spawn),
        ("king_warp", king_warp),
    ):
        if not pathing.walkable(point["x"], point["y"]):
            raise SystemExit(f"{label} point {point} is not walkable")

    build_cells = sum(row.count("1") for row in yard["buildable"])
    if build_cells == 0:
        raise SystemExit("the yard crop has no buildable cells")

    payload = {
        "cell": CELL,
        # w3u gives no building footprint. 2x2 cells is the guard-tower pathing
        # size and leaves a playable 9-tower width in the 18-cell strip.
        "footprint": 2,
        "arenas": {"yard": yard, "king": king_arena},
        "spawn": spawn,
        "spawnRect": half_open(regions["1"]),
        "yardPath": [mid, gate_point],
        "gate": gate,
        "kingWarp": king_warp,
        "king": king,
        "kingDefend": king_spawn,
        "noBounty": half_open(regions["LNoBounty"]),
        "buildArea": half_open(regions["P1BuildArea"]),
    }

    out = Path(__file__).resolve().parents[1] / "content" / "src" / "field.ts"
    out.write_text(render(payload), encoding="utf-8")
    print(f"wrote {out}")
    print(
        f"yard {yard['cols']}x{yard['rows']} buildable {build_cells} | "
        f"king {king_arena['cols']}x{king_arena['rows']}"
    )
    print(f"spawn {spawn} king {king} gate {gate_point}")


def render(payload: dict) -> str:
    body = json.dumps(payload, indent=2, ensure_ascii=False)
    # JSON is also TypeScript when the values are plain data.
    return (
        'import type { FieldData } from "./types.js";\n\n'
        "// Generated by tools/extract-field.py from Legion TD War v1.50c.\n"
        "// Rows run south to north, cells west to east. 1 means yes.\n"
        f"export const field: FieldData = {body};\n"
    )


if __name__ == "__main__":
    main()
