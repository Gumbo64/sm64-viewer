#!/usr/bin/env python3
"""generate_venturi_data.py -- Build Frame-0 verified Venturi Atlas Explorer dataset.

1. Refreshes `frontend/public/oss2/atlases/star120_jp.json` from the latest
   `oss2/atlases/star120_jp.json` via `oss2_viz_server.get_atlas_payload()` and
   updates its metadata in `frontend/public/oss2/index.json`.
2. Copies the latest Frame-0 verified JP 120-star master (`129,270f`) into
   `frontend/public/replays/obrrt2/jp120-live-129270.m64` (and keeps the index
   up to date without removing earlier snapshots).
3. Replays the master `.m64` from Frame 0 (zero RAM edits) in JP SM64, extracts:
   - Every star/visit in the 120-star + Grand Star run (grouping 100-coin
     companion visits like `THI:100c` = `#86 THI 100 Coins + #87 Koopa Rematch`)
     with `safe_land` pre-warp hub frame for clean WASM savestate seeking.
   - Disjoint per-star 3D trajectory segments split cleanly on `(level, area)`
     changes or single-frame teleport jumps (> 500u) — zero teleport spikes.
   - Exact real first-entry frame per Lens node in `star120_jp.json` (both
     globally across the 120-star run and per star/visit).
4. Writes compact `frontend/public/venturi/best120_trajectory.json`.
"""
import os
import sys

_VENVS = [
    "/workspaces/sm64-combined/sm64-binds-jp/python/.venv/bin/python3",
    "/workspaces/sm64-combined/sm64-binds/python/.venv/bin/python3",
]
try:
    import sm64_binds  # noqa: F401
except ImportError:
    if os.environ.get("VENTURI_GEN_REEXEC") != "1":
        for _py in _VENVS:
            if os.path.exists(_py):
                os.environ["VENTURI_GEN_REEXEC"] = "1"
                os.execv(_py, [_py, os.path.abspath(sys.argv[0])] + sys.argv[1:])
    sys.stderr.write("ERROR: sm64_binds venv not found.\n")
    sys.exit(2)

import argparse
import datetime
import importlib.util
import json
import math
import re
import shutil
import time
from pathlib import Path

VENTURI_ROOT = Path("/workspaces/sm64-combined/sm64-AI-binds/venturi")
OSS2_ROOT = VENTURI_ROOT
sys.path.insert(0, str(VENTURI_ROOT / "tools"))
sys.path.insert(0, str(VENTURI_ROOT / "tools" / "jp_port"))

try:
    from venturi_cli import (  # noqa: E402
        Emu,
        HUB_LEVELS,
        LEVEL_NAMES,
        MAIN_COURSE_LEVELS,
        load_power_on_movie,
        next_save_bits,
    )
except ImportError:
    from oss2_cli import (  # noqa: E402
        Emu,
        HUB_LEVELS,
        LEVEL_NAMES,
        MAIN_COURSE_LEVELS,
        load_power_on_movie,
        next_save_bits,
    )
import jp_core as jc  # noqa: E402

VIEWER_ROOT = Path(__file__).resolve().parent.parent
FRONTEND_PUBLIC = VIEWER_ROOT / "frontend" / "public"
OSS2_STATIC_DIR = FRONTEND_PUBLIC / "oss2"
VENTURI_DIR = FRONTEND_PUBLIC / "venturi"
REPLAYS_OBRRT2 = FRONTEND_PUBLIC / "replays" / "obrrt2"

DEFAULT_JP_MASTER = OSS2_ROOT / "runs/ds_swarm/master_live_120star_jp.m64"
DEFAULT_ATLAS_FILE = "star120_jp.json"

COURSE_FULL_NAMES = {
    "BOB": "Bob-omb Battlefield",
    "WF": "Whomp's Fortress",
    "JRB": "Jolly Roger Bay",
    "CCM": "Cool, Cool Mountain",
    "BBH": "Big Boo's Haunt",
    "HMC": "Hazy Maze Cave",
    "LLL": "Lethal Lava Land",
    "SSL": "Shifting Sand Land",
    "DDD": "Dire, Dire Docks",
    "SL": "Snowman's Land",
    "WDW": "Wet-Dry World",
    "TTM": "Tall, Tall Mountain",
    "THI": "Tiny-Huge Island",
    "TTC": "Tick Tock Clock",
    "RR": "Rainbow Ride",
    "PSS": "Princess's Secret Slide",
    "BITDW": "Bowser in the Dark World",
    "BITFS": "Bowser in the Fire Sea",
    "BITS": "Bowser in the Sky",
    "TOTWC": "Tower of the Wing Cap",
    "COTMC": "Cavern of the Metal Cap",
    "VCUTM": "Vanish Cap Under the Moat",
    "WMOTR": "Wing Mario Over the Rainbow",
    "SA": "The Secret Aquarium",
    "CASTLE": "Castle Secret Stars",
    "GRAND": "Bowser in the Sky (Final Fight)",
}

STAR_LABELS = {
    ("BOB", "0x01"): "Big Bob-omb on the Summit",
    ("BOB", "0x02"): "Footrace with Koopa the Quick",
    ("BOB", "0x04"): "Shoot to the Island in the Sky",
    ("BOB", "0x08"): "Find the 8 Red Coins",
    ("BOB", "0x10"): "Mario Wings to the Sky",
    ("BOB", "0x20"): "Behind Chain Chomp's Gate",
    ("BOB", "0x40"): "100 Coins",
    ("WF", "0x01"): "Chip Off Whomp's Block",
    ("WF", "0x02"): "To the Top of the Fortress",
    ("WF", "0x04"): "Shoot into the Wild Blue",
    ("WF", "0x08"): "Red Coins on the Floating Isle",
    ("WF", "0x10"): "Fall onto the Caged Island",
    ("WF", "0x20"): "Blast Away the Wall",
    ("WF", "0x40"): "100 Coins",
    ("JRB", "0x01"): "Plunder in the Sunken Ship",
    ("JRB", "0x02"): "Can the Eel Come Out to Play?",
    ("JRB", "0x04"): "Treasure of the Ocean Cave",
    ("JRB", "0x08"): "Red Coins on the Ship Afloat",
    ("JRB", "0x10"): "Blast to the Stone Pillar",
    ("JRB", "0x20"): "Through the Jet Stream",
    ("JRB", "0x40"): "100 Coins",
    ("CCM", "0x01"): "Slip Slidin' Away",
    ("CCM", "0x02"): "Li'l Penguin Lost",
    ("CCM", "0x04"): "Big Penguin Race",
    ("CCM", "0x08"): "Frosty Slide for 8 Red Coins",
    ("CCM", "0x10"): "Snowman's Lost His Head",
    ("CCM", "0x20"): "Wall Kicks Will Work",
    ("CCM", "0x40"): "100 Coins",
    ("BBH", "0x01"): "Go on a Ghost Hunt",
    ("BBH", "0x02"): "Ride Big Boo's Merry-Go-Round",
    ("BBH", "0x04"): "Secret of the Haunted Books",
    ("BBH", "0x08"): "Seek the 8 Red Coins",
    ("BBH", "0x10"): "Big Boo's Balcony",
    ("BBH", "0x20"): "Eye to Eye in the Secret Room",
    ("BBH", "0x40"): "100 Coins",
    ("HMC", "0x01"): "Swimming Beast in the Cavern",
    ("HMC", "0x02"): "Elevate for 8 Red Coins",
    ("HMC", "0x04"): "Metal-Head Mario Can Move!",
    ("HMC", "0x08"): "Navigating the Toxic Maze",
    ("HMC", "0x10"): "A-Maze-Ing Emergency Exit",
    ("HMC", "0x20"): "Watch for Rolling Rocks",
    ("HMC", "0x40"): "100 Coins",
    ("LLL", "0x01"): "Boil the Big Bully",
    ("LLL", "0x02"): "Bully the Bullies",
    ("LLL", "0x04"): "8-Coin Puzzle with 15 Pieces",
    ("LLL", "0x08"): "Red-Hot Log Rolling",
    ("LLL", "0x10"): "Hot-Foot-It into the Volcano",
    ("LLL", "0x20"): "Elevator Tour in the Volcano",
    ("LLL", "0x40"): "100 Coins",
    ("SSL", "0x01"): "In the Talons of the Big Bird",
    ("SSL", "0x02"): "Shining Atop the Pyramid",
    ("SSL", "0x04"): "Inside the Ancient Pyramid",
    ("SSL", "0x08"): "Stand Tall on the Four Pillars",
    ("SSL", "0x10"): "Free Flying for 8 Red Coins",
    ("SSL", "0x20"): "Pyramid Puzzle",
    ("SSL", "0x40"): "100 Coins",
    ("DDD", "0x01"): "Board Bowser's Sub",
    ("DDD", "0x02"): "Chests in the Current",
    ("DDD", "0x04"): "Pole-Jumping for Red Coins",
    ("DDD", "0x08"): "Through the Jet Stream",
    ("DDD", "0x10"): "The Manta Ray's Reward",
    ("DDD", "0x20"): "Collect the Caps...",
    ("DDD", "0x40"): "100 Coins",
    ("SL", "0x01"): "Snowman's Big Head",
    ("SL", "0x02"): "Chill with the Bully",
    ("SL", "0x04"): "In the Deep Freeze",
    ("SL", "0x08"): "Whirl from the Freezing Pond",
    ("SL", "0x10"): "Shell Shreddin' for Red Coins",
    ("SL", "0x20"): "Into the Igloo",
    ("SL", "0x40"): "100 Coins",
    ("WDW", "0x01"): "Shocking Arrow Lifts!",
    ("WDW", "0x02"): "Top o' the Town",
    ("WDW", "0x04"): "Secrets in the Shallows & Sky",
    ("WDW", "0x08"): "Quick Race Through Downtown!",
    ("WDW", "0x10"): "Express Elevator--Hurry Up!",
    ("WDW", "0x20"): "Go to Town for Red Coins",
    ("WDW", "0x40"): "100 Coins",
    ("TTM", "0x01"): "Scale the Mountain",
    ("TTM", "0x02"): "Mystery of the Monkey Cage",
    ("TTM", "0x04"): "Scary 'Shrooms, Red Coins",
    ("TTM", "0x08"): "Mysterious Mountainside",
    ("TTM", "0x10"): "Breathtaking View from Bridge",
    ("TTM", "0x20"): "Blast to the Lonely Mushroom",
    ("TTM", "0x40"): "100 Coins",
    ("THI", "0x01"): "Pluck the Piranha Flower",
    ("THI", "0x02"): "The Tip Top of the Huge Island",
    ("THI", "0x04"): "Rematch with Koopa the Quick",
    ("THI", "0x08"): "Five Itty Bitty Secrets",
    ("THI", "0x10"): "Wiggler's Red Coins",
    ("THI", "0x20"): "Make Wiggler Squirm",
    ("THI", "0x40"): "100 Coins",
    ("TTC", "0x01"): "Roll into the Cage",
    ("TTC", "0x02"): "The Pit and the Pendulums",
    ("TTC", "0x04"): "Get a Hand",
    ("TTC", "0x08"): "Stomp on the Thwomp",
    ("TTC", "0x10"): "Timed Jumps on Moving Bars",
    ("TTC", "0x20"): "Stop Time for Red Coins",
    ("TTC", "0x40"): "100 Coins",
    ("RR", "0x01"): "Cruiser Crossing the Rainbow",
    ("RR", "0x02"): "The Big House in the Sky",
    ("RR", "0x04"): "Coins Amassed in a Maze",
    ("RR", "0x08"): "Swingin' in the Breeze",
    ("RR", "0x10"): "Tricky Triangles!",
    ("RR", "0x20"): "Somewhere Over the Rainbow",
    ("RR", "0x40"): "100 Coins",
    ("PSS", "0x01"): "Slide Star (Normal)",
    ("PSS", "0x02"): "Slide Star (< 21 Seconds)",
    ("BITDW", "0x01"): "Red Coins in the Dark World",
    ("BITFS", "0x01"): "Red Coins in the Fire Sea",
    ("BITS", "0x01"): "Red Coins in the Sky",
    ("TOTWC", "0x01"): "Wing Cap Red Coins",
    ("COTMC", "0x01"): "Metal Cap Red Coins",
    ("VCUTM", "0x01"): "Vanish Cap Red Coins",
    ("WMOTR", "0x01"): "Over the Rainbow Red Coins",
    ("SA", "0x01"): "The Secret Aquarium Red Coins",
    ("CASTLE", "0x01"): "Toad Star 1 (HMC Basement)",
    ("CASTLE", "0x02"): "Toad Star 2 (Upstairs)",
    ("CASTLE", "0x04"): "Toad Star 3 (Tick Tock Clock)",
    ("CASTLE", "0x08"): "MIPS 1 (15 Stars)",
    ("CASTLE", "0x10"): "MIPS 2 (50 Stars)",
    ("GRAND", "0x01"): "Grand Star (Bowser 3)",
}

# SM64 save-file course byte index -> short course name (matches oss2_cli)
SAVE_BYTE_COURSE = {
    0x08: "CASTLE",
    0x0C: "BOB", 0x0D: "WF", 0x0E: "JRB", 0x0F: "CCM", 0x10: "BBH",
    0x11: "HMC", 0x12: "LLL", 0x13: "SSL", 0x14: "DDD", 0x15: "SL",
    0x16: "WDW", 0x17: "TTM", 0x18: "THI", 0x19: "TTC", 0x1A: "RR",
    0x1B: "BITDW", 0x1C: "BITFS", 0x1D: "BITS", 0x1E: "PSS", 0x1F: "COTMC",
    0x20: "TOTWC", 0x21: "VCUTM", 0x22: "WMOTR", 0x23: "SA",
}
COURSE_TO_SAVE_BYTE = {v: k for k, v in SAVE_BYTE_COURSE.items()}

# Course number (1..25) to save byte offset (0x0C + course - 1)
COURSE_NUM_TO_BYTE = {c: 0x0B + c for c in range(1, 25)}
COURSE_NUM_TO_BYTE[0] = 0x08


def load_jp_behaviours() -> dict[str, int]:
    """Parse JP behavior addresses from core/src/layout/jp.rs."""
    jp_rs = OSS2_ROOT / "core" / "src" / "layout" / "jp.rs"
    text = jp_rs.read_text(encoding="utf-8")
    out: dict[str, int] = {}
    for m in re.finditer(r'\(\s*0x([0-9a-fA-F_]+)\s*,\s*"([^"]+)"\s*\)', text):
        addr = int(m.group(1).replace("_", ""), 16)
        out[m.group(2)] = addr
    return out


def load_viz_server():
    path = VENTURI_ROOT / "engine" / "tools" / "venturi_viz_server.py"
    if not path.exists():
        path = VENTURI_ROOT / "oss2" / "tools" / "oss2_viz_server.py"
    spec = importlib.util.spec_from_file_location("venturi_viz_server", str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def refresh_static_atlases(atlas_files: list[str]):
    """Regenerate public/oss2/atlases/<atlas> for star120_jp.json & star120_us.json and update index.json."""
    srv = load_viz_server()
    all_meta = {a["filename"]: a for a in srv.list_atlases()}
    idx_path = OSS2_STATIC_DIR / "index.json"
    idx = json.loads(idx_path.read_text(encoding="utf-8"))
    idx["generated"] = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    atlases = [a for a in idx.get("atlases", []) if a.get("filename") not in set(atlas_files)]

    payloads = {}
    new_metas = []
    for atlas_file in atlas_files:
        if atlas_file not in all_meta:
            print(f"[atlas] WARN: {atlas_file} not found in venturi_viz_server.list_atlases(); skipping")
            continue
        payload = srv.get_atlas_payload(atlas_file=atlas_file)
        if payload.get("error"):
            raise RuntimeError(f"get_atlas_payload({atlas_file}) error: {payload['error']}")
        # Preserve backwards-compatible total_facets alongside total_lenses
        gc = payload.get("global_config")
        if isinstance(gc, dict) and "total_lenses" in gc and "total_facets" not in gc:
            gc["total_facets"] = gc["total_lenses"]
        out_path = OSS2_STATIC_DIR / "atlases" / atlas_file
        out_path.parent.mkdir(parents=True, exist_ok=True)
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, separators=(",", ":"), allow_nan=False, default=lambda o: None)

        meta = dict(all_meta[atlas_file])
        meta.pop("mtime", None)
        meta["version"] = (meta.get("params") or {}).get("version")
        meta.pop("params", None)
        if "lenses_count" in meta and "facets_count" not in meta:
            meta["facets_count"] = meta["lenses_count"]
        meta["featured"] = True
        new_metas.append(meta)
        payloads[atlas_file] = payload
        print(f"[atlas] refreshed {atlas_file}: {meta['stages_count']} stages / {meta['facets_count']} lenses")

    idx["atlases"] = new_metas + atlases
    idx_path.write_text(json.dumps(idx, separators=(",", ":")), encoding="utf-8")
    return payloads


def dist3(a, b):
    dx = a[0] - b[0]
    dy = a[1] - b[1]
    dz = a[2] - b[2]
    return math.sqrt(dx * dx + dy * dy + dz * dz)


def dist_xz(a, b):
    dx = a[0] - b[0]
    dz = a[2] - b[2]
    return math.sqrt(dx * dx + dz * dz)


def in_box(p, lo, hi):
    return lo[0] <= p[0] <= hi[0] and lo[1] <= p[1] <= hi[1] and lo[2] <= p[2] <= hi[2]


ACT_FLAG_AIR = 0x00000800
ACT_FLAG_SWIMMING = 0x00002000
ACT_FLAG_INTANGIBLE = 0x00001000
ACT_FLAG_ALLOW_FIRST_PERSON = 0x20000000
ACT_CROUCH_SLIDE = 0x0400088A
ACT_LONG_JUMP = 0x03000888
ACT_LONG_JUMP_LAND = 0x00000479
ACT_LONG_JUMP_LAND_STOP = 0x0800023B
ACT_IN_CANNON = 0x00001371
ACT_SHOT_FROM_CANNON = 0x00880898
ACT_CLIMBING_POLE = 0x00100343
ACT_HOLDING_POLE = 0x08100340
ACT_GRAB_POLE_SLOW = 0x00100341
ACT_GRAB_POLE_FAST = 0x00100342
ACT_TOP_OF_POLE_TRANSITION = 0x00100344
ACT_TOP_OF_POLE = 0x00100345
ACT_RIDING_SHELL_GROUND = 0x20810446
ACT_RIDING_SHELL_JUMP = 0x0281089A
ACT_RIDING_SHELL_FALL = 0x0081089B
ACT_RIDING_HOOT = 0x000004A8
ACT_SQUISHED = 0x0002023E
ACT_WAITING_FOR_DIALOG = 0x00001304
ACT_READING_NPC_DIALOG = 0x20001307
ACT_READING_AUTOMATIC_DIALOG = 0x20001306
ACT_STAR_DANCE_EXIT = 0x00001302
ACT_STAR_DANCE_NO_EXIT = 0x00001303
ACT_STAR_DANCE_WATER = 0x00001304
ACT_GRAND_STAR_DANCE = 0x00001909

POLE_ACTIONS = {
    ACT_HOLDING_POLE, ACT_GRAB_POLE_SLOW, ACT_GRAB_POLE_FAST,
    ACT_CLIMBING_POLE, ACT_TOP_OF_POLE_TRANSITION, ACT_TOP_OF_POLE,
}
SHELL_ACTIONS = {ACT_RIDING_SHELL_GROUND, ACT_RIDING_SHELL_JUMP, ACT_RIDING_SHELL_FALL}
TALK_ACTIONS = {ACT_WAITING_FOR_DIALOG, ACT_READING_NPC_DIALOG, ACT_READING_AUTOMATIC_DIALOG}

STAR_BHVS_NAMES = [
    "bhvStar", "bhvStarSpawnCoordinates", "bhvSpawnedStar", "bhvSpawnedStarNoLevelExit",
    "bhvHiddenRedCoinStar", "bhvBowserCourseRedCoinStar", "bhvHiddenStar",
]

# Pre-build lightweight object snapshot from raw RAM (fast, ~0.25ms per frame)
def read_objects_fast(base, addr_pool):
    objs = []
    for i in range(240):
        off = addr_pool + i * jc.OBJECT_SIZE
        af = jc.read_i16(base, off + jc.OBJ_activeFlags)
        if not (af & 0x0001):
            continue
        bhv = jc.read_u32(base, off + jc.OBJ_behavior)
        x = jc.read_f32(base, off + jc.OBJ_oPosX)
        y = jc.read_f32(base, off + jc.OBJ_oPosY)
        z = jc.read_f32(base, off + jc.OBJ_oPosZ)
        act = jc.read_i32(base, off + jc.OBJ_oAction)
        bp = jc.read_u32(base, off + jc.OBJ_oBehParams)
        val = jc.read_i32(base, off + jc.OBJ_oDamageOrCoinValue)
        objs.append((bhv, x, y, z, act, bp, val))
    return objs


def compile_atlas_nodes(root_node, bhv_map: dict[str, int]):
    """Flatten the atlas tree into a compiled list with parent indices and resolved bhv addrs."""
    nodes = []

    def resolve_bhvs(spec):
        if not spec:
            return set()
        if isinstance(spec, str):
            spec = [spec]
        out = set()
        for name in spec:
            if name in bhv_map:
                out.add(bhv_map[name])
        return out

    star_bhvs = resolve_bhvs(STAR_BHVS_NAMES)
    bhv_yellow_coin = bhv_map.get("bhvYellowCoin", 0)
    bhv_koopa = bhv_map.get("bhvKoopa", 0)
    bhv_koopa_flag = bhv_map.get("bhvKoopaRaceEndpoint", 0)
    bhv_fire_piranha = bhv_map.get("bhvFirePiranhaPlant", 0)
    bhv_wiggler = bhv_map.get("bhvWigglerHead", 0)
    bhv_blue_switch = bhv_map.get("bhvBlueCoinSwitch", 0)
    bhv_purple_switch = bhv_map.get("bhvFloorSwitchHiddenObjects", 0) | 0
    purple_bhvs = resolve_bhvs([
        "bhvFloorSwitchAnimatesObject", "bhvFloorSwitchGrills",
        "bhvFloorSwitchHardcodedModel", "bhvFloorSwitchHiddenObjects",
    ])
    cap_switch_bhvs = resolve_bhvs(["bhvCapSwitch"])
    secret_bhvs = resolve_bhvs(["bhvHiddenStarTrigger"])
    book_bhvs = resolve_bhvs(["bhvHauntedBookshelf", "bhvBookSwitch"])
    mri_bhvs = resolve_bhvs(["bhvMrI"])
    chest_bhvs = resolve_bhvs(["bhvTreasureChestBottom", "bhvTreasureChests", "bhvTreasureChestsJrb"])
    manta_bhvs = resolve_bhvs(["bhvMantaRayWaterRing", "bhvJetStreamWaterRing"])
    big_bully_bhvs = resolve_bhvs(["bhvBigBully", "bhvBigBullyWithMinions", "bhvBigChillBully"])
    bully_bhvs = resolve_bhvs(["bhvSmallBully", "bhvSmallChillBully"])
    boo_bhvs = resolve_bhvs(["bhvGhostHuntBigBoo", "bhvBalconyBigBoo", "bhvMerryGoRoundBigBoo", "bhvBooWithCage", "bhvBoo", "bhvGhostHuntBoo", "bhvMerryGoRoundBoo"])
    tuxie_bhvs = resolve_bhvs(["bhvTuxiesMother", "bhvSmallPenguin"])
    snowman_bhvs = resolve_bhvs(["bhvSnowmansBottom", "bhvSnowmansHead"])
    penguin_bhvs = resolve_bhvs(["bhvRacingPenguin"])
    whomp_bhvs = resolve_bhvs(["bhvWhompKingBoss"])
    hoot_bhvs = resolve_bhvs(["bhvHoot"])
    king_bobomb_bhvs = resolve_bhvs(["bhvKingBobomb"])
    chomp_post_bhvs = resolve_bhvs(["bhvWoodenPost"])
    mips_bhvs = resolve_bhvs(["bhvMips"])
    klepto_bhvs = resolve_bhvs(["bhvKlepto"])
    eyerok_bhvs = resolve_bhvs(["bhvEyerokBoss", "bhvEyerokHand"])
    ukiki_bhvs = resolve_bhvs(["bhvUkiki", "bhvMacroUkiki"])
    island_top_bhvs = resolve_bhvs(["bhvThiHugeIslandTop", "bhvThiTinyIslandTop"])
    clock_hand_bhvs = resolve_bhvs(["bhvClockMinuteHand", "bhvClockHourHand"])
    moneybag_bhvs = resolve_bhvs(["bhvMoneybag", "bhvMoneybagHidden"])
    cannon_bhvs = resolve_bhvs(["bhvCannon"])

    def visit(n, parent_idx):
        idx = len(nodes)
        p = n.get("params") or {}
        kind = n.get("kind", "")
        entry = {
            "idx": idx,
            "id": str(n.get("id")),
            "name": n.get("name", ""),
            "kind": kind,
            "parent": parent_idx,
            "params": p,
            "bhvs": resolve_bhvs(p.get("bhv") or p.get("while_object")),
            "needs_objs": kind not in ("Root", "Stage", "Busy", "DialogOption", "SaveMenuOption", "ActSelectOption", "Side", "CapState", "CannonFire", "CannonFlight", "CannonEnter", "PoleClimb", "ShellRide", "SquishState", "DelayedWarp", "TechThiBlj", "TechHyperWalk", "TechVcutmBasementSblj") or bool(p.get("while_object")),
        }
        nodes.append(entry)
        for ch in n.get("children") or []:
            visit(ch, idx)

    visit(root_node, -1)
    ctx = {
        "star_bhvs": star_bhvs,
        "bhv_yellow_coin": bhv_yellow_coin,
        "bhv_koopa": bhv_koopa,
        "bhv_koopa_flag": bhv_koopa_flag,
        "bhv_fire_piranha": bhv_fire_piranha,
        "bhv_wiggler": bhv_wiggler,
        "bhv_blue_switch": bhv_blue_switch,
        "purple_bhvs": purple_bhvs,
        "cap_switch_bhvs": cap_switch_bhvs,
        "secret_bhvs": secret_bhvs,
        "book_bhvs": book_bhvs,
        "mri_bhvs": mri_bhvs,
        "chest_bhvs": chest_bhvs,
        "manta_bhvs": manta_bhvs,
        "big_bully_bhvs": big_bully_bhvs,
        "bully_bhvs": bully_bhvs,
        "boo_bhvs": boo_bhvs,
        "tuxie_bhvs": tuxie_bhvs,
        "snowman_bhvs": snowman_bhvs,
        "penguin_bhvs": penguin_bhvs,
        "whomp_bhvs": whomp_bhvs,
        "hoot_bhvs": hoot_bhvs,
        "king_bobomb_bhvs": king_bobomb_bhvs,
        "chomp_post_bhvs": chomp_post_bhvs,
        "mips_bhvs": mips_bhvs,
        "klepto_bhvs": klepto_bhvs,
        "eyerok_bhvs": eyerok_bhvs,
        "ukiki_bhvs": ukiki_bhvs,
        "island_top_bhvs": island_top_bhvs,
        "clock_hand_bhvs": clock_hand_bhvs,
        "moneybag_bhvs": moneybag_bhvs,
        "cannon_bhvs": cannon_bhvs,
    }
    return nodes, ctx


def has_star_bit(course_masks: dict, course_num: int, star_idx: int) -> bool:
    cname = SAVE_BYTE_COURSE.get(COURSE_NUM_TO_BYTE.get(course_num))
    if not cname:
        return False
    return bool(course_masks.get(cname, 0) & (1 << star_idx))


def stage_matches(p, level, area, stars, keys, save_bytes, act_num):
    if p.get("level") is not None and p["level"] != level:
        return False
    if p.get("area") is not None and p["area"] != area:
        return False
    if p.get("min_stars") is not None and stars < p["min_stars"]:
        return False
    if p.get("max_stars") is not None and stars > p["max_stars"]:
        return False
    if p.get("keys") is not None and keys != p["keys"]:
        return False
    if p.get("min_keys") is not None and keys < p["min_keys"]:
        return False
    if p.get("max_keys") is not None and keys > p["max_keys"]:
        return False
    if p.get("act") is not None and act_num != p["act"]:
        return False
    for req in p.get("require_stars") or []:
        if isinstance(req, list) and len(req) == 2:
            if not has_star_bit(save_bytes, req[0], req[1]):
                return False
    for exc in p.get("exclude_stars") or []:
        if isinstance(exc, list) and len(exc) == 2:
            if has_star_bit(save_bytes, exc[0], exc[1]):
                return False
    return True


def in_lens_region(p, pos):
    c = p.get("center")
    r = p.get("radius")
    lo = p.get("min")
    hi = p.get("max")
    has_reg = (c is not None and r is not None) or (lo is not None and hi is not None)
    if not has_reg:
        return True
    if c is not None and r is not None and dist3(pos, c) < r:
        return True
    if lo is not None and hi is not None and in_box(pos, lo, hi):
        return True
    return False


def eval_node(entry, st, objs, ctx, save_bytes, act_num, keys, controllable) -> bool:
    kind = entry["kind"]
    p = entry["params"]
    pos = st["pos"]
    level = st["level"]
    area = st["area"]
    stars = st["stars"]
    coins = st["coins"]
    action = st["action"]
    fv = st["fv"]
    vy = st["vy"]
    holding = st["holding"]

    if kind == "Root":
        return True
    if kind == "Stage":
        return stage_matches(p, level, area, stars, keys, save_bytes, act_num)
    if kind == "Busy":
        return bool(st["busy"])
    if kind == "DialogOption":
        return st["dialog"] >= 0
    if kind == "SaveMenuOption":
        return bool(st["in_save_menu"])
    if kind == "ActSelectOption":
        return bool(st["act_select"])

    if kind in ("Lens", "PhaseLens"):
        if entry["bhvs"]:
            p2 = p.get("while_param2")
            if not any(o[0] in entry["bhvs"] and (p2 is None or ((o[5] >> 16) & 0xFF) == p2) for o in objs):
                return False
        if in_lens_region(p, pos):
            return True
        ps = p.get("payoff_speed")
        if ps and abs(fv) > ps:
            return True
        return False

    if kind == "RngLens":
        if p.get("level") is not None and p["level"] != level:
            return False
        if p.get("area") is not None and p["area"] != area:
            return False
        if p.get("min_coins") is not None and coins < p["min_coins"]:
            return False
        if p.get("max_coins") is not None and coins > p["max_coins"]:
            return False
        if p.get("min_stars") is not None and stars < p["min_stars"]:
            return False
        if p.get("max_stars") is not None and stars > p["max_stars"]:
            return False
        if p.get("controllable_only") and not controllable:
            return False
        if entry["bhvs"]:
            p2 = p.get("while_param2")
            if not any(o[0] in entry["bhvs"] and (p2 is None or ((o[5] >> 16) & 0xFF) == p2) for o in objs):
                return False
        return in_lens_region(p, pos)

    if kind == "Side":
        pt = p.get("point")
        r = p.get("radius", 1000.0)
        return pt is not None and dist3(pos, pt) < r

    if kind == "Near":
        r = p.get("radius", 1500.0)
        bhvs = entry["bhvs"]
        return any(o[0] in bhvs and dist3((o[1], o[2], o[3]), pos) <= r for o in objs)

    if kind == "ObjectCount":
        bhvs = entry["bhvs"]
        return any(o[0] in bhvs for o in objs)

    if kind == "StarCollect":
        md = p.get("max_dist", 1200.0)
        sb = entry["bhvs"] or ctx["star_bhvs"]
        return any(o[0] in sb and dist3((o[1], o[2], o[3]), pos) <= md for o in objs)

    if kind == "LooseCoin":
        if p.get("level") is not None and p["level"] != level:
            return False
        if p.get("area") is not None and p["area"] != area:
            return False
        if coins < p.get("min_coins", 0) or coins > p.get("max_coins", 99):
            return False
        val = p.get("value", 5)
        yc = ctx["bhv_yellow_coin"]
        return any(o[0] == yc and o[6] == val for o in objs)

    if kind == "TechThiBlj":
        if level != 13 or area != 1 or not controllable or holding:
            return False
        site = 0
        if in_box(pos, (-3000.0, -3300.0, 2800.0), (-900.0, -1800.0, 5800.0)):
            site = 1
        elif in_box(pos, (-3800.0, -700.0, 4100.0), (-2000.0, -300.0, 5050.0)):
            site = 2
        elif in_box(pos, (5200.0, -2200.0, -5200.0), (6300.0, -1350.0, -200.0)):
            site = 3
        if site == 0:
            return False
        chain = action in (ACT_LONG_JUMP, ACT_LONG_JUMP_LAND, ACT_LONG_JUMP_LAND_STOP) and fv < -1.0
        crouch = action == ACT_CROUCH_SLIDE
        hyper_exit = (not chain) and fv <= -80.0 and (action & ACT_FLAG_SWIMMING) == 0
        if not (chain or crouch or hyper_exit):
            return False
        if site == 2:
            if chain and (pos[1] > -488.0 or pos[1] < -525.0 or vy > 10.0 or (pos[0] < -2555.0 and fv > -300.0)):
                return False
            if crouch and not in_box(pos, (-2450.0, -525.0, 4700.0), (-2200.0, -488.0, 4790.0)):
                return False
        return True

    if kind == "TechHyperWalk":
        ms = p.get("min_speed", 100.0)
        if abs(fv) < ms or not controllable or holding or (action & ACT_FLAG_SWIMMING) != 0:
            return False
        return in_lens_region(p, pos)

    if kind == "TechVcutmBasementSblj":
        return abs(fv) > 55.0 and controllable

    if kind == "CapState":
        return (st["flags"] & 0x0E) != 0  # wing/metal/vanish cap

    if kind == "BlueSwitchFacet":
        if p.get("level") is not None and p["level"] != level:
            return False
        if p.get("area") is not None and p["area"] != area:
            return False
        bs = ctx["bhv_blue_switch"]
        return any(o[0] == bs and (o[4] > 0 or dist3((o[1], o[2], o[3]), pos) <= 1000.0) for o in objs)

    if kind == "PurpleSwitchPress":
        pb = ctx["purple_bhvs"]
        return any(o[0] in pb and (o[4] > 0 or dist3((o[1], o[2], o[3]), pos) <= 1000.0) for o in objs)

    if kind == "CapSwitchPress":
        cb = ctx["cap_switch_bhvs"]
        return any(o[0] in cb and (o[4] > 0 or dist3((o[1], o[2], o[3]), pos) <= 1200.0) for o in objs)

    if kind == "CannonFire":
        return action == ACT_IN_CANNON
    if kind == "CannonFlight":
        return action == ACT_SHOT_FROM_CANNON
    if kind == "CannonEnter":
        return action == ACT_IN_CANNON or any(o[0] in ctx["cannon_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= 500.0 for o in objs)
    if kind == "PoleClimb":
        return action in POLE_ACTIONS
    if kind == "ShellRide":
        return action in SHELL_ACTIONS
    if kind == "SquishState":
        return (p.get("level") is None or p["level"] == level) and action == ACT_SQUISHED
    if kind == "HootRide":
        return action == ACT_RIDING_HOOT or any(o[0] in ctx["hoot_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1200.0) for o in objs)
    if kind == "DelayedWarp":
        return (p.get("level") is None or p["level"] == level) and st["delayed_warp_op"] != 0

    if kind == "KoopaRaceReachFlag":
        kb = ctx["bhv_koopa"]
        return any(o[0] == kb and o[4] in (1, 2, 3) for o in objs)
    if kind == "KoopaRaceClaim":
        kb = ctx["bhv_koopa"]
        md = p.get("max_dist", 1200.0)
        return any(o[0] == kb and o[4] >= 3 and dist3((o[1], o[2], o[3]), pos) <= md for o in objs)
    if kind == "NpcTalk":
        bhvs = entry["bhvs"]
        p2s = p.get("param2")
        md = p.get("max_dist", 1600.0)
        return any(
            o[0] in bhvs
            and (not p2s or ((o[5] >> 16) & 0xFF) in p2s)
            and (dist3((o[1], o[2], o[3]), pos) <= md or action in TALK_ACTIONS)
            for o in objs
        )

    if kind == "FirePiranhaHit":
        fp = ctx["bhv_fire_piranha"]
        return any(o[0] == fp and dist3((o[1], o[2], o[3]), pos) <= 1400.0 for o in objs)
    if kind == "WigglerStomp":
        wg = ctx["bhv_wiggler"]
        return any(o[0] == wg and dist3((o[1], o[2], o[3]), pos) <= 1600.0 for o in objs)
    if kind == "IslandTopPound":
        return any(o[0] in ctx["island_top_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1200.0) for o in objs)
    if kind == "SecretTriggerTouch":
        return any(o[0] in ctx["secret_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= 1200.0 for o in objs)

    if kind in ("Boss", "BossHit", "BossGrabRelease"):
        bhvs = entry["bhvs"] or ctx["king_bobomb_bhvs"]
        md = p.get("max_dist", 2000.0)
        return any(o[0] in bhvs and dist3((o[1], o[2], o[3]), pos) <= md for o in objs)
    if kind in ("BooHitFromBehind", "BigBooHit"):
        md = p.get("max_dist", 1500.0)
        return any(o[0] in ctx["boo_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= md for o in objs)
    if kind == "BookPunch":
        return any(o[0] in ctx["book_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= 1000.0 for o in objs)
    if kind == "MrICircle":
        return any(o[0] in ctx["mri_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= 1400.0 for o in objs)
    if kind == "ChestOpen":
        return any(o[0] in ctx["chest_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= 1200.0 for o in objs)
    if kind == "PlatformRide":
        bhvs = entry["bhvs"]
        return any(o[0] in bhvs and dist3((o[1], o[2], o[3]), pos) <= 900.0 for o in objs)
    if kind == "WaterRingSwimThrough":
        return any(o[0] in ctx["manta_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= 1200.0 for o in objs)
    if kind == "BigBullyPushOff":
        return any(o[0] in ctx["big_bully_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1500.0) for o in objs)
    if kind == "BullyPushOff":
        return any(o[0] in ctx["bully_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1400.0) for o in objs)
    if kind == "CloneHoldFacet":
        return (p.get("level") is None or p["level"] == level) and holding
    if kind == "TuxieReturnBaby":
        return any(o[0] in ctx["tuxie_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1400.0) for o in objs)
    if kind in ("SnowmanWakeBody", "SnowmanLeadBody", "SnowmanFinish"):
        return any(o[0] in ctx["snowman_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1400.0) for o in objs)
    if kind in ("PenguinRaceTalk", "PenguinRaceWin", "PenguinRaceClaim"):
        return any(o[0] in ctx["penguin_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1600.0) for o in objs)
    if kind in ("WhompKingPound", "BossWhompFast"):
        return any(o[0] in ctx["whomp_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1600.0) for o in objs)
    if kind == "PostPound":
        return any(o[0] in ctx["chomp_post_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1400.0) for o in objs)
    if kind == "MipsCatch":
        return any(o[0] in ctx["mips_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1400.0) for o in objs)
    if kind == "KleptoHit":
        return any(o[0] in ctx["klepto_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1400.0) for o in objs)
    if kind == "PyramidPillarTouch":
        return level == 8 and area == 1 and any(abs(pos[0]) > 1500 or abs(pos[2]) > 1500 for _ in (0,))
    if kind in ("EyerokWake", "EyerokPunchEye"):
        return any(o[0] in ctx["eyerok_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= 2200.0 for o in objs)
    if kind == "ClockHand":
        c = p.get("center")
        r = p.get("radius", 1000.0)
        return c is not None and dist3(pos, c) < r
    if kind in ("UkikiToCage", "UkikiCatch"):
        return any(o[0] in ctx["ukiki_bhvs"] and dist3((o[1], o[2], o[3]), pos) <= p.get("max_dist", 1400.0) for o in objs)
    if kind == "MoneybagDupeFacet":
        c = p.get("pos") or p.get("center")
        r = p.get("radius", 900.0)
        return (p.get("level") is None or p["level"] == level) and (c is None or dist3(pos, c) < r)

    return False


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--jp-master", default=str(DEFAULT_JP_MASTER))
    ap.add_argument("--atlas", default=DEFAULT_ATLAS_FILE)
    ap.add_argument("--stride", type=int, default=2, help="normal trajectory frame stride (1 on transitions/lens hits)")
    args = ap.parse_args()

    t0 = time.time()
    master_path = Path(args.jp_master)
    if not master_path.exists():
        sys.exit(f"master .m64 not found: {master_path}")

    # 1. Refresh static star120_jp.json & star120_us.json atlas payloads
    atlas_list = [args.atlas]
    if "star120_us.json" not in atlas_list:
        atlas_list.append("star120_us.json")
    payloads = refresh_static_atlases(atlas_list)
    atlas_payload = payloads[args.atlas]
    bhv_map = load_jp_behaviours()
    nodes, ctx = compile_atlas_nodes(atlas_payload["atlas"], bhv_map)
    print(f"[atlas] compiled {len(nodes)} nodes ({len(bhv_map)} JP behaviors)")

    # 2. Replay master .m64 from Frame 0
    _rom, inputs, _problems = load_power_on_movie(str(master_path), "jp")
    n_frames = len(inputs)
    print(f"[replay] {master_path.name}: {n_frames:,} frames (JP Frame-0)")

    # Copy playable .m64 into public/replays/obrrt2/
    replay_rel = f"replays/obrrt2/jp120-live-{n_frames}.m64"
    replay_dst = FRONTEND_PUBLIC / replay_rel
    replay_dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(master_path, replay_dst)
    print(f"[replay] copied playable .m64 -> {replay_rel} ({replay_dst.stat().st_size:,} bytes)")

    emu = Emu("jp")
    A = emu.A
    base = emu.b
    addr_pool = A["gObjectPool"]
    addr_warp_op = A.get("sDelayedWarpOp")

    # Track per-frame compact state & star collection events
    frames_data = []  # (frame, level, area, x, y, z, coins, stars, act, controllable)
    star_events = []  # collected stars in order

    prev_stars = 0
    prev_masks = emu.course_masks()
    cur_masks = prev_masks
    prev_level = 0
    last_hub_safe_frame = 0
    last_course_enter_frame = 0

    node_intervals = [[] for _ in range(len(nodes))]  # list of [start_f, end_f, x, y, z, level, area]
    node_active_prev = [False] * len(nodes)
    active_now = [False] * len(nodes)

    grand_star_frame = None

    for f_idx, inp in enumerate(inputs):
        emu.step(inp)
        f = f_idx + 1
        st_obj = emu.st
        level = int(st_obj.level)
        area = int(st_obj.area)
        pos = st_obj.pos
        x, y, z = float(pos[0]), float(pos[1]), float(pos[2])
        coins = int(st_obj.coins)
        stars = int(st_obj.stars)
        action = int(st_obj.action)
        fv = float(st_obj.fvel)
        vy = float(st_obj.vel[1])
        flags = int(st_obj.flags)
        dialog = int(st_obj.dialog)
        busy = bool(st_obj.busy())
        act_select = bool(st_obj.act_select)
        in_save_menu = bool(st_obj.in_save_menu())
        holding = bool(st_obj.held_obj)
        act_num = int(st_obj.act)
        delayed_warp_op = int(jc.read_i16(base, addr_warp_op)) if addr_warp_op else 0

        sflags = int(st_obj.save_flags)
        keys = (1 if (sflags & 0x10) else 0) + (1 if (sflags & 0x20) else 0)
        if sflags & 0x40:
            keys = max(keys, 1)
        if sflags & 0x80:
            keys = max(keys, 2)

        controllable = (not busy) and (not act_select) and (not in_save_menu) and (dialog < 0) and (delayed_warp_op == 0)

        frames_data.append((f, level, area, round(x), round(y), round(z), coins, stars, act_num, controllable, action, act_select))

        if level in HUB_LEVELS and controllable and f > 200:
            last_hub_safe_frame = f

        if level != prev_level:
            if level not in HUB_LEVELS and level != 1:
                last_course_enter_frame = f
            prev_level = level

        if stars != prev_stars:
            cur_masks = emu.course_masks()
            bits = next_save_bits(prev_masks, cur_masks)
            if not bits:
                bits = [{"course": LEVEL_NAMES.get(level, f"L{level}"), "mask": 1}]
            for b in bits:
                star_events.append({
                    "star_num": len(star_events) + 1,
                    "course": b["course"],
                    "bit": f"{b['mask']:#04x}",
                    "frame": f,
                    "level": level,
                    "area": area,
                    "enter_frame": last_course_enter_frame if level not in HUB_LEVELS else max(1, f - 400),
                    "safe_land": last_hub_safe_frame if last_hub_safe_frame < f else max(0, f - 500),
                })
            prev_stars = stars
            prev_masks = cur_masks

        if grand_star_frame is None and level == 34 and action == ACT_GRAND_STAR_DANCE:
            grand_star_frame = f
            star_events.append({
                "star_num": len(star_events) + 1,
                "course": "GRAND",
                "bit": "0x01",
                "frame": f,
                "level": level,
                "area": area,
                "enter_frame": last_course_enter_frame if last_course_enter_frame > 0 else max(1, f - 2000),
                "safe_land": last_hub_safe_frame if last_hub_safe_frame < f else max(0, f - 2000),
            })

        objs = read_objects_fast(base, addr_pool)
        st_dict = {
            "pos": pos, "level": level, "area": area, "stars": stars,
            "coins": coins, "action": action, "fv": fv, "vy": vy,
            "flags": flags, "dialog": dialog, "busy": busy,
            "act_select": act_select, "in_save_menu": in_save_menu,
            "holding": holding, "delayed_warp_op": delayed_warp_op,
        }
        for i, entry in enumerate(nodes):
            pidx = entry["parent"]
            if pidx >= 0 and not active_now[pidx]:
                act_ok = False
            else:
                act_ok = eval_node(entry, st_dict, objs, ctx, cur_masks, act_num, keys, controllable)
            active_now[i] = act_ok
            if act_ok:
                if not node_active_prev[i]:
                    node_intervals[i].append([f, f, round(x), round(y), round(z), level, area])
                else:
                    node_intervals[i][-1][1] = f
            node_active_prev[i] = act_ok

        if f % 25000 == 0:
            print(f"  ... f={f:,}/{n_frames:,} ({stars}★, {time.time() - t0:.1f}s)")

    if grand_star_frame is None:
        # Fallback: end of movie in Bowser 3 (L34)
        last = frames_data[-1]
        grand_star_frame = last[0]
        star_events.append({
            "star_num": len(star_events) + 1,
            "course": "GRAND",
            "bit": "0x01",
            "frame": last[0],
            "level": last[1],
            "area": last[2],
            "enter_frame": last_course_enter_frame,
            "safe_land": last_hub_safe_frame,
        })

    print(f"[replay] done in {time.time() - t0:.1f}s: {len(star_events)} star events (120★ + Grand@{grand_star_frame})")

    # 3. Group star events into visits cleanly!
    # Two consecutive stars collected during the same course visit (no Castle Hub in between)
    # are merged into a single visit (e.g. THI:100c + THI:0x04 -> id="THI:100c").
    visits = []
    i = 0
    while i < len(star_events):
        ev = star_events[i]
        group = [ev]
        # Check if next star(s) occur in the same course without returning to a hub
        while i + 1 < len(star_events):
            nxt = star_events[i + 1]
            if ev["course"] == nxt["course"] and ev["level"] not in HUB_LEVELS:
                # Check if Mario went to Castle Hub between ev['frame'] and nxt['frame']
                went_hub = any(
                    frames_data[k][1] in HUB_LEVELS
                    for k in range(ev["frame"], min(nxt["frame"], len(frames_data)))
                )
                if not went_hub:
                    group.append(nxt)
                    i += 1
                    continue
            break

        first_ev = group[0]
        last_ev = group[-1]
        course = first_ev["course"]

        # Determine exact visit start/end frames inside the course (or hub window for Castle secret stars)
        if first_ev["level"] in HUB_LEVELS:
            # Castle Toad / MIPS star: stay strictly inside the hub (level, area) where the star is collected
            prev_end = visits[-1]["end_frame"] if visits else 1
            lo_bound = max(prev_end, first_ev["frame"] - 600)
            k = first_ev["frame"] - 1
            while (
                k > lo_bound
                and frames_data[k - 1][1] == first_ev["level"]
                and frames_data[k - 1][2] == first_ev["area"]
            ):
                k -= 1
            v_start = k + 1
            e = last_ev["frame"]
            while (
                e < min(n_frames, last_ev["frame"] + 30)
                and frames_data[e][1] == last_ev["level"]
                and frames_data[e][2] == last_ev["area"]
            ):
                e += 1
            v_end = e
            safe_land = max(0, v_start - 10)
        else:
            # Walk backward from first_ev['frame'] to find the first frame in this course
            k = first_ev["frame"] - 1
            while k > 0 and frames_data[k - 1][1] not in HUB_LEVELS and frames_data[k - 1][1] != 1:
                k -= 1
            # Advance past Act-Select / pre-spawn action 0x1300 frames so visit starts cleanly at spawn
            while k + 1 < first_ev["frame"] and (frames_data[k][11] or frames_data[k][10] == 0x1300):
                k += 1
            v_start = k + 1
            # Walk forward from last_ev['frame'] up to star dance end / course exit (capped +120f)
            e = last_ev["frame"]
            while e < min(n_frames, last_ev["frame"] + 150) and frames_data[e][1] not in HUB_LEVELS:
                e += 1
            v_end = e
            # Find last controllable hub frame strictly before v_start
            sl = max(0, v_start - 100)
            for back in range(v_start - 1, max(0, v_start - 900), -1):
                if frames_data[back][1] in HUB_LEVELS and frames_data[back][9]:
                    sl = frames_data[back][0]
                    break
            safe_land = sl

        has_100c = any(g["bit"] == "0x40" for g in group)
        if has_100c:
            visit_id = f"{course}:100c"
        elif len(group) == 1:
            visit_id = f"{course}:{first_ev['bit']}"
        else:
            visit_id = f"{course}:{first_ev['bit']}+{last_ev['bit']}"

        # Ensure unique visit_id
        existing_ids = {v["id"] for v in visits}
        if visit_id in existing_ids:
            visit_id = f"{visit_id}_{first_ev['star_num']}"

        star_nums = [g["star_num"] for g in group]
        star_names = [STAR_LABELS.get((g["course"], g["bit"]), f"{g['course']} {g['bit']}") for g in group]
        if len(group) == 1:
            short_title = f"#{star_nums[0]} {course}: {star_names[0]}"
        elif has_100c:
            comp = [STAR_LABELS.get((g["course"], g["bit"]), g["bit"]) for g in group if g["bit"] != "0x40"]
            comp_str = " + ".join(comp) if comp else ""
            short_title = f"#{star_nums[0]}-{star_nums[-1]} {course} 100c" + (f" + {comp_str}" if comp_str else "")
        else:
            short_title = f"#{star_nums[0]}-{star_nums[-1]} {course}: " + " + ".join(star_names)

        # Find all distinct (level, area) pairs visited in order + star count span
        areas_seen = []
        v_min_stars = 999
        v_max_stars = 0
        for idx_f in range(v_start - 1, min(v_end, len(frames_data))):
            fd = frames_data[idx_f]
            la = (fd[1], fd[2])
            if la not in areas_seen and fd[1] != 1:
                areas_seen.append(la)
            if fd[7] < v_min_stars:
                v_min_stars = fd[7]
            if fd[7] > v_max_stars:
                v_max_stars = fd[7]
        if v_min_stars > v_max_stars:
            v_min_stars = v_max_stars = 0
        primary_level, primary_area = areas_seen[0] if areas_seen else (first_ev["level"], first_ev["area"])

        visits.append({
            "id": visit_id,
            "course": course,
            "course_name": COURSE_FULL_NAMES.get(course, course),
            "title": short_title,
            "is_100c": has_100c,
            "is_hub": False,
            "star_nums": star_nums,
            "min_stars": v_min_stars,
            "max_stars": v_max_stars,
            "stars": [
                {
                    "num": g["star_num"],
                    "course": g["course"],
                    "bit": g["bit"],
                    "name": STAR_LABELS.get((g["course"], g["bit"]), g["bit"]),
                    "frame": g["frame"],
                    "level": g["level"],
                    "area": g["area"],
                }
                for g in group
            ],
            "level": primary_level,
            "area": primary_area,
            "areas": [[la[0], la[1]] for la in areas_seen],
            "start_frame": v_start,
            "end_frame": v_end,
            "safe_land": safe_land,
            "duration": v_end - v_start + 1,
        })
        i += 1

    # 3b. Extract Hub / Castle / Bowser / Non-Star Transit Passes!
    # Every contiguous span outside star visits (CastleGrounds, Lobby, Courtyard,
    # Basement, Upstairs, VCutM SBLJ, Bowser2 Key 2 fight, etc.) becomes a real
    # selectable pass with exact trajectories, star-count window, and Lens hits!
    covered_frames = set()
    for v in visits:
        for ff in range(v["start_frame"], v["end_frame"] + 1):
            covered_frames.add(ff)

    HUB_AREA_META = {
        (16, 1): ("CG", "Castle Grounds"),
        (6, 1): ("LOBBY", "Castle Lobby"),
        (6, 2): ("UPSTAIRS", "Castle Upstairs"),
        (6, 3): ("BASEMENT", "Castle Basement"),
        (26, 1): ("COURTYARD", "Castle Courtyard"),
        (30, 1): ("BOWSER1", "Bowser 1"),
        (33, 1): ("BOWSER2", "Bowser 2"),
        (34, 1): ("BOWSER3", "Bowser 3"),
        (18, 1): ("VCUTM_SBLJ", "VCutM SBLJ"),
    }

    def short_visit_label(v):
        if v["course"] == "GRAND":
            return "Grand Star"
        nums = v["star_nums"]
        tag = f"#{nums[0]}" if len(nums) == 1 else f"#{nums[0]}-{nums[-1]}"
        return f"{tag} {v['course']}" + (" 100c" if v["is_100c"] else "")

    TRANSIT_LEVELS = set(HUB_LEVELS) | {30, 33, 34}
    raw_passes = []
    cur_pass = None
    for fd in frames_data:
        f_num, lv, ar = fd[0], fd[1], fd[2]
        is_transit = (lv in TRANSIT_LEVELS) or (lv == 18 and fd[7] >= 33)
        if f_num in covered_frames or not is_transit or fd[11] or fd[10] == 0x1300:
            if cur_pass is not None:
                raw_passes.append(cur_pass)
                cur_pass = None
            continue
        # Skip pre-title / boot frames before Mario spawns in Castle Grounds (x=0,y=0,z=0 action=0)
        if f_num < 120 and fd[3] == 0 and fd[4] == 0 and fd[5] == 0:
            continue
        if (
            cur_pass is None
            or cur_pass["level"] != lv
            or cur_pass["area"] != ar
            or (f_num - cur_pass["end_frame"]) > 15
        ):
            if cur_pass is not None:
                raw_passes.append(cur_pass)
            cur_pass = {
                "level": lv,
                "area": ar,
                "start_frame": f_num,
                "end_frame": f_num,
                "min_stars": fd[7],
                "max_stars": fd[7],
                "count": 1,
            }
        else:
            cur_pass["end_frame"] = f_num
            if fd[7] < cur_pass["min_stars"]:
                cur_pass["min_stars"] = fd[7]
            if fd[7] > cur_pass["max_stars"]:
                cur_pass["max_stars"] = fd[7]
            cur_pass["count"] += 1
    if cur_pass is not None:
        raw_passes.append(cur_pass)

    hub_passes = []
    pass_counter: dict[str, int] = {}
    for rp in raw_passes:
        if rp["count"] < 5:
            continue
        lv, ar = rp["level"], rp["area"]
        ps, pe = rp["start_frame"], rp["end_frame"]
        code, area_label = HUB_AREA_META.get((lv, ar), (LEVEL_NAMES.get(lv, f"L{lv}"), LEVEL_NAMES.get(lv, f"L{lv}")))
        pass_counter[code] = pass_counter.get(code, 0) + 1
        p_idx = pass_counter[code]
        pass_id = f"HUB:{code}:{p_idx}"

        # Identify neighboring star visits for intuitive human-readable title
        prev_v = None
        next_v = None
        for v in visits:
            if v["end_frame"] <= ps:
                prev_v = v
            elif v["start_frame"] >= pe and next_v is None:
                next_v = v
                break

        st_tag = f"★{rp['min_stars']}" if rp["min_stars"] == rp["max_stars"] else f"★{rp['min_stars']}–{rp['max_stars']}"
        if lv == 33:
            title = f"Bowser 2 · Key 2 Fight ({st_tag})"
        elif lv == 18 and rp["min_stars"] >= 33:
            title = f"VCutM SBLJ · Basement Skip ({st_tag})"
        elif prev_v is None and next_v is not None:
            title = f"{area_label} · Boot → {short_visit_label(next_v)} ({st_tag})"
        elif prev_v is not None and next_v is not None:
            title = f"{area_label} · {short_visit_label(prev_v)} → {short_visit_label(next_v)} ({st_tag})"
        elif prev_v is not None:
            title = f"{area_label} · After {short_visit_label(prev_v)} ({st_tag})"
        else:
            title = f"{area_label} · Pass #{p_idx} ({st_tag})"

        # Safe land checkpoint for live WASM seek
        sl = max(0, ps - 10)
        for back in range(ps - 1, max(0, ps - 600), -1):
            if frames_data[back][1] in HUB_LEVELS and frames_data[back][9]:
                sl = frames_data[back][0]
                break

        hub_passes.append({
            "id": pass_id,
            "course": code,
            "course_name": area_label,
            "title": title,
            "is_100c": False,
            "is_hub": True,
            "star_nums": [],
            "min_stars": rp["min_stars"],
            "max_stars": rp["max_stars"],
            "stars": [],
            "level": lv,
            "area": ar,
            "areas": [[lv, ar]],
            "start_frame": ps,
            "end_frame": pe,
            "safe_land": sl,
            "duration": pe - ps + 1,
        })

    all_entries = visits + hub_passes
    print(f"[passes] extracted {len(hub_passes)} hub/castle/Bowser transit passes alongside {len(visits)} star visits")

    # 4. Compute exact per-Lens first-entry frames (global + per-visit + per-hub-pass)
    frame_to_visit = {}
    for v in all_entries:
        for ff in range(v["start_frame"], v["end_frame"] + 1):
            frame_to_visit[ff] = v["id"]

    # Collect critical frames (lens first entries) so trajectory ALWAYS includes exact vertex for every Lens jump!
    critical_frames = set()
    lens_hits = {}
    hit_count = 0
    for idx_n, entry in enumerate(nodes):
        ivs = node_intervals[idx_n]
        if not ivs:
            continue
        hit_count += 1
        g0 = ivs[0]
        total_f = sum(iv[1] - iv[0] + 1 for iv in ivs)
        g_star = frame_to_visit.get(g0[0])
        critical_frames.add(g0[0])

        per_star = {}
        for v in all_entries:
            vs, ve = v["start_frame"], v["end_frame"]
            # Find earliest frame in any interval overlapping [vs, ve]
            best_f = None
            best_pos = None
            best_la = None
            v_frames = 0
            for iv in ivs:
                if iv[1] < vs:
                    continue
                if iv[0] > ve:
                    break
                ov_s = max(iv[0], vs)
                ov_e = min(iv[1], ve)
                v_frames += ov_e - ov_s + 1
                if best_f is None:
                    best_f = ov_s
                    fd = frames_data[ov_s - 1]
                    best_pos = [fd[3], fd[4], fd[5]]
                    best_la = (fd[1], fd[2])
            if best_f is not None:
                critical_frames.add(best_f)
                per_star[v["id"]] = {
                    "f": best_f,
                    "p": best_pos,
                    "l": best_la[0],
                    "a": best_la[1],
                    "n": v_frames,
                }

        lens_hits[entry["id"]] = {
            "name": entry["name"],
            "kind": entry["kind"],
            "f": g0[0],
            "p": [g0[2], g0[3], g0[4]],
            "l": g0[5],
            "a": g0[6],
            "star": g_star,
            "n": total_f,
            "by_star": per_star,
        }

    # 5. Build disjoint per-star and per-hub-pass trajectory segments!
    # Break segment whenever (level, area) changes OR single-frame 3D distance > 500u.
    stride = max(1, args.stride)
    hub_stride = max(stride, 3)
    total_pts = 0
    total_segs = 0
    for v in all_entries:
        vs, ve = v["start_frame"], v["end_frame"]
        star_frames = {s["frame"] for s in v.get("stars") or []}
        v_stride = hub_stride if v.get("is_hub") else stride
        segs = []
        cur = None
        prev_fd = None

        for ff in range(vs, ve + 1):
            fd = frames_data[ff - 1]
            f_num, lv, ar, x, y, z, coins, stars = fd[0], fd[1], fd[2], fd[3], fd[4], fd[5], fd[6], fd[7]
            if lv == 1:
                continue
            need_break = False
            if cur is None:
                need_break = True
            elif lv != cur["l"] or ar != cur["a"]:
                need_break = True
            elif prev_fd is not None:
                dx = x - prev_fd[3]
                dy = y - prev_fd[4]
                dz = z - prev_fd[5]
                if dx * dx + dy * dy + dz * dz > 500.0 * 500.0:
                    need_break = True

            if need_break:
                # Ensure previous segment includes its exact final frame before breaking
                if cur is not None and prev_fd is not None:
                    last_f = cur["pts"][-6] if cur["pts"] else -1
                    if last_f != prev_fd[0]:
                        cur["pts"].extend([prev_fd[0], prev_fd[3], prev_fd[4], prev_fd[5], prev_fd[6], prev_fd[7]])
                        cur["ef"] = prev_fd[0]
                cur = {"l": lv, "a": ar, "sf": f_num, "ef": f_num, "pts": []}
                segs.append(cur)
                must_keep = True
            else:
                must_keep = (
                    ff == ve
                    or ff in star_frames
                    or ff in critical_frames
                    or ((ff - vs) % v_stride == 0)
                )

            if must_keep:
                cur["pts"].extend([f_num, x, y, z, coins, stars])
                cur["ef"] = f_num
            prev_fd = fd

        # Ensure final point of last segment is present
        if cur is not None and prev_fd is not None:
            last_f = cur["pts"][-6] if cur["pts"] else -1
            if last_f != prev_fd[0]:
                cur["pts"].extend([prev_fd[0], prev_fd[3], prev_fd[4], prev_fd[5], prev_fd[6], prev_fd[7]])
                cur["ef"] = prev_fd[0]

        # Drop empty 0-point segments
        segs = [s for s in segs if len(s["pts"]) >= 6]
        v["segments"] = segs
        total_segs += len(segs)
        total_pts += sum(len(s["pts"]) // 6 for s in segs)

    # Drop any hub pass that yielded 0 segments
    hub_passes = [p for p in hub_passes if p.get("segments")]

    default_star = "THI:100c" if any(v["id"] == "THI:100c" for v in visits) else visits[0]["id"]

    out_obj = {
        "version": "jp",
        "atlas": args.atlas,
        "generated": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "replay": {
            "name": f"JP 120★ Live Master ({n_frames:,}f)",
            "file": replay_rel,
            "frames": n_frames,
            "stars": 120,
            "grand_star_frame": grand_star_frame,
            "version": "jp",
        },
        "default_star": default_star,
        "stride": stride,
        "stars": visits,
        "hub_passes": hub_passes,
        "lens_hits": lens_hits,
    }

    VENTURI_DIR.mkdir(parents=True, exist_ok=True)
    out_path = VENTURI_DIR / "best120_trajectory.json"
    out_text = json.dumps(out_obj, separators=(",", ":"), allow_nan=False)
    out_path.write_text(out_text, encoding="utf-8")
    size_mb = len(out_text.encode("utf-8")) / (1024 * 1024)

    print(f"\n[venturi] wrote {out_path} ({size_mb:.2f} MB)")
    print(f"[venturi] visits={len(visits)} hub_passes={len(hub_passes)} segments={total_segs} pts={total_pts:,} lenses_hit={hit_count}/{len(nodes)}")

    # Print THI:100c summary for verification
    thi = next((v for v in visits if v["id"] == "THI:100c"), None)
    if thi:
        print(f"\n=== THI:100c Summary ===")
        print(f"  title: {thi['title']}")
        print(f"  frames: {thi['start_frame']}..{thi['end_frame']} ({thi['duration']}f), safe_land={thi['safe_land']}")
        print(f"  areas: {thi['areas']}, segments: {len(thi['segments'])}")
        for si, sg in enumerate(thi["segments"]):
            print(f"    seg[{si}] L{sg['l']}A{sg['a']} f={sg['sf']}..{sg['ef']} ({len(sg['pts'])//6} pts)")
        print("  THI lenses hit inside THI:100c:")
        for nid, lh in lens_hits.items():
            if "THI:100c" in lh["by_star"]:
                bs = lh["by_star"]["THI:100c"]
                print(f"    id={nid:>3} {lh['name']:24s} ({lh['kind']:18s}) f={bs['f']} L{bs['l']}A{bs['a']} pos={bs['p']} ({bs['n']}f)")


if __name__ == "__main__":
    main()
