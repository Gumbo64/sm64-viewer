#!/usr/bin/env python3
"""generate_route_gates.py -- Measure Frame-0 RNG, GlobalTimer, Camera, and structural gates
+ exact 3D critical divergence coordinates (rng_crit, gt_crit) + RngLens choke spheres +
mined 0f manip spots for BOTH US 7310M (128,808f) and JP 120-star Live Master (129,270f).

Outputs compact `frontend/public/venturi/route_gates.json` for the Venturi 3D Route Viewer
Routes & Gates tab & 3D gate overlay.
Uses `multiprocessing` with `spawn` (max 4 workers) under `nice -n 10`.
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
    if os.environ.get("VENTURI_GATES_REEXEC") != "1":
        for _py in _VENVS:
            if os.path.exists(_py):
                os.environ["VENTURI_GATES_REEXEC"] = "1"
                os.execv(_py, [_py, os.path.abspath(sys.argv[0])] + sys.argv[1:])
    sys.stderr.write("ERROR: sm64_binds venv not found.\n")
    sys.exit(2)

import argparse
import ctypes
import datetime
import glob
import json
import math
import multiprocessing as mp
import random
import re
import time
from pathlib import Path

VENTURI_ROOT = Path("/workspaces/sm64-combined/sm64-AI-binds/venturi")
sys.path.insert(0, str(VENTURI_ROOT / "tools"))

from venturi_cli import (  # noqa: E402
    Emu,
    HUB_LEVELS,
    LEVEL_NAMES,
    load_power_on_movie,
    next_save_bits,
)

VIEWER_ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = VIEWER_ROOT / "frontend" / "public" / "venturi" / "route_gates.json"

DEFAULT_US_M64 = Path("/workspaces/sm64-combined/sm64-binds-jp/tas/tasvideos-7310M-120star.m64")
DEFAULT_JP_M64 = VENTURI_ROOT / "runs/ds_swarm/master_live_120star_jp.m64"
US_PHASE_CACHE = VENTURI_ROOT / "runs/ds_swarm/us_backport/us_7310m_phase_rng_cache.json"
GPU_GATES_DIR = VENTURI_ROOT / "runs/gpu_gates"
RNG_TOGGLES_DIR = VENTURI_ROOT / "tools/tas120_explore/rng_toggles"
ATLAS_DIR = VENTURI_ROOT / "engine/atlases"

ACT_GRAND_STAR_DANCE = 0x00001909
DGT_OFFSETS = [-1, -2, -4, -8, -16, -32, -64]
RNG_TRIALS = 20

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

BIT_TO_TAG = {
    "0x01": "S1",
    "0x02": "S2",
    "0x04": "S3",
    "0x08": "S4",
    "0x10": "S5",
    "0x20": "S6",
    "0x40": "100c",
}


def course_star_code(course: str, bit: str) -> str:
    if course == "GRAND":
        return "GRAND"
    if course == "CASTLE":
        return {
            "0x01": "TOAD1",
            "0x02": "TOAD2",
            "0x04": "TOAD3",
            "0x08": "MIPS1",
            "0x10": "MIPS2",
        }.get(bit, f"CASTLE:{bit}")
    return f"{course}:{BIT_TO_TAG.get(bit, bit)}"


def read_u16(base: int, addr: int) -> int:
    return int(ctypes.c_uint16.from_address(base + addr).value)


def write_u16(base: int, addr: int, val: int) -> None:
    ctypes.c_uint16.from_address(base + addr).value = val & 0xFFFF


def read_i16(base: int, addr: int) -> int:
    return int(ctypes.c_int16.from_address(base + addr).value)


def write_u32(base: int, addr: int, val: int) -> None:
    ctypes.c_uint32.from_address(base + addr).value = val & 0xFFFFFFFF


def load_gpu_basins() -> list[dict]:
    out = []
    if not GPU_GATES_DIR.exists():
        return out
    patterns = [
        str(GPU_GATES_DIR / "basin_*.json"),
        str(GPU_GATES_DIR / "basins" / "*.json"),
    ]
    for pat in patterns:
        for fp in sorted(glob.glob(pat)):
            try:
                d = json.loads(Path(fp).read_text(encoding="utf-8"))
                d["_file"] = Path(fp).name
                d["_is_mid"] = ("sweet_spot" in d) or ("_mid" in Path(fp).name)
                out.append(d)
            except Exception:
                pass
    return out


def load_us_phase_cache() -> list[dict]:
    if not US_PHASE_CACHE.exists():
        return []
    try:
        return json.loads(US_PHASE_CACHE.read_text(encoding="utf-8")).get("visits", [])
    except Exception:
        return []


def load_rng_lenses(rom: str) -> list[dict]:
    """Extract all RngLens choke spheres from star120_{jp,us}.json."""
    fp = ATLAS_DIR / f"star120_{rom}.json"
    if not fp.exists():
        return []
    raw = json.loads(fp.read_text(encoding="utf-8"))
    out = []

    def walk(node, stage_info=None):
        st = stage_info
        if node.get("kind") == "Stage":
            p = node.get("params") or {}
            st = {
                "name": node.get("name"),
                "level": p.get("level"),
                "area": p.get("area"),
                "min_stars": p.get("min_stars"),
                "max_stars": p.get("max_stars"),
            }
        if node.get("kind") == "RngLens":
            p = node.get("params") or {}
            has_aabb = isinstance(p.get("min"), list) and len(p["min"]) == 3 and isinstance(p.get("max"), list) and len(p["max"]) == 3
            aabb_min = [round(float(x)) for x in p["min"]] if has_aabb else None
            aabb_max = [round(float(x)) for x in p["max"]] if has_aabb else None
            c = p.get("center")
            if not c and has_aabb:
                c = [
                    round((aabb_min[0] + aabb_max[0]) * 0.5),
                    round((aabb_min[1] + aabb_max[1]) * 0.5),
                    round((aabb_min[2] + aabb_max[2]) * 0.5),
                ]
            r = p.get("radius")
            if r is None and has_aabb:
                r = round(max(abs(aabb_max[i] - aabb_min[i]) for i in range(3)) * 0.5)
            lv = p.get("level") if p.get("level") is not None else (st["level"] if st else None)
            ar = p.get("area") if p.get("area") is not None else (st["area"] if st else 1)
            tseeds = p.get("target_seeds") or []
            out.append({
                "name": node.get("name"),
                "stage": st["name"] if st else None,
                "level": lv,
                "area": ar if ar is not None else 1,
                "shape": "box" if has_aabb else "sphere",
                "min": aabb_min,
                "max": aabb_max,
                "center": [round(float(x)) for x in c] if isinstance(c, list) and len(c) == 3 else None,
                "radius": round(float(r)) if r is not None else 400,
                "min_stars": p.get("min_stars") if p.get("min_stars") is not None else (st["min_stars"] if st else None),
                "max_stars": p.get("max_stars") if p.get("max_stars") is not None else (st["max_stars"] if st else None),
                "target_seeds": [f"{int(s):#06x}" for s in tseeds[:12]],
                "target_seed_count": len(tseeds),
                "gt_mod": p.get("gt_mod"),
                "doc": node.get("doc") or "",
            })
        for ch in node.get("children") or []:
            walk(ch, st)

    walk(raw.get("atlas") or {})
    return out


_SEG_LA_RE = re.compile(r"L(\d+)A(\d+)")


def load_manip_spots(rom: str, trace: list) -> list[dict]:
    """Load mined 0f manip spots from gpu_gates/bank_*.json and rng_toggles/bank_*.json,
    resolving exact 3D coordinates (level, area, x, y, z) on the live incumbent trace.
    """
    n_frames = len(trace)
    patterns = [
        str(GPU_GATES_DIR / "bank_*.json"),
        str(RNG_TOGGLES_DIR / "bank_*.json"),
    ]
    spots = []
    seen_keys = set()

    for pat in patterns:
        for fp in sorted(glob.glob(pat)):
            try:
                d = json.loads(Path(fp).read_text(encoding="utf-8"))
            except Exception:
                continue
            if d.get("rom") != rom:
                continue
            src_file = Path(fp).name
            seed_m64 = str(d.get("seed_m64") or "")
            is_exact_incumbent = (
                (rom == "us" and "tasvideos-7310M-120star" in seed_m64)
                or (rom == "jp" and "master_live_120star_jp" in seed_m64)
            )
            # For ccm_m30 JP bank, frames are ~30f earlier than master_live_120star_jp
            frame_bias = 30 if (rom == "jp" and "ccm_zone1_minus30f" in seed_m64) else 0

            for site in d.get("sites") or []:
                opts = site.get("options") or []
                zero_opts = [o for o in opts if o.get("cost_frames", 0) == 0]
                if not zero_opts:
                    continue
                best_opt = zero_opts[0]
                raw_f = int(site.get("frame") or 0)
                seg_name = str(site.get("segment") or "")
                m_la = _SEG_LA_RE.search(seg_name)
                site_lv = site.get("level") if site.get("level") is not None else (int(m_la.group(1)) if m_la else None)
                site_ar = site.get("area") if site.get("area") is not None else (int(m_la.group(2)) if m_la else 1)
                site_pos = site.get("pos")

                resolved_f = None
                resolved_pos = None
                resolved_lv = site_lv
                resolved_ar = site_ar

                if is_exact_incumbent and 1 <= raw_f <= n_frames:
                    tr = trace[raw_f - 1]
                    if site_lv is None or tr[0] == site_lv:
                        resolved_f = raw_f
                        resolved_lv, resolved_ar = tr[0], tr[1]
                        resolved_pos = [tr[10], tr[11], tr[12]]
                elif isinstance(site_pos, list) and len(site_pos) == 3 and site_lv is not None:
                    # Match nearest frame in trace with same (level, area) within +-120f of raw_f + frame_bias
                    est_f = max(1, min(n_frames, raw_f + frame_bias))
                    best_d2 = 1e18
                    best_k = None
                    lo = max(1, est_f - 120)
                    hi = min(n_frames, est_f + 120)
                    for k in range(lo, hi + 1):
                        tr = trace[k - 1]
                        if tr[0] == site_lv and tr[1] == site_ar:
                            dx = tr[10] - site_pos[0]
                            dy = tr[11] - site_pos[1]
                            dz = tr[12] - site_pos[2]
                            d2 = dx * dx + dy * dy + dz * dz
                            if d2 < best_d2:
                                best_d2 = d2
                                best_k = k
                    if best_k is not None and best_d2 < 800 * 800:
                        tr = trace[best_k - 1]
                        resolved_f = best_k
                        resolved_lv, resolved_ar = tr[0], tr[1]
                        resolved_pos = [tr[10], tr[11], tr[12]]
                    else:
                        resolved_f = est_f
                        resolved_pos = [round(float(site_pos[0])), round(float(site_pos[1])), round(float(site_pos[2]))]
                elif site_lv is not None and frame_bias != 0:
                    est_f = max(1, min(n_frames, raw_f + frame_bias))
                    for off in range(0, 65):
                        for cand in (est_f + off, est_f - off):
                            if 1 <= cand <= n_frames:
                                tr = trace[cand - 1]
                                if tr[0] == site_lv and tr[1] == site_ar and tr[9]:
                                    resolved_f = cand
                                    resolved_lv, resolved_ar = tr[0], tr[1]
                                    resolved_pos = [tr[10], tr[11], tr[12]]
                                    break
                        if resolved_f is not None:
                            break

                if resolved_f is None or resolved_pos is None or resolved_lv is None:
                    continue

                dedup_key = (resolved_lv, resolved_ar, resolved_f // 4)
                if dedup_key in seen_keys:
                    continue
                seen_keys.add(dedup_key)

                # Collect unique non-zero delta_rng values offered at this 0f manip spot
                deltas = []
                for o in zero_opts:
                    dr = o.get("delta_rng")
                    if dr is not None and dr not in deltas:
                        deltas.append(int(dr))

                spots.append({
                    "id": str(site.get("site_id") or f"{src_file}:{resolved_f}"),
                    "source": src_file,
                    "frame": resolved_f,
                    "level": int(resolved_lv),
                    "area": int(resolved_ar or 1),
                    "pos": [int(round(resolved_pos[0])), int(round(resolved_pos[1])), int(round(resolved_pos[2]))],
                    "kind": str(site.get("kind") or best_opt.get("kind") or "0f_manip"),
                    "manip_class": str(site.get("manip_class") or "0f_toggle"),
                    "label": str(best_opt.get("label") or site.get("kind") or "0f toggle"),
                    "delta_rng": deltas[0] if deltas else None,
                    "option_count": len(zero_opts),
                    "cost_frames": 0,
                })

    spots.sort(key=lambda s: s["frame"])
    return spots


def extract_visits_baseline(rom: str, m64_path: str) -> dict:
    """Single Frame-0 pass over `m64_path` collecting all star events, visits, entry/exit frames & 3D trace."""
    t0 = time.time()
    _rom, pads, problems = load_power_on_movie(m64_path, rom)
    n_frames = len(pads)
    emu = Emu(rom)
    A = emu.A
    base = emu.b
    addr_sel = A["sSelectionFlags"]
    addr_dwarp = A["sDelayedWarpOp"]

    # Per-frame lightweight trace:
    # (0:level, 1:area, 2:stars, 3:rng, 4:gt, 5:cf, 6:act_select, 7:action, 8:dwarp, 9:ctrl, 10:x, 11:y, 12:z)
    trace = []
    star_events = []
    prev_stars = 0
    prev_masks = emu.course_masks()
    grand_star_frame = None

    for f_idx, inp in enumerate(pads):
        emu.step(inp)
        f = f_idx + 1
        st = emu.st
        lv = int(st.level)
        ar = int(st.area)
        stars = int(st.stars)
        rng = int(st.rng)
        gt = int(st.gt)
        pos = st.pos
        px, py, pz = round(float(pos[0])), round(float(pos[1])), round(float(pos[2]))
        cf = read_u16(base, addr_sel)
        act_sel = bool(st.act_select)
        action = int(st.action)
        dwarp = read_i16(base, addr_dwarp)
        ctrl = (not st.busy()) and (not act_sel) and (not st.in_save_menu()) and (st.dialog < 0) and (dwarp == 0)
        trace.append((lv, ar, stars, rng, gt, cf, act_sel, action, dwarp, ctrl, px, py, pz))

        if stars != prev_stars:
            cur_masks = emu.course_masks()
            bits = next_save_bits(prev_masks, cur_masks)
            if not bits:
                bits = [{"course": LEVEL_NAMES.get(lv, f"L{lv}"), "mask": 1}]
            for b in bits:
                star_events.append({
                    "star_num": len(star_events) + 1,
                    "course": b["course"],
                    "bit": f"{b['mask']:#04x}",
                    "mask": int(b["mask"]),
                    "frame": f,
                    "level": lv,
                    "area": ar,
                })
            prev_stars = stars
            prev_masks = cur_masks

        if grand_star_frame is None and lv == 34 and action == ACT_GRAND_STAR_DANCE:
            grand_star_frame = f
            star_events.append({
                "star_num": len(star_events) + 1,
                "course": "GRAND",
                "bit": "0x01",
                "mask": 1,
                "frame": f,
                "level": lv,
                "area": ar,
            })

    if grand_star_frame is None:
        last = trace[-1]
        grand_star_frame = n_frames
        star_events.append({
            "star_num": len(star_events) + 1,
            "course": "GRAND",
            "bit": "0x01",
            "mask": 1,
            "frame": n_frames,
            "level": last[0],
            "area": last[1],
        })

    # Group star events into chronological visits
    visits = []
    i = 0
    while i < len(star_events):
        ev = star_events[i]
        group = [ev]
        while i + 1 < len(star_events):
            nxt = star_events[i + 1]
            if ev["course"] == nxt["course"] and ev["level"] not in HUB_LEVELS and ev["course"] != "GRAND":
                went_hub = any(trace[k][0] in HUB_LEVELS for k in range(ev["frame"], min(nxt["frame"], n_frames)))
                if not went_hub:
                    group.append(nxt)
                    i += 1
                    continue
            break

        first_ev = group[0]
        last_ev = group[-1]
        course = first_ev["course"]
        is_castle_star = first_ev["level"] in HUB_LEVELS
        is_grand = course == "GRAND"

        if is_grand:
            k = first_ev["frame"] - 1
            while k > 0 and trace[k][0] == 34:
                k -= 1
            entry_f = max(1, k + 1)
            while entry_f > 1 and trace[entry_f - 1][0] == 34:
                entry_f -= 1
            course_enter_f = min(n_frames, entry_f + 1)
            exit_f = min(n_frames, first_ev["frame"])
            expect_hub_exit = False
        elif is_castle_star:
            prev_exit = visits[-1]["exit_f"] if visits else 1
            lo_bound = max(prev_exit, first_ev["frame"] - 450)
            k = first_ev["frame"] - 1
            while k > lo_bound and trace[k - 1][0] == first_ev["level"] and trace[k - 1][1] == first_ev["area"]:
                k -= 1
            entry_f = max(1, k)
            course_enter_f = entry_f
            exit_f = min(n_frames, last_ev["frame"] + 15)
            expect_hub_exit = False
        else:
            k = first_ev["frame"] - 1
            while k > 0 and trace[k - 1][0] not in HUB_LEVELS and trace[k - 1][0] != 1:
                k -= 1
            entry_f = max(1, k)
            course_enter_f = min(n_frames, entry_f + 1)

            e = last_ev["frame"]
            if course == "BITS":
                while e < n_frames and trace[e][0] != 34 and trace[e][0] not in HUB_LEVELS:
                    e += 1
                exit_f = min(n_frames, e)
                expect_hub_exit = False
            else:
                while e < n_frames and trace[e][0] not in HUB_LEVELS:
                    e += 1
                exit_f = min(n_frames, e + 1)
                expect_hub_exit = exit_f <= n_frames and trace[exit_f - 1][0] in HUB_LEVELS

        t_ent = trace[entry_f - 1]
        t_ext = trace[exit_f - 1]

        # Find first actual in-course spawned frame (past act_select & action 0x1300) for clean 3D entry pin
        spawn_f = course_enter_f
        while spawn_f < first_ev["frame"] and (trace[spawn_f - 1][6] or trace[spawn_f - 1][7] == 0x1300):
            spawn_f += 1
        t_sp = trace[spawn_f - 1]

        act_pad = sum(1 for k in range(entry_f, exit_f) if trace[k][6])
        dwarp_nonzero = any(trace[k][8] != 0 for k in range(course_enter_f - 1, exit_f))
        prev_exit_f = visits[-1]["exit_f"] if visits else 0
        hub_transit = max(0, entry_f - prev_exit_f) if visits else entry_f

        star_codes = [course_star_code(g["course"], g["bit"]) for g in group]
        has_100c = any(g["bit"] == "0x40" for g in group)
        visit_name = "+".join(star_codes)

        # Match Venturi best120_trajectory.json star_id format so clicking a row syncs straight to the 3D route!
        if has_100c:
            venturi_star_id = f"{course}:100c"
        elif len(group) == 1:
            venturi_star_id = f"{course}:{first_ev['bit']}"
        else:
            venturi_star_id = f"{course}:{first_ev['bit']}+{last_ev['bit']}"

        safe_land = max(0, entry_f - 120)
        for back in range(entry_f - 1, max(0, entry_f - 800), -1):
            if trace[back][0] in HUB_LEVELS and trace[back][9]:
                safe_land = back + 1
                break

        visits.append({
            "visit_idx": len(visits),
            "name": visit_name,
            "venturi_star_id": venturi_star_id,
            "course": course,
            "course_name": COURSE_FULL_NAMES.get(course, course),
            "level": t_sp[0] if not is_castle_star else first_ev["level"],
            "area": t_sp[1] if not is_castle_star else first_ev["area"],
            "is_castle_star": is_castle_star,
            "is_grand": is_grand,
            "is_100c": has_100c,
            "expect_hub_exit": expect_hub_exit,
            "entry_f": entry_f,
            "course_enter_f": course_enter_f,
            "spawn_f": spawn_f,
            "first_hit_f": first_ev["frame"],
            "exit_f": exit_f,
            "duration": exit_f - entry_f,
            "hub_transit": hub_transit,
            "act_select_pad": act_pad,
            "safe_land": safe_land,
            "entry_pos": [t_sp[10], t_sp[11], t_sp[12]],
            "hub_entry_level": t_ent[0],
            "hub_entry_area": t_ent[1],
            "hub_entry_pos": [t_ent[10], t_ent[11], t_ent[12]],
            "entry_stars": t_ent[2],
            "exit_stars": t_ext[2],
            "entry_rng": f"{t_ent[3]:#06x}",
            "entry_rng_int": t_ent[3],
            "exit_rng": f"{t_ext[3]:#06x}",
            "entry_gt": t_ent[4],
            "entry_gt_mod64": t_ent[4] % 64,
            "exit_gt": t_ext[4],
            "exit_gt_mod64": t_ext[4] % 64,
            "cf_entry": f"{t_ent[5]:#x}",
            "cf_exit": f"{t_ext[5]:#x}",
            "cam_bit2_entry": bool(t_ent[5] & 0x4),
            "cam_bit2_exit": bool(t_ext[5] & 0x4),
            "cam_bit2_toggled": bool((t_ent[5] & 0x4) != (t_ext[5] & 0x4)),
            "dwarp_seen": dwarp_nonzero,
            "stars": [
                {
                    "star_num": g["star_num"],
                    "course": g["course"],
                    "bit": g["bit"],
                    "mask": g["mask"],
                    "course_star": course_star_code(g["course"], g["bit"]),
                    "key": f"{g['course']}:{g['bit']}",
                    "name": STAR_LABELS.get((g["course"], g["bit"]), g["bit"]),
                    "first_hit": g["frame"],
                    "level": g["level"],
                    "area": g["area"],
                }
                for g in group
            ],
        })
        i += 1

    print(f"[{rom.upper()}] baseline pass done in {time.time() - t0:.1f}s: {n_frames:,}f, {len(visits)} visits, {len(star_events)} stars (Grand@{grand_star_frame})")
    return {
        "rom": rom,
        "m64_path": m64_path,
        "frames": n_frames,
        "grand_star_frame": grand_star_frame,
        "stars_total": sum(len(v["stars"]) for v in visits if not v["is_grand"]),
        "header_problems": problems,
        "trace": trace,
        "visits": visits,
    }


def _worker_measure_chunk(task: dict) -> list[dict]:
    """Spawn-safe worker: runs Frame-0 once up to the last assigned visit, testing 20 RNG seeds +
    7 dgt offsets AND capturing exact 3D critical divergence points (rng_crit, gt_crit) on failures.
    """
    try:
        os.nice(10)
    except Exception:
        pass

    rom = task["rom"]
    m64_path = task["m64_path"]
    chunk = task["visits"]
    rng_trials = task["rng_trials"]
    dgt_offsets = task["dgt_offsets"]

    if not chunk:
        return []

    _rom, pads, _ = load_power_on_movie(m64_path, rom)
    n_frames = len(pads)
    emu = Emu(rom)
    addr_rng = emu.A["gRandomSeed16"]
    addr_gt = emu.A["gGlobalTimer"]
    base = emu.b

    chunk_sorted = sorted(chunk, key=lambda v: v["entry_f"])
    results = []

    for v in chunk_sorted:
        entry_f = v["entry_f"]
        exit_f = min(n_frames, v["exit_f"])
        emu.run_to(pads, entry_f)
        snap = emu.snapshot()
        rng0 = int(emu.st.rng)
        gt0 = int(emu.st.gt)

        # Record exact baseline trajectory across [entry_f, exit_f) so we can pinpoint first divergence!
        base_traj = []
        for f_i in range(entry_f, exit_f):
            emu.step(pads[f_i])
            st = emu.st
            p = st.pos
            base_traj.append((
                int(st.level),
                int(st.area),
                float(p[0]),
                float(p[1]),
                float(p[2]),
                int(st.coins),
                int(st.stars),
                int(st.action),
            ))

        base_stars = int(emu.st.stars)
        base_level = int(emu.st.level)
        is_grand = v["is_grand"]
        req_course_masks = {}
        for s in v["stars"]:
            if s["course"] != "GRAND":
                req_course_masks[s["course"]] = req_course_masks.get(s["course"], 0) | s["mask"]

        def run_perturbation(seed=None, dgt=0, capture_div=True):
            emu.restore(snap)
            if seed is not None:
                write_u16(base, addr_rng, seed)
            if dgt:
                write_u32(base, addr_gt, gt0 + dgt)

            hit_grand = False
            div = None
            for idx_k, f_i in enumerate(range(entry_f, exit_f)):
                emu.step(pads[f_i])
                st = emu.st
                if is_grand and st.level == 34 and st.action == ACT_GRAND_STAR_DANCE:
                    hit_grand = True
                if capture_div and div is None:
                    bl, ba, bx, by, bz, bc, bs, bact = base_traj[idx_k]
                    lv, ar = int(st.level), int(st.area)
                    c, s_cnt, act = int(st.coins), int(st.stars), int(st.action)
                    reason = None
                    if lv != bl or ar != ba:
                        reason = f"zone_split (L{lv}A{ar} vs L{bl}A{ba})"
                    elif s_cnt != bs:
                        reason = f"star_miss ({s_cnt}★ vs {bs}★)"
                    elif c != bc:
                        reason = f"coin_delta ({c}c vs {bc}c)"
                    elif act != bact:
                        reason = f"action_split ({act:#x} vs {bact:#x})"
                    else:
                        p = st.pos
                        dx = float(p[0]) - bx
                        dy = float(p[1]) - by
                        dz = float(p[2]) - bz
                        if dx * dx + dy * dy + dz * dz > 100.0:  # > 10u position divergence
                            reason = f"pos_drift ({math.sqrt(dx*dx+dy*dy+dz*dz):.0f}u)"
                    if reason is not None:
                        div = {
                            "frame": f_i + 1,
                            "level": bl,
                            "area": ba,
                            "pos": [round(bx), round(by), round(bz)],
                            "reason": reason,
                            "offset_from_entry": (f_i + 1) - entry_f,
                        }

            if is_grand:
                ok = hit_grand or (emu.st.level == 34 and emu.st.action == ACT_GRAND_STAR_DANCE)
                return ok, (None if ok else div)

            ok = True
            if emu.st.stars < base_stars:
                ok = False
            else:
                cm = emu.course_masks()
                for cname, rmask in req_course_masks.items():
                    if (cm.get(cname, 0) & rmask) != rmask:
                        ok = False
                        break
            if ok:
                if v["expect_hub_exit"]:
                    if emu.st.level not in HUB_LEVELS:
                        ok = False
                elif emu.st.level != base_level:
                    ok = False
            return ok, (None if ok else div)

        # 20 deterministic diverse RNG seeds spread across the 16-bit RNG space
        prng = random.Random(0x5EED120 + v["visit_idx"] * 997 + (1 if rom == "jp" else 0))
        seeds = []
        used = {rng0}
        while len(seeds) < rng_trials:
            b_lo = (len(seeds) * 65536) // rng_trials
            b_hi = ((len(seeds) + 1) * 65536) // rng_trials
            cand = prng.randrange(b_lo, b_hi)
            if cand not in used:
                used.add(cand)
                seeds.append(cand)

        rng_pass = 0
        rng_divs = []
        for sd in seeds:
            ok, div = run_perturbation(seed=sd, dgt=0, capture_div=len(rng_divs) < 5)
            if ok:
                rng_pass += 1
            elif div is not None:
                rng_divs.append(div)

        # Pick median-frame RNG critical divergence point across failing seeds (avoids outlier noise)
        rng_crit = None
        if rng_divs:
            rng_divs.sort(key=lambda d: d["frame"])
            rng_crit = rng_divs[len(rng_divs) // 2]

        dgt_map = {}
        gt_crit = None
        for dgt in dgt_offsets:
            ok, div = run_perturbation(seed=None, dgt=dgt, capture_div=(gt_crit is None))
            dgt_map[str(dgt)] = ok
            if not ok and gt_crit is None and div is not None:
                gt_crit = dict(div)
                gt_crit["dgt"] = dgt

        # Restore back to exact baseline snapshot before advancing to next visit
        emu.restore(snap)
        results.append({
            "visit_idx": v["visit_idx"],
            "rng_pass": rng_pass,
            "rng_trials": rng_trials,
            "rng_crit": rng_crit,
            "dgt_results": dgt_map,
            "gt_crit": gt_crit,
        })

    return results


def classify_visit(
    v: dict,
    meas: dict,
    gpu_basins: list[dict],
    us_cache_by_idx: dict,
    rng_lenses: list[dict],
    manip_spots: list[dict],
    rom: str,
) -> dict:
    rng_pass = meas["rng_pass"]
    rng_trials = meas["rng_trials"]
    dgt_res = meas["dgt_results"]

    # Attach GPU entry basin AND mid-level sweet-spot basin data if available for this ROM + visit
    gpu_match = None
    mid_basin = None
    for gb in gpu_basins:
        if gb.get("rom") != rom:
            continue
        if gb.get("_is_mid") and isinstance(gb.get("sweet_spot"), dict):
            ss = gb["sweet_spot"]
            sf = ss.get("frame")
            if sf is not None and v["entry_f"] <= sf <= v["exit_f"] and (gb.get("level") is None or gb.get("level") == v["level"]):
                mid_basin = {
                    "file": gb["_file"],
                    "frame": int(sf),
                    "rel": ss.get("rel"),
                    "level": int(ss.get("level", v["level"])),
                    "area": int(ss.get("area", v["area"])),
                    "pos": [round(float(x)) for x in ss["pos"]] if isinstance(ss.get("pos"), list) else None,
                    "screened_seeds": gb.get("screened"),
                    "passing_seeds": gb.get("passing_count"),
                    "pass_rate_pct": gb.get("pass_rate_pct"),
                    "lens_name": (gb.get("rng_lens") or {}).get("name"),
                }
            continue
        ef = gb.get("exit_frame")
        pf = (gb.get("probe_state") or {}).get("frame")
        if (ef is not None and abs(ef - v["exit_f"]) <= 60) or (pf is not None and v["entry_f"] - 120 <= pf <= v["entry_f"] + 30):
            cand = {
                "file": gb["_file"],
                "probe_frame": pf,
                "screened_seeds": gb.get("screened_seeds"),
                "passing_seeds": gb.get("unique_passing_seeds"),
                "pass_rate_pct": gb.get("pass_rate_pct"),
            }
            # Prefer larger screened sample if multiple entry basins match (e.g., 11k over 2k)
            if gpu_match is None or (cand.get("screened_seeds") or 0) > (gpu_match.get("screened_seeds") or 0):
                gpu_match = cand

    # RNG classification
    if rng_pass == rng_trials:
        rng_class = "Invariant"
        rng_precision = f"{rng_pass}/{rng_trials}"
    elif rng_pass >= 5:
        rng_class = "Wide Basin"
        rng_precision = f"{rng_pass}/{rng_trials} ({round(100 * rng_pass / rng_trials)}%)"
    elif rng_pass >= 1:
        rng_class = "Tight Basin"
        rng_precision = f"{rng_pass}/{rng_trials} ({round(100 * rng_pass / rng_trials)}%)"
    else:
        rng_class = "Needle / Exact"
        if gpu_match and gpu_match.get("pass_rate_pct") is not None:
            rng_precision = f"0/{rng_trials} · GPU {gpu_match['pass_rate_pct']:.2f}% ({gpu_match['passing_seeds']}/{gpu_match['screened_seeds']})"
        else:
            rng_precision = f"0/{rng_trials} (exact)"
    rng_invariant = (rng_pass == rng_trials)

    # GT classification from dgt in {-1, -2, -4, -8, -16, -32, -64}
    failing_dgts = [abs(int(k)) for k, ok in dgt_res.items() if not ok]
    gt_invariant = len(failing_dgts) == 0
    gt1_fragile = not dgt_res.get("-1", True)
    dgt64_fail = not dgt_res.get("-64", True)
    all_sub64_fail = all(not dgt_res.get(f"-{p}", True) for p in (1, 2, 4, 8, 16, 32))

    if gt_invariant:
        gt_class = "GT-Invariant"
        gt_precision = "all 7 pass"
        gt_period = 1
    elif dgt64_fail:
        gt_class = "GT-64 Locked"
        gt_precision = "dgt=-64 fails (>64f lock)"
        gt_period = 64
    elif all_sub64_fail:
        gt_class = "GT-64 Locked"
        gt_precision = "mod 64 (only -64 passes)"
        gt_period = 64
    elif gt1_fragile:
        per = 64
        for p in (2, 4, 8, 16, 32, 64):
            if all(dgt_res.get(f"-{q}", True) for q in (2, 4, 8, 16, 32, 64) if q >= p):
                per = p
                break
        gt_class = "GT-1 Fragile"
        gt_precision = f"±1f (mod {per})"
        gt_period = per
    else:
        smallest_fail = min(failing_dgts)
        gt_class = f"GT-{smallest_fail}"
        gt_precision = f"dgt=-{smallest_fail} fails"
        gt_period = smallest_fail * 2

    # Special structural gate tags
    special_tags = []
    notes = []
    if v["cam_bit2_toggled"]:
        special_tags.append("CAM_FLIP")
        notes.append(f"Camera bit2 flip: sSelectionFlags {v['cf_entry']} → {v['cf_exit']}")

    star_codes = {s["course_star"] for s in v["stars"]}
    if "BOB:S6" in star_codes:
        special_tags.append("DELAYED_WARP")
        notes.append("Delayed-warp setup / star-select clip in BoB S6")
    if "TTM:S2" in star_codes:
        special_tags.append("DELAYED_WARP")
        notes.append("Delayed-warp / monkey cage sequence in TTM S2")
    if "TTM:100c" in star_codes:
        special_tags.append("OBJ_SLOT")
        notes.append("Object-slot sensitive (obj[60] Bob-omb teleport for TTM 100c)")

    # Attach matching RngLens choke spheres (in-level OR pre-painting hub RngLens matching entry star count!)
    matched_lenses = []
    for rl in rng_lenses:
        in_level = rl["level"] == v["level"] and (rl["min_stars"] is None or v["exit_stars"] >= rl["min_stars"]) and (rl["max_stars"] is None or v["entry_stars"] <= rl["max_stars"])
        pre_painting = (
            rl["level"] == v["hub_entry_level"]
            and rl["area"] == v["hub_entry_area"]
            and rl["min_stars"] is not None
            and rl["max_stars"] is not None
            and rl["min_stars"] <= v["entry_stars"] <= rl["max_stars"]
            and rl["center"] is not None
            and math.dist(rl["center"], v["hub_entry_pos"]) <= (rl["radius"] + 1200)
        )
        if in_level or pre_painting:
            matched_lenses.append({
                "name": rl["name"],
                "level": rl["level"],
                "area": rl["area"],
                "shape": rl["shape"],
                "min": rl["min"],
                "max": rl["max"],
                "center": rl["center"],
                "radius": rl["radius"],
                "target_seeds": rl["target_seeds"],
                "target_seed_count": rl["target_seed_count"],
                "gt_mod": rl["gt_mod"],
                "scope": "pre-painting" if pre_painting and not in_level else "in-level",
            })

    # Attach mined 0f manip spots occurring inside this visit OR in the pre-entry hub transit!
    win_start = max(1, v["entry_f"] - max(v["hub_transit"], 250))
    matched_manips = [
        {
            "id": ms["id"],
            "frame": ms["frame"],
            "level": ms["level"],
            "area": ms["area"],
            "pos": ms["pos"],
            "kind": ms["kind"],
            "label": ms["label"],
            "delta_rng": ms["delta_rng"],
            "option_count": ms["option_count"],
        }
        for ms in manip_spots
        if win_start <= ms["frame"] <= v["exit_f"]
    ]

    # Supplementary US phase cache cross-check (if present for US)
    cache_ref = None
    if rom == "us" and v["visit_idx"] in us_cache_by_idx:
        cv = us_cache_by_idx[v["visit_idx"]]
        if cv.get("level") == v["level"]:
            cache_ref = {
                "gt_pass_64": cv.get("gt_pass_count"),
                "gt_period_64": cv.get("gt_pass_period"),
                "rng_pass_32": cv.get("rng_pass_32"),
            }
            if gt_invariant and cv.get("gt_pass_count", 64) < 64:
                notes.append(f"64-phase sweep: {cv['gt_pass_count']}/64 pass (period {cv.get('gt_pass_period')})")

    is_invariant = rng_invariant and gt_invariant and (len(special_tags) == 0)

    out = dict(v)
    out.update({
        "rng_pass": rng_pass,
        "rng_trials": rng_trials,
        "rng_invariant": rng_invariant,
        "rng_class": rng_class,
        "rng_precision": rng_precision,
        "rng_crit": meas["rng_crit"],
        "gpu_basin": gpu_match,
        "mid_basin": mid_basin,
        "dgt_results": dgt_res,
        "gt_invariant": gt_invariant,
        "gt1_fragile": gt1_fragile,
        "gt64_locked": gt_class == "GT-64 Locked",
        "gt_class": gt_class,
        "gt_precision": gt_precision,
        "gt_period": gt_period,
        "gt_crit": meas["gt_crit"],
        "special_tags": special_tags,
        "notes": notes,
        "rng_lenses": matched_lenses,
        "manip_spots": matched_manips,
        "is_invariant": is_invariant,
        "cache_ref": cache_ref,
    })
    return out


def measure_route(rom: str, m64_path: Path, workers: int, gpu_basins: list[dict], us_cache: list[dict]) -> dict:
    base = extract_visits_baseline(rom, str(m64_path))
    visits = base["visits"]
    trace = base["trace"]
    rng_lenses = load_rng_lenses(rom)
    manip_spots = load_manip_spots(rom, trace)
    print(f"[{rom.upper()}] loaded {len(rng_lenses)} RngLens choke spheres & {len(manip_spots)} mined 0f manip spots")

    t0 = time.time()
    n_w = max(1, min(workers, len(visits)))
    chunks = [[] for _ in range(n_w)]
    for idx, v in enumerate(visits):
        chunks[idx % n_w].append(v)

    tasks = [
        {
            "rom": rom,
            "m64_path": str(m64_path),
            "visits": ch,
            "rng_trials": RNG_TRIALS,
            "dgt_offsets": DGT_OFFSETS,
        }
        for ch in chunks
        if ch
    ]

    ctx = mp.get_context("spawn")
    meas_by_idx = {}
    with ctx.Pool(processes=len(tasks)) as pool:
        for res_list in pool.map(_worker_measure_chunk, tasks):
            for r in res_list:
                meas_by_idx[r["visit_idx"]] = r

    us_cache_by_idx = {cv["idx"]: cv for cv in us_cache} if rom == "us" else {}
    enriched = [
        classify_visit(v, meas_by_idx[v["visit_idx"]], gpu_basins, us_cache_by_idx, rng_lenses, manip_spots, rom)
        for v in visits
    ]

    # Identify ZERO_GT_TAIL (strictly after the last GT-gated visit through Grand Star!)
    for v in enriched:
        v["in_zero_gt_tail"] = False
    last_gt_idx = -1
    for v in enriched:
        if not v["gt_invariant"]:
            last_gt_idx = v["visit_idx"]

    zero_gt_tail = None
    if last_gt_idx >= 0 and last_gt_idx + 1 < len(enriched):
        tail_visits = enriched[last_gt_idx + 1 :]
        for tv in tail_visits:
            tv["in_zero_gt_tail"] = True
        zero_gt_tail = {
            "after_visit_idx": last_gt_idx,
            "after_visit_name": enriched[last_gt_idx]["name"],
            "start_visit_idx": tail_visits[0]["visit_idx"],
            "start_visit_name": tail_visits[0]["name"],
            "start_star_num": tail_visits[0]["stars"][0]["star_num"],
            "start_frame": tail_visits[0]["entry_f"],
            "end_frame": tail_visits[-1]["exit_f"],
            "visits_count": len(tail_visits),
            "stars_count": sum(len(tv["stars"]) for tv in tail_visits if not tv["is_grand"]),
            "frames": tail_visits[-1]["exit_f"] - tail_visits[0]["entry_f"],
        }

    rng_gated_visits = sum(1 for v in enriched if not v["rng_invariant"])
    gt_gated_visits = sum(1 for v in enriched if not v["gt_invariant"])
    gt1_visits = sum(1 for v in enriched if v["gt1_fragile"])
    gt64_visits = sum(1 for v in enriched if v["gt64_locked"])
    special_visits = sum(1 for v in enriched if v["special_tags"])
    invariant_visits = sum(1 for v in enriched if v["is_invariant"])
    invariant_stars = sum(len(v["stars"]) for v in enriched if v["is_invariant"])
    rng_crit_count = sum(1 for v in enriched if v.get("rng_crit"))
    gt_crit_count = sum(1 for v in enriched if v.get("gt_crit"))

    print(
        f"[{rom.upper()}] gate audit done in {time.time() - t0:.1f}s: "
        f"visits={len(enriched)} rng_gates={rng_gated_visits} (crit={rng_crit_count}) "
        f"gt_gates={gt_gated_visits} (gt1={gt1_visits}, gt64={gt64_visits}, crit={gt_crit_count}) "
        f"special={special_visits} invariant={invariant_visits} manips={len(manip_spots)}"
    )

    return {
        "rom": rom,
        "label": "US 7310M (120★)" if rom == "us" else "JP Live Master (120★)",
        "m64_name": m64_path.name,
        "replay_file": "replays/obrrt2/jp120-live-129270.m64" if rom == "jp" else None,
        "frames": base["frames"],
        "grand_star_frame": base["grand_star_frame"],
        "stars_total": base["stars_total"],
        "visits_total": len(enriched),
        "summary": {
            "stars_total": base["stars_total"],
            "visits_total": len(enriched),
            "rng_gates": rng_gated_visits,
            "rng_needle": sum(1 for v in enriched if v["rng_class"] == "Needle / Exact"),
            "rng_tight": sum(1 for v in enriched if v["rng_class"] == "Tight Basin"),
            "rng_wide": sum(1 for v in enriched if v["rng_class"] == "Wide Basin"),
            "gt_gates": gt_gated_visits,
            "gt1_fragile": gt1_visits,
            "gt64_locked": gt64_visits,
            "special_gates": special_visits,
            "cam_flips": sum(1 for v in enriched if "CAM_FLIP" in v["special_tags"]),
            "invariant_visits": invariant_visits,
            "invariant_stars": invariant_stars,
            "rng_lenses_count": len(rng_lenses),
            "manip_spots_count": len(manip_spots),
            "zero_gt_tail": zero_gt_tail,
        },
        "rng_lenses": rng_lenses,
        "manip_spots": manip_spots,
        "visits": enriched,
    }


def build_us_vs_jp_compare(us_route: dict, jp_route: dict) -> list[dict]:
    """Align every star (120 stars + Grand Star) between US 7310M and JP Live Master."""
    us_by_key = {}
    for v in us_route["visits"]:
        for s in v["stars"]:
            us_by_key[s["key"]] = (v, s)

    jp_by_key = {}
    for v in jp_route["visits"]:
        for s in v["stars"]:
            jp_by_key[s["key"]] = (v, s)

    ordered_keys = []
    seen = set()
    for v in jp_route["visits"]:
        for s in v["stars"]:
            if s["key"] not in seen:
                seen.add(s["key"])
                ordered_keys.append(s["key"])
    for v in us_route["visits"]:
        for s in v["stars"]:
            if s["key"] not in seen:
                seen.add(s["key"])
                ordered_keys.append(s["key"])

    rows = []
    for k in ordered_keys:
        uv, us_s = us_by_key.get(k, (None, None))
        jv, jp_s = jp_by_key.get(k, (None, None))
        ref_s = jp_s or us_s
        us_dur = uv["duration"] if uv else None
        jp_dur = jv["duration"] if jv else None
        dur_delta = (jp_dur - us_dur) if (us_dur is not None and jp_dur is not None) else None
        hit_delta = (jp_s["first_hit"] - us_s["first_hit"]) if (us_s and jp_s) else None

        us_inv = bool(uv["is_invariant"]) if uv else True
        jp_inv = bool(jv["is_invariant"]) if jv else True
        both_invariant = us_inv and jp_inv

        gate_changed = bool(
            uv and jv and (
                uv["rng_class"] != jv["rng_class"]
                or uv["gt_class"] != jv["gt_class"]
                or set(uv["special_tags"]) != set(jv["special_tags"])
            )
        )

        rows.append({
            "key": k,
            "course": ref_s["course"],
            "course_name": COURSE_FULL_NAMES.get(ref_s["course"], ref_s["course"]),
            "course_star": ref_s["course_star"],
            "star_name": ref_s["name"],
            "level": ref_s["level"],
            "area": ref_s["area"],
            "venturi_star_id": jv["venturi_star_id"] if jv else (uv["venturi_star_id"] if uv else None),
            "is_grand": ref_s["course"] == "GRAND",
            "is_invariant": both_invariant,
            "gate_changed": gate_changed,
            "dur_delta": dur_delta,
            "hit_delta": hit_delta,
            "us": {
                "visit_idx": uv["visit_idx"],
                "visit_name": uv["name"],
                "star_num": us_s["star_num"],
                "entry_f": uv["entry_f"],
                "spawn_f": uv["spawn_f"],
                "first_hit": us_s["first_hit"],
                "exit_f": uv["exit_f"],
                "duration": uv["duration"],
                "hub_transit": uv["hub_transit"],
                "act_select_pad": uv["act_select_pad"],
                "entry_rng": uv["entry_rng"],
                "entry_gt_mod64": uv["entry_gt_mod64"],
                "cf_entry": uv["cf_entry"],
                "cf_exit": uv["cf_exit"],
                "rng_pass": uv["rng_pass"],
                "rng_trials": uv["rng_trials"],
                "rng_class": uv["rng_class"],
                "rng_precision": uv["rng_precision"],
                "rng_crit": uv["rng_crit"],
                "gt_class": uv["gt_class"],
                "gt_precision": uv["gt_precision"],
                "gt1_fragile": uv["gt1_fragile"],
                "gt64_locked": uv["gt64_locked"],
                "gt_crit": uv["gt_crit"],
                "dgt_results": uv["dgt_results"],
                "special_tags": uv["special_tags"],
                "rng_lenses": uv["rng_lenses"],
                "manip_spots": uv["manip_spots"],
                "is_invariant": uv["is_invariant"],
                "in_zero_gt_tail": uv["in_zero_gt_tail"],
            } if uv and us_s else None,
            "jp": {
                "visit_idx": jv["visit_idx"],
                "visit_name": jv["name"],
                "star_num": jp_s["star_num"],
                "entry_f": jv["entry_f"],
                "spawn_f": jv["spawn_f"],
                "first_hit": jp_s["first_hit"],
                "exit_f": jv["exit_f"],
                "duration": jv["duration"],
                "hub_transit": jv["hub_transit"],
                "act_select_pad": jv["act_select_pad"],
                "safe_land": jv["safe_land"],
                "entry_rng": jv["entry_rng"],
                "entry_gt_mod64": jv["entry_gt_mod64"],
                "cf_entry": jv["cf_entry"],
                "cf_exit": jv["cf_exit"],
                "rng_pass": jv["rng_pass"],
                "rng_trials": jv["rng_trials"],
                "rng_class": jv["rng_class"],
                "rng_precision": jv["rng_precision"],
                "rng_crit": jv["rng_crit"],
                "gpu_basin": jv["gpu_basin"],
                "gt_class": jv["gt_class"],
                "gt_precision": jv["gt_precision"],
                "gt1_fragile": jv["gt1_fragile"],
                "gt64_locked": jv["gt64_locked"],
                "gt_crit": jv["gt_crit"],
                "dgt_results": jv["dgt_results"],
                "special_tags": jv["special_tags"],
                "rng_lenses": jv["rng_lenses"],
                "manip_spots": jv["manip_spots"],
                "is_invariant": jv["is_invariant"],
                "in_zero_gt_tail": jv["in_zero_gt_tail"],
            } if jv and jp_s else None,
        })

    for v in jp_route["visits"]:
        first_k = v["stars"][0]["key"]
        uv = us_by_key.get(first_k, (None, None))[0]
        v["us_duration"] = uv["duration"] if uv else None
        v["us_delta"] = (v["duration"] - uv["duration"]) if uv else None
    for v in us_route["visits"]:
        first_k = v["stars"][0]["key"]
        jv = jp_by_key.get(first_k, (None, None))[0]
        v["jp_duration"] = jv["duration"] if jv else None
        v["jp_delta"] = (jv["duration"] - v["duration"]) if jv else None

    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--us-m64", default=str(DEFAULT_US_M64))
    ap.add_argument("--jp-m64", default=str(DEFAULT_JP_M64))
    ap.add_argument("--workers", type=int, default=4, help="spawn workers (max 4 to protect active searches)")
    ap.add_argument("--out", default=str(OUT_PATH))
    args = ap.parse_args()

    try:
        os.nice(10)
    except Exception:
        pass

    workers = max(1, min(4, args.workers))
    gpu_basins = load_gpu_basins()
    us_cache = load_us_phase_cache()
    print(f"[init] workers={workers} gpu_basins={len(gpu_basins)} us_phase_cache={len(us_cache)}")

    t0 = time.time()
    us_route = measure_route("us", Path(args.us_m64), workers, gpu_basins, us_cache)
    jp_route = measure_route("jp", Path(args.jp_m64), workers, gpu_basins, us_cache)
    compare = build_us_vs_jp_compare(us_route, jp_route)

    payload = {
        "generated": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "rng_trials": RNG_TRIALS,
        "dgt_offsets": DGT_OFFSETS,
        "frame_delta_jp_minus_us": jp_route["frames"] - us_route["frames"],
        "us": us_route,
        "jp": jp_route,
        "compare": compare,
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, separators=(",", ":"), allow_nan=False)
    out_path.write_text(text, encoding="utf-8")
    kb = len(text.encode("utf-8")) / 1024
    print(f"\n[done] wrote {out_path} ({kb:.1f} KB) in {time.time() - t0:.1f}s")
    print("  US summary:", json.dumps(us_route["summary"]))
    print("  JP summary:", json.dumps(jp_route["summary"]))


if __name__ == "__main__":
    main()
