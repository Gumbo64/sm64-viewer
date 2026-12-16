#!/usr/bin/env python3
"""generate_star_delta.py -- Export Live Star Frame Delta + Divergence data for sm64-viewer.

Replays the merged JP 120-star master, US 7310M WR reference, and every verified
unmerged candidate from Frame 0 (zero RAM edits), computes exact per-star phase
deltas, frame-exact divergence events and divergence curves, copies the verified
.m64 snapshots into `frontend/public/replays/obrrt2/`, and writes
`frontend/public/delta/star_delta.json`.

Usage:
    python3 tools/generate_star_delta.py
    python3 tools/generate_star_delta.py --jp-master /path/to/master.m64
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
    if os.environ.get("DELTA_GEN_REEXEC") != "1":
        for _py in _VENVS:
            if os.path.exists(_py):
                os.environ["DELTA_GEN_REEXEC"] = "1"
                os.execv(_py, [_py, os.path.abspath(sys.argv[0])] + sys.argv[1:])
    sys.stderr.write("ERROR: sm64_binds venv not found.\n")
    sys.exit(2)

import argparse
import datetime
import json
import math
import shutil
from pathlib import Path

OSS2_ROOT = Path("/workspaces/sm64-combined/sm64-AI-binds/venturi")
sys.path.insert(0, str(OSS2_ROOT / "tools"))

try:
    from venturi_cli import (  # noqa: E402
        ACT_NAMES,
        Emu,
        HUB_LEVELS,
        LEVEL_NAMES,
        MAIN_COURSE_LEVELS,
        load_power_on_movie,
        next_save_bits,
    )
except ImportError:
    from oss2_cli import (  # noqa: E402
        ACT_NAMES,
        Emu,
        HUB_LEVELS,
        LEVEL_NAMES,
        MAIN_COURSE_LEVELS,
        load_power_on_movie,
        next_save_bits,
    )

VIEWER_ROOT = Path(__file__).resolve().parent.parent
FRONTEND_PUBLIC = VIEWER_ROOT / "frontend" / "public"
REPLAYS_OBRRT2 = FRONTEND_PUBLIC / "replays" / "obrrt2"
REPLAYS_UNMERGED = REPLAYS_OBRRT2 / "unmerged"
DELTA_DIR = FRONTEND_PUBLIC / "delta"
DELTA_JSON_OUT = DELTA_DIR / "star_delta.json"
DELTA_US_WR_VS_7310M_OUT = DELTA_DIR / "star_delta_us_wr_vs_7310m.json"
DELTA_JP_VS_US_WR_OUT = DELTA_DIR / "star_delta_jp_vs_us_wr.json"
INDEX_JSON = FRONTEND_PUBLIC / "replays" / "index.json"

DEFAULT_JP_MASTER = OSS2_ROOT / "runs/ds_swarm/master_live_120star_jp.m64"
DEFAULT_US_REF = Path("/workspaces/sm64-combined/sm64-binds/tas/tasvideos-7310M-120star.m64")
DEFAULT_US_WR = REPLAYS_OBRRT2 / "us-120star-wr-2026-12-10-128787-vi267189.m64"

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
    ("WDW", "0x08"): "Express Elevator--Hurry Up!",
    ("WDW", "0x10"): "Go to Town for Red Coins",
    ("WDW", "0x20"): "Quick Race Through Downtown!",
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
    ("PSS", "0x01"): "Slide Box Star",
    ("PSS", "0x02"): "Slide Under 21 Seconds",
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

# Non-dialog ROM-version mechanics and dialog-merge tech exceptions so that
# `delta.gp == delta.version + delta.optimised` accurately separates JP-vs-US
# ROM differences (dialogue, JRB no-box, RR flipped wall list) from true
# movement / routing / tech optimizations (e.g., BBH:S1 Boo dialog merges).
VERSION_DELTA_SPECS = {
    ("JRB", "0x10"): {
        "mode": "all_gp_star",
        "note": "JP skips the JRB stone-pillar star box & spawn cutscene (-101f cutscene, -10f boxless grab)",
    },
    ("RR", "0x08"): {
        "mode": "fixed",
        "value": 29,
        "note": "JP flipped wall-list order blocks the US wall-clip shortcut (+29f ROM geometry)",
    },
    ("BBH", "0x01"): {
        "mode": "fixed",
        "value": -8,
        "note": "JP Boo/Big Boo text is ~8f faster; the +94f extra dialog time is unmerged Boo pairs (optimisation gap)",
    },
    ("COTMC", "0x01"): {
        "mode": "dialog",
        "note": "JP lacks BUGFIX_DIALOG_TIME_STOP: mandatory Metal Cap switch DIALOG_011 freezes Mario (+82f)",
    },
    ("SSL", "0x08"): {
        "mode": "dialog",
        "note": "JP Eyerok intro/defeat text is much shorter than US",
    },
    ("BOB", "0x01"): {
        "mode": "dialog",
        "note": "JP King Bob-omb dialog is shorter than US",
    },
    ("CCM", "0x10"): {
        "mode": "dialog",
        "note": "JP Snowman's Lost His Head dialogs are longer than US",
    },
    ("WF", "0x01"): {
        "mode": "dialog",
        "note": "JP Whomp King intro/defeat dialogs are longer than US",
    },
    ("GRAND", "0x01"): {
        "mode": "dialog",
        "note": "JP Bowser 3 final dialog is longer than US",
    },
}

# Verified unmerged candidates to inspect, verify from Frame 0, and include if strictly faster than master.
UNMERGED_SPECS = [
    {
        "id": "thi_100c_s3",
        "label": "THI 100c + S3 (Koopa Rematch)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/thi100c_s3_v52_rebased_98357.m64",
        "out_name": "thi_100c_s3_minus14f.m64",
        "stars": [("THI", "0x40"), ("THI", "0x04")],
        "primary": ("THI", "0x04"),
        "metric": "visit_gp",
        "status": "Verified · -14f L6A2 (v52 star-fall + east-box)",
        "note": "Saves -14f real controllable L6A2 return on THI 100c + S3; built on 129,340f prefix.",
    },
    {
        "id": "bob_100c_s2",
        "label": "BoB 100c + S2 (Footrace)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/bob_100c_s2_CLOSED_minus47f_26427.m64",
        "out_name": "bob_100c_s2_minus47f.m64",
        "stars": [("BOB", "0x40"), ("BOB", "0x02")],
        "primary": ("BOB", "0x02"),
        "metric": "star_frame",
        "status": "Verified · Zone-1 GT mod-64 bundle",
        "note": "Closes BoB 100c (-50f) + S2 Footrace (-47f) back to Castle lobby. Awaiting Zone-1 mod-64 bundle.",
    },
    {
        "id": "bbh_s1",
        "label": "BBH S1 (Ghost Hunt)",
        "src": OSS2_ROOT / "runs/ds_swarm/bbh_s1_banker/cand_bbhs1_exact_ae34_31395.m64",
        "out_name": "bbh_s1_minus38f.m64",
        "stars": [("BBH", "0x01")],
        "primary": ("BBH", "0x01"),
        "metric": "star_frame",
        "status": "Verified · Exact RNG 0xae34 (-33f courtyard)",
        "note": "Open-air Boo routing saves -38f at star grab and -33f at L26 courtyard arrival with exact RNG 0xae34.",
    },
    {
        "id": "ccm_100c_s3",
        "label": "CCM 100c + S3 (Penguin Race)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/ccm_s3_v30_minus9f_4star_6926.m64",
        "out_name": "ccm_s3_minus9f.m64",
        "stars": [("CCM", "0x40"), ("CCM", "0x04")],
        "primary": ("CCM", "0x04"),
        "metric": "star_frame",
        "status": "Verified · Zone-1 GT mod-64 bundle",
        "note": "Saves -9f on Big Penguin Race exit into Castle lobby.",
    },
    {
        "id": "ccm_s6",
        "label": "CCM S6 (Wall Kicks Will Work)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/ccm_s6_v38_minus8f_prefix10971.m64",
        "out_name": "ccm_s6_minus8f.m64",
        "stars": [("CCM", "0x20")],
        "primary": ("CCM", "0x20"),
        "metric": "star_frame",
        "status": "Verified · Selector pad zeroed",
        "note": "Removes the +8f CCM:S6 act-selector pad (sel 52f -> 44f).",
    },
    {
        "id": "jrb_100c_s4",
        "label": "JRB 100c + S4 (Red Coins)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/jrb1_s69_80395_minus6f_JP.m64",
        "out_name": "jrb_100c_s4_minus6f.m64",
        "stars": [("JRB", "0x40"), ("JRB", "0x08")],
        "primary": ("JRB", "0x40"),
        "metric": "sel",
        "status": "Verified · Selector pad zeroed (-6f)",
        "note": "Removes the +6f JRB 100c act-selector pad (sel 50f -> 44f) through S4 exit; built on 129,404f prefix.",
    },
    {
        "id": "jrb_s6",
        "label": "JRB S6 (Through the Jet Stream)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/jrb_s6_v15_minus5_83806_73star.m64",
        "out_name": "jrb_s6_hub_minus5f.m64",
        "stars": [("JRB", "0x20")],
        "primary": ("JRB", "0x20"),
        "metric": "hub",
        "status": "Verified · Earlier prefix (re-graft needed)",
        "note": "Saves -5f in Castle hub approach into JRB:S6 (hub 257f -> 252f); built on an earlier master base.",
    },
    {
        "id": "ccm_s4",
        "label": "CCM S4 (Frosty Slide Red Coins)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/ccm_s4_v38_minus4f_prefix8897.m64",
        "out_name": "ccm_s4_minus4f.m64",
        "stars": [("CCM", "0x08")],
        "primary": ("CCM", "0x08"),
        "metric": "star_frame",
        "status": "Verified · Selector pad zeroed",
        "note": "Removes the +4f CCM:S4 act-selector pad (sel 48f -> 44f).",
    },
    {
        "id": "lll_100c_s5",
        "label": "LLL 100c + S5 (Volcano)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/lll_100c_v60_minus8f_59star_68709.m64",
        "out_name": "lll_100c_s5_minus8f.m64",
        "stars": [("LLL", "0x40"), ("LLL", "0x10")],
        "primary": ("LLL", "0x10"),
        "metric": "visit_gp",
        "status": "Verified · -8f controllable L6A3 (c=92 Volcano)",
        "note": "Saves -8f real controllable L6A3 return in LLL 100c shell routing (L22A2 c=92 -8f earlier); built on 129,340f prefix.",
    },
    {
        "id": "sl_s5",
        "label": "SL S5 (Shell Shreddin' Red Coins)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/sl_s5_v51_minus8f_95star_105685.m64",
        "out_name": "sl_s5_minus8f.m64",
        "stars": [("SL", "0x10")],
        "primary": ("SL", "0x10"),
        "metric": "gp",
        "status": "Verified · -8f controllable L6A2 (grounded exit)",
        "note": "Eliminates 9f dead IDLE + 1f air punch after SL:100c DLG=13 (-8f real L6A2 return); built on 129,340f prefix.",
    },
    {
        "id": "sl_s1",
        "label": "SL S1 (Snowman's Big Head)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/sl_s1_v45_minus1f_prefix103852.m64",
        "out_name": "sl_s1_gp_minus1f.m64",
        "stars": [("SL", "0x01")],
        "primary": ("SL", "0x01"),
        "metric": "gp",
        "status": "Verified · Earlier prefix (re-graft needed)",
        "note": "Saves -1f gameplay on SL:S1 (229f -> 228f); built on an earlier master base.",
    },
    {
        "id": "ttc_100c_s6",
        "label": "TTC 100c + S6 (Stop Time Red Coins)",
        "src": OSS2_ROOT / "runs/ds_swarm/shared_notes/v37_ttc_100c_s6_1f_122367.m64",
        "out_name": "ttc_100c_gp_minus1f.m64",
        "stars": [("TTC", "0x40"), ("TTC", "0x20")],
        "primary": ("TTC", "0x40"),
        "metric": "gp",
        "status": "Verified · Earlier prefix (re-graft needed)",
        "note": "Saves -1f gameplay on TTC 100c (1206f -> 1205f); built on an earlier master base.",
    },
]


def act_name(action: int) -> str:
    return ACT_NAMES.get(action, f"0x{action:08x}")


def pack_pad(pad) -> int:
    return ((int(pad[0]) & 0xFFFF) << 16) | ((int(pad[1]) & 0xFF) << 8) | (int(pad[2]) & 0xFF)


ACT_EXIT_LAND_SAVE_DIALOG = 0x00001327
ACT_STAR_DANCE_EXIT = 0x00001302
ACT_FALL_AFTER_STAR_GRAB = 0x00001904
# Death exits finish with an 81-frame forced landing in the moving group,
# outside ACT_GROUP_CUTSCENE. Falling death exits (e.g. HMC) use knockback.
ACT_DEATH_EXIT_LAND = 0x00020467
ACT_HARD_BACKWARD_GROUND_KB = 0x00020460


def is_hub_actionable(st) -> bool:
    return (
        st.level in HUB_LEVELS
        and not st.transition
        and (st.action & 0x000001C0) != 0x00000100
        and st.action not in (ACT_DEATH_EXIT_LAND, ACT_HARD_BACKWARD_GROUND_KB)
        and st.dialog < 0
        and (st.time_stop & 0x08) == 0
    )


def visit_end(visit: dict) -> int:
    return visit["actionable_frame"] or visit["star_frame"]


def replay_full_trace(path: Path, forced_rom: str | None = None, record_trace: bool = True):
    """Single-pass Frame-0 replay recording all 120 stars + Grand Star + per-frame telemetry."""
    rom, pads, problems = load_power_on_movie(str(path), forced_rom)
    emu = Emu(rom)
    n = len(pads)

    # Compact flat lists for fast indexed access
    if record_trace:
        px = [0.0] * (n + 1)
        py = [0.0] * (n + 1)
        pz = [0.0] * (n + 1)
        acts = [0] * (n + 1)
        ts_arr = [0] * (n + 1)
        dlg_arr = [-1] * (n + 1)
        lv_arr = [0] * (n + 1)
        tr_arr = [0] * (n + 1)
        pad_arr = [0] * n
    else:
        px = py = pz = acts = ts_arr = dlg_arr = lv_arr = tr_arr = pad_arr = None

    prev_masks = emu.course_masks()
    prev_stars = emu.st.stars
    prev_level = emu.st.level

    pending_exit = None
    load_frame = spawn_frame = None
    load_rng = spawn_rng = None

    visits = []
    grand_star = None
    l34_enter_frame = None
    l34_enter_rng = None

    for f in range(n):
        p = pads[f]
        if record_trace:
            pad_arr[f] = pack_pad(p)
        emu.step(p)
        st = emu.st
        lv = st.level
        act = st.action
        cur_f = emu.frame

        if record_trace:
            pos = st.pos
            px[cur_f] = pos[0]
            py[cur_f] = pos[1]
            pz[cur_f] = pos[2]
            acts[cur_f] = act
            # Count frames where Mario is actually frozen in dialog / time-stop cutscene
            # (TIME_STOP_MARIO_AND_DOORS = 0x08, or Mario in ACT_GROUP_CUTSCENE = 0x100 with active dialog/time_stop).
            # Excludes non-freezing TIME_STOP_DIALOG/ALL_OBJECTS frames where Mario is still moving (e.g. VCUTM dive).
            # JP cap switches can leave object time-stop active through a normal
            # fall and star dance. Count only a Mario freeze or an active dialog there.
            cutscene_stop = st.time_stop != 0 and act not in (ACT_FALL_AFTER_STAR_GRAB, ACT_STAR_DANCE_EXIT)
            mario_ts = ((st.time_stop & 0x08) != 0) or (
                ((act & 0x000001C0) == 0x00000100) and (st.dialog >= 0 or cutscene_stop)
            )
            ts_arr[cur_f] = 1 if mario_ts else 0
            dlg_arr[cur_f] = int(st.dialog) if st.dialog >= 0 else -1
            lv_arr[cur_f] = lv
            tr_arr[cur_f] = 1 if st.transition else 0

        if lv == 34 and prev_level != 34 and l34_enter_frame is None:
            # BitS -> final fight has no intervening castle visit.
            l34_enter_frame = cur_f
            l34_enter_rng = st.rng
            pending_exit = None

        if lv not in HUB_LEVELS and prev_level in HUB_LEVELS:
            # A new load closes the search even if the last exit never gave control.
            pending_exit = None
            load_frame, load_rng = cur_f, st.rng
            spawn_frame = spawn_rng = None

        if lv in HUB_LEVELS:
            load_frame = spawn_frame = None
            load_rng = spawn_rng = None
            if pending_exit is not None and is_hub_actionable(st):
                pending_exit["exits_course"] = True
                pending_exit["actionable_frame"] = cur_f
                pending_exit["exit"] = cur_f - pending_exit["star_frame"]
                pending_exit["gp"] = cur_f - pending_exit["spawn_frame"]
                pending_exit = None
        elif load_frame is not None and spawn_frame is None and act != 0x1300:
            # First in-course state after any act selector.
            spawn_frame, spawn_rng = cur_f, st.rng

        # Star pickup
        stars = st.stars
        if stars != prev_stars:
            masks = emu.course_masks()
            bits = next_save_bits(prev_masks, masks)
            course = bits[0]["course"] if bits else LEVEL_NAMES.get(lv, f"L{lv}")
            mask = bits[0]["mask"] if bits else 0
            # A load belongs to just one pickup. Castle stars and the second
            # star of a double start at the previous endpoint without a selector.
            previous_end = visit_end(visits[-1]) if visits else 0
            start = spawn_frame if spawn_frame is not None else previous_end
            hub = load_frame - previous_end if load_frame is not None else 0
            sel = start - load_frame if load_frame is not None else 0
            is_main = lv in MAIN_COURSE_LEVELS
            visits.append({
                "star_num": stars,
                "course": course,
                "mask": f"{mask:#04x}",
                "level": lv,
                "area": st.area,
                "star_frame": cur_f,
                "exits_course": False,
                "actionable_frame": None,
                "exit": None,
                "hub": hub,
                "sel": sel,
                "sel_pad": sel - 44 if sel and is_main else 0,
                "is_main_course": is_main,
                "is_grand_star": False,
                "gp_star": cur_f - start,
                "gp": cur_f - start,
                "load_frame": load_frame,
                "spawn_frame": start,
                "load_rng": f"{load_rng:#06x}" if load_rng is not None else None,
                "spawn_rng": f"{spawn_rng:#06x}" if spawn_rng is not None else None,
            })
            # A second pickup before returning to the hub supersedes the first.
            pending_exit = visits[-1] if lv not in HUB_LEVELS else None
            load_frame = spawn_frame = None
            load_rng = spawn_rng = None
            prev_masks = masks
            prev_stars = stars

        # Grand Star detection (ACT_JUMBO_STAR_CUTSCENE in L34)
        if grand_star is None and lv == 34 and act == 0x00001909:
            previous_end = visit_end(visits[-1]) if visits else 0
            gs_spawn = l34_enter_frame or previous_end
            grand_star = {
                "star_num": 121,
                "course": "GRAND",
                "mask": "0x01",
                "level": 34,
                "area": st.area,
                "star_frame": cur_f,
                "exit": None,
                "exits_course": False,
                "actionable_frame": None,
                "hub": gs_spawn - previous_end,
                "sel": 0,
                "sel_pad": 0,
                "is_main_course": False,
                "is_grand_star": True,
                "gp_star": cur_f - gs_spawn,
                "gp": cur_f - gs_spawn,
                "load_frame": gs_spawn,
                "spawn_frame": gs_spawn,
                "load_rng": f"{l34_enter_rng:#06x}" if l34_enter_rng is not None else None,
                "spawn_rng": f"{l34_enter_rng:#06x}" if l34_enter_rng is not None else None,
            }

        prev_level = lv

    if grand_star is not None:
        visits.append(grand_star)
        elapsed = 0
        for v in visits:
            elapsed += v["hub"] + v["sel"] + v["gp"]
            if min(v["hub"], v["sel"], v["gp"]) < 0 or elapsed != visit_end(v):
                raise ValueError(f"{path}: invalid timing at star {v['star_num']}: {elapsed} vs {visit_end(v)}")

    trace = None
    if record_trace:
        trace = {
            "n": n,
            "px": px,
            "py": py,
            "pz": pz,
            "acts": acts,
            "ts": ts_arr,
            "dlg": dlg_arr,
            "lv": lv_arr,
            "tr": tr_arr,
            "pads": pad_arr,
        }

    return {
        "rom": rom,
        "inputs": n,
        "problems": problems,
        "visits": visits,
        "grand_star_frame": grand_star["star_frame"] if grand_star else None,
        "end_level": emu.st.level,
        "end_area": emu.st.area,
        "end_stars": emu.st.stars,
        "end_rng": f"{emu.st.rng:#06x}",
        "trace": trace,
    }


def find_safe_land(tr: dict, target_frame: int, load_frame: int | None = None) -> int:
    """Find a clean pre-warp Castle Hub frame for lossless headless->visual portable landing.

    Mid-level headless portable states can desync dynamic objects (e.g. CCM snowman),
    and mid-warp frames (transition != 0) can hang the visual level script. Landing
    ~60f before course entry in Castle Hub (transition == 0, act != 0x1300) lets the
    visual engine execute the painting warp naturally and stay 0.000u bit-exact.
    """
    n = tr["n"]
    lv = tr["lv"]
    tr_arr = tr["tr"]
    acts = tr["acts"]

    anchor = min(load_frame, target_frame) if (load_frame is not None and load_frame > 0) else target_frame
    anchor = max(0, min(n, anchor))
    # First prefer a clean HUB_LEVELS frame 45..2600 frames before `anchor` (handles follow-up stars like 100c->S2 too!).
    hi = max(0, anchor - 45)
    lo = max(120, anchor - 2600)
    for f in range(hi, lo - 1, -1):
        if lv[f] in HUB_LEVELS and tr_arr[f] == 0 and acts[f] != 0x1300:
            return f
    # Fallback: any non-transition frame 45..400 frames earlier
    for f in range(hi, max(120, anchor - 400) - 1, -1):
        if tr_arr[f] == 0 and acts[f] != 0x1300:
            return f
    return max(0, anchor - 60)


def compute_visit_divergence(
    v_a: dict,
    tr_a: dict,
    v_b: dict,
    tr_b: dict,
    label_a: str = "JP",
    label_b: str = "US",
    align_mode: str = "spawn",
    same_rom: bool = False,
):
    """Compute frame-exact divergence events and compact divergence curve for two visits."""
    if align_mode == "load" and v_a.get("load_frame") and v_b.get("load_frame"):
        a0 = v_a["load_frame"]
        b0 = v_b["load_frame"]
    else:
        a0 = v_a["spawn_frame"] if v_a.get("spawn_frame") is not None else max(0, v_a["star_frame"] - (v_a["gp"] or 300))
        b0 = v_b["spawn_frame"] if v_b.get("spawn_frame") is not None else max(0, v_b["star_frame"] - (v_b["gp"] or 300))

    a_end = visit_end(v_a)
    b_end = visit_end(v_b)
    len_a = max(1, a_end - a0)
    len_b = max(1, b_end - b0)
    visit_len = max(len_a, len_b)
    common_len = min(len_a, len_b)

    events = []

    # 1. Selector pad divergence
    sel_a = v_a.get("sel")
    sel_b = v_b.get("sel")
    if sel_a is not None and sel_b is not None and sel_a != sel_b:
        d_sel = sel_a - sel_b
        lf_a = v_a.get("load_frame") or a0
        lf_b = v_b.get("load_frame") or b0
        events.append({
            "kind": "selector_pad",
            "label": f"Act selector {d_sel:+d}f ({sel_a}f vs {sel_b}f)",
            "detail": f"{label_a} spent {sel_a}f in act select vs {label_b} {sel_b}f ({d_sel:+d}f)",
            "rel_frame": 0,
            "a_frame": lf_a,
            "b_frame": lf_b,
            "dist": 0.0,
            "a_action": "ACT_SELECT",
            "b_action": "ACT_SELECT",
            "severity": "high" if abs(d_sel) >= 6 else "warn",
        })

    px_a, py_a, pz_a = tr_a["px"], tr_a["py"], tr_a["pz"]
    px_b, py_b, pz_b = tr_b["px"], tr_b["py"], tr_b["pz"]
    acts_a, acts_b = tr_a["acts"], tr_b["acts"]
    ts_a, ts_b = tr_a["ts"], tr_b["ts"]
    dlg_a, dlg_b = tr_a["dlg"], tr_b["dlg"]
    pads_a, pads_b = tr_a["pads"], tr_b["pads"]

    first_inp = None
    first_pos = None
    peak_pos = None
    peak_dist = 0.0
    diverged_frames = 0
    ts_count_a = 0
    ts_count_b = 0

    # Track contiguous time-stop mismatch blocks (dialog_tax)
    ts_mismatch_start = None
    ts_mismatch_side = None
    ts_mismatch_dlg = -1
    dialog_blocks = []

    # Choose sampling stride so curve stays compact (~80-120 points)
    stride = max(1, visit_len // 100)
    curve = []

    for rel in range(visit_len + 1):
        # Hold the shorter side at its endpoint throughout the remaining curve.
        fa = min(a_end, a0 + rel)
        fb = min(b_end, b0 + rel)

        dx = px_a[fa] - px_b[fb]
        dy = py_a[fa] - py_b[fb]
        dz = pz_a[fa] - pz_b[fb]
        dist = math.sqrt(dx * dx + dy * dy + dz * dz)

        inp_diff = 0
        if rel < common_len and pads_a[fa] != pads_b[fb]:
            inp_diff = 1
            if first_inp is None:
                first_inp = (rel, fa, fb, dist, acts_a[fa], acts_b[fb])

        # Charge the half-open interval [spawn, end), including frozen
        # EXIT_LAND_SAVE_DIALOG frames even when the dialog id is -1.
        tsa = ts_a[fa] if rel < len_a else 0
        tsb = ts_b[fb] if rel < len_b else 0
        ts_count_a += tsa
        ts_count_b += tsb

        # Only compare positions while both are in the active visit window
        if rel <= common_len:
            if dist > 20.0:
                diverged_frames += 1
                if first_pos is None:
                    first_pos = (rel, fa, fb, dist, acts_a[fa], acts_b[fb])
            if dist > peak_dist:
                peak_dist = dist
                peak_pos = (rel, fa, fb, dist, acts_a[fa], acts_b[fb])

        # Dialog / pause / time_stop block tracking
        min_ts_dur = 2 if same_rom else 8
        side = 1 if (tsa and not tsb) else (-1 if (tsb and not tsa) else 0)
        if side != 0:
            d_here = dlg_a[fa] if side == 1 else dlg_b[fb]
            if ts_mismatch_start is None:
                ts_mismatch_start = rel
                ts_mismatch_side = side
                ts_mismatch_dlg = d_here
            elif side != ts_mismatch_side:
                dur = rel - ts_mismatch_start
                if dur >= min_ts_dur:
                    dialog_blocks.append((ts_mismatch_start, dur, ts_mismatch_side, ts_mismatch_dlg))
                ts_mismatch_start = rel
                ts_mismatch_side = side
                ts_mismatch_dlg = d_here
            elif ts_mismatch_dlg < 0 and d_here >= 0:
                ts_mismatch_dlg = d_here
        else:
            if ts_mismatch_start is not None:
                dur = rel - ts_mismatch_start
                if dur >= min_ts_dur:
                    dialog_blocks.append((ts_mismatch_start, dur, ts_mismatch_side, ts_mismatch_dlg))
                ts_mismatch_start = None
                ts_mismatch_side = None

        if rel % stride == 0 or rel == visit_len:
            curve.append([
                rel,
                round(min(dist, 9999.0), 1),
                int(tsa),
                int(tsb),
                int(inp_diff),
            ])

    # 2. First input divergence
    if first_inp is not None:
        rel, fa, fb, dist, aa, ab = first_inp
        start_a = bool((pads_a[fa] >> 16) & 0x1000) if fa < a_end else False
        start_b = bool((pads_b[fb] >> 16) & 0x1000) if fb < b_end else False
        if start_a != start_b:
            pauser = label_a if start_a else label_b
            skipper = label_b if start_a else label_a
            inp_label = f"Pause skipped (+{rel}f)"
            inp_detail = f"{pauser} presses START (pause menu) at f{fa if start_a else fb} while {skipper} skips pausing (+{rel}f)"
            inp_sev = "high"
        else:
            inp_label = f"First input diff (+{rel}f)"
            inp_detail = f"Inputs diverge at +{rel}f ({label_a} f{fa} vs {label_b} f{fb})"
            inp_sev = "info"
        events.append({
            "kind": "first_input_div",
            "label": inp_label,
            "detail": inp_detail,
            "rel_frame": rel,
            "a_frame": fa,
            "b_frame": fb,
            "dist": round(dist, 1),
            "a_action": act_name(aa),
            "b_action": act_name(ab),
            "severity": inp_sev,
        })

    # 3. First 3D position divergence (> 20u)
    if first_pos is not None:
        rel, fa, fb, dist, aa, ab = first_pos
        events.append({
            "kind": "first_pos_div",
            "label": f"Position diverges (+{rel}f, {dist:.0f}u)",
            "detail": f"3D gap crosses 20u ({dist:.1f}u) at +{rel}f: {label_a} {act_name(aa)} vs {label_b} {act_name(ab)}",
            "rel_frame": rel,
            "a_frame": fa,
            "b_frame": fb,
            "dist": round(dist, 1),
            "a_action": act_name(aa),
            "b_action": act_name(ab),
            "severity": "warn" if peak_dist < 250 else "high",
        })

    # 4. Top dialog / pause / time-stop spikes (keep top 2 longest blocks)
    dialog_blocks.sort(key=lambda x: x[1], reverse=True)
    for rel, dur, side, dlg_id in dialog_blocks[:2]:
        fa = min(a_end, a0 + rel)
        fb = min(b_end, b0 + rel)
        who = label_a if side == 1 else label_b
        sign = "+" if side == 1 else "-"
        if dlg_id < 0 and dur <= 12 and ACT_EXIT_LAND_SAVE_DIALOG not in (acts_a[fa], acts_b[fb]):
            ev_label = f"Pause menu ({sign}{dur}f)"
            ev_detail = f"{who} paused / time-stopped for {dur}f starting at +{rel}f ({label_a} f{fa} vs {label_b} f{fb})"
        else:
            dlg_tag = f" DIALOG_{dlg_id:03d}" if dlg_id >= 0 else ""
            ev_label = f"Time-stop/Dialog{dlg_tag} ({sign}{dur}f)"
            ev_detail = f"{who} paused in dialog/time-stop for {dur}f starting at +{rel}f"
        events.append({
            "kind": "dialog_tax",
            "label": ev_label,
            "detail": ev_detail,
            "rel_frame": rel,
            "a_frame": fa,
            "b_frame": fb,
            "dist": round(math.dist((px_a[fa], py_a[fa], pz_a[fa]), (px_b[fb], py_b[fb], pz_b[fb])), 1),
            "a_action": act_name(acts_a[fa]),
            "b_action": act_name(acts_b[fb]),
            "severity": "high" if (dur >= 20 or (same_rom and dur >= 2)) else "warn",
        })

    # 5. Peak position divergence (if > 30u)
    if peak_pos is not None and peak_dist > 30.0:
        rel, fa, fb, dist, aa, ab = peak_pos
        events.append({
            "kind": "peak_pos_div",
            "label": f"Peak separation {dist:.0f}u (+{rel}f)",
            "detail": f"Max 3D separation {dist:.1f}u at +{rel}f: {label_a} {act_name(aa)} vs {label_b} {act_name(ab)}",
            "rel_frame": rel,
            "a_frame": fa,
            "b_frame": fb,
            "dist": round(dist, 1),
            "a_action": act_name(aa),
            "b_action": act_name(ab),
            "severity": "high" if dist >= 300 else "warn",
        })

    # Keep the grab at its own timestamp, even when the order reverses by landing.
    def add_milestone(kind, name, fa, fb):
        ra, rb = fa - a0, fb - b0
        delta = ra - rb
        events.append({
            "kind": kind,
            "label": f"{name} ({delta:+d}f)",
            "detail": f"{label_a} f{fa} ({ra}f elapsed) vs {label_b} f{fb} ({rb}f elapsed)",
            "rel_frame": min(ra, rb),
            "a_frame": fa,
            "b_frame": fb,
            "dist": round(math.dist((px_a[fa], py_a[fa], pz_a[fa]), (px_b[fb], py_b[fb], pz_b[fb])), 1),
            "a_action": act_name(acts_a[fa]),
            "b_action": act_name(acts_b[fb]),
            "severity": "high" if abs(delta) >= 15 else ("warn" if delta else "info"),
        })

    add_milestone("star_grab", "Star grab", v_a["star_frame"], v_b["star_frame"])
    if v_a["exits_course"] and v_b["exits_course"]:
        add_milestone("castle_actionable", "Castle actionable", a_end, b_end)

    # Sort events chronologically by rel_frame
    events.sort(key=lambda e: (e["rel_frame"], 0 if e["kind"] == "selector_pad" else 1))

    return {
        "align_a": a0,
        "align_b": b0,
        "safe_land_a": find_safe_land(tr_a, a0, v_a.get("load_frame")),
        "safe_land_b": find_safe_land(tr_b, b0, v_b.get("load_frame")),
        "visit_len": visit_len,
        "len_a": len_a,
        "len_b": len_b,
        "max_pos_dist": round(peak_dist, 1),
        "diverged_frames": diverged_frames,
        "time_stop_a": ts_count_a,
        "time_stop_b": ts_count_b,
        "events": events,
        "curve": curve,
    }


def update_replays_index(jp_filename: str, jp_frames: int, star120_frame: int, grand_frame: int, us_frames: int):
    """Add or update the live JP 120-star entry at the top of public/replays/index.json."""
    if not INDEX_JSON.exists():
        return
    entries = json.loads(INDEX_JSON.read_text(encoding="utf-8"))
    delta_f = jp_frames - us_frames
    mins = jp_frames / 30.0 / 60.0
    sec = (jp_frames / 30.0) % 60.0
    m_i = int(mins)
    d_sec = abs(delta_f) / 30.0
    title = f"JP 120-star run, live master: {jp_frames:,} frames ({m_i}:{sec:04.1f}), Grand Star"
    desc = (
        f"Live Japanese-ROM 120-star master, from power-on to the Grand Star, {jp_frames:,} frames "
        f"({m_i}:{sec:04.1f}). That is {delta_f:+d} frames ({d_sec:.1f}s) vs the US TASVideos 7310M WR "
        f"({us_frames:,} frames). Built with oss2 (atlas_search) and Frame-0 splicing, zero RAM edits: "
        f"120 stars at frame {star120_frame:,}, Grand Star at {grand_frame:,}. Plays on the JP ROM."
    )
    new_entry = {
        "date": datetime.date.today().isoformat(),
        "title": title,
        "description": desc,
        "file": f"obrrt2/{jp_filename}",
        "start": 0,
        "important": True,
        "links": [
            {"label": "Live Star Frame Delta & Side-by-Side Comparison (?delta=1)", "url": "?delta=1"},
        ],
    }

    # Replace existing live entry if present, else prepend before old WIP entries
    replaced = False
    for i, e in enumerate(entries):
        if isinstance(e, dict) and e.get("file", "").startswith("obrrt2/jp120-live-"):
            entries[i] = new_entry
            replaced = True
            break
    if not replaced:
        entries.insert(0, new_entry)

    INDEX_JSON.write_text(json.dumps(entries, indent=1) + "\n", encoding="utf-8")


def build_pair_payload(
    pair_id: str,
    run_a: dict,
    meta_a: dict,
    run_b: dict,
    meta_b: dict,
    same_rom: bool = False,
    unmerged_out: list | None = None,
):
    """Build a complete 121-star delta payload comparing run_a (left) vs run_b (right)."""
    unmerged_out = unmerged_out or []
    b_by_key = {(v["course"], v["mask"]): v for v in run_b["visits"]}

    stars_out = []
    tot_gp_delta = 0
    tot_gp_star_delta = 0
    tot_sel_delta = 0
    tot_dialog_delta = 0
    tot_no_dialog_delta = 0
    tot_version_delta = 0
    tot_opt_delta = 0
    tot_sel_pad = 0
    tot_hub_delta = 0
    tot_exit_delta = 0
    stars_faster = 0
    stars_tied = 0
    stars_slower = 0

    def side(v, safe_land):
        fields = ("star_frame", "actionable_frame", "exits_course", "load_frame", "spawn_frame",
                  "exit", "hub", "sel", "sel_pad", "gp_star", "gp", "spawn_rng")
        return {**{k: v[k] for k in fields}, "safe_land": safe_land}

    def save_freeze(v, trace):
        return sum(trace["ts"][f] for f in range(v["star_frame"], visit_end(v))
                   if trace["acts"][f] == ACT_EXIT_LAND_SAVE_DIALOG)

    for idx, av in enumerate(run_a["visits"], start=1):
        key = (av["course"], av["mask"])
        bv = b_by_key[key]

        d_cum = visit_end(av) - visit_end(bv)
        d_gp = av["gp"] - bv["gp"]
        d_gp_star = av["gp_star"] - bv["gp_star"]
        d_sel = av["sel"] - bv["sel"]
        d_hub = av["hub"] - bv["hub"]
        d_exit = None
        if av["exits_course"] or bv["exits_course"]:
            d_exit = (av["exit"] or 0) - (bv["exit"] or 0)
        # Match each side's own phases by star key. JP and US visit orders differ.
        d_visit = d_hub + d_sel + d_gp

        tot_gp_delta += d_gp
        tot_gp_star_delta += d_gp_star
        tot_sel_delta += d_sel
        tot_sel_pad += av["sel_pad"]
        tot_hub_delta += d_hub
        tot_exit_delta += d_exit or 0
        if d_gp < 0:
            stars_faster += 1
        elif d_gp == 0:
            stars_tied += 1
        else:
            stars_slower += 1

        div = compute_visit_divergence(
            av,
            run_a["trace"],
            bv,
            run_b["trace"],
            meta_a["short"],
            meta_b["short"],
            align_mode="spawn",
            same_rom=same_rom,
        )

        d_dialog = int(div["time_stop_a"] - div["time_stop_b"])
        d_no_dialog = d_gp - d_dialog

        if same_rom:
            d_version = 0
            version_note = "Same ROM (0f ROM-version delta)"
        else:
            # A death exit skipping the entire save dialog is a route choice.
            # Only charge the ROM for differences between like dialogs.
            save_a = save_freeze(av, run_a["trace"])
            save_b = save_freeze(bv, run_b["trace"])
            skipped_save = save_a - save_b if not (save_a and save_b) else 0
            d_version = d_dialog - skipped_save
            vspec = VERSION_DELTA_SPECS.get(key)
            if vspec is not None:
                if vspec["mode"] == "all_gp_star":
                    d_version = d_gp_star
                elif vspec["mode"] == "fixed":
                    d_version = int(vspec["value"])
                version_note = vspec["note"]
            elif skipped_save:
                version_note = "Skipping the save dialog counts toward optimisation."
            elif av["load_frame"] is None and av["is_main_course"] and d_version in (11, 12):
                version_note = f"JP 100-coin star-get dance/dialog ({d_version:+d}f vs US)"
            elif d_version:
                version_note = f"JP vs US dialog/cutscene length ({d_version:+d}f)"
            else:
                version_note = ""

        d_opt = d_gp - d_version
        tot_dialog_delta += d_dialog
        tot_no_dialog_delta += d_no_dialog
        tot_version_delta += d_version
        tot_opt_delta += d_opt

        stars_out.append({
            "index": idx,
            "star_num": av["star_num"],
            "key": f"{av['course']}:{av['mask']}",
            "course": av["course"],
            "course_name": COURSE_FULL_NAMES.get(av["course"], av["course"]),
            "mask": av["mask"],
            "star_label": STAR_LABELS.get(key, f"{av['course']} {av['mask']}"),
            "level": av["level"],
            "area": av["area"],
            "is_grand_star": av["is_grand_star"],
            "is_main_course": av["is_main_course"],
            "jp": side(av, div["safe_land_a"]),
            "us": side(bv, div["safe_land_b"]),
            "delta": {
                "cumulative": d_cum,
                "gp": d_gp,
                "gp_star": d_gp_star,
                "dialog": d_dialog,
                "no_dialog": d_no_dialog,
                "version": d_version,
                "optimised": d_opt,
                "version_note": version_note,
                "sel": d_sel,
                "hub": d_hub,
                "exit": d_exit,
                "visit_total": d_visit,
            },
            "divergence": div,
            "unmerged_ids": [],
        })

    grand_delta = run_a["grand_star_frame"] - run_b["grand_star_frame"]
    accounted = tot_hub_delta + tot_sel_delta + tot_gp_delta
    if accounted != grand_delta:
        raise ValueError(f"{pair_id}: phase sum {accounted} differs from Grand Star delta {grand_delta}")

    # Attach unmerged candidate references
    star_entry_by_key = {s["key"]: s for s in stars_out}
    unmerged_raw_save = 0
    for rec in unmerged_out:
        unmerged_raw_save += rec["save_frames"]
        for sk in rec["stars"]:
            if sk in star_entry_by_key and rec["id"] not in star_entry_by_key[sk]["unmerged_ids"]:
                star_entry_by_key[sk]["unmerged_ids"].append(rec["id"])

    left_obj = {
        "id": meta_a["id"],
        "short": meta_a["short"],
        "title": meta_a["title"],
        "file": meta_a["file"],
        "version": meta_a["version"],
        "frames": run_a["inputs"],
        "star_120_frame": run_a["visits"][119]["star_frame"],
        "grand_star_frame": run_a["grand_star_frame"],
        "stars": 120,
    }
    right_obj = {
        "id": meta_b["id"],
        "short": meta_b["short"],
        "title": meta_b["title"],
        "file": meta_b["file"],
        "version": meta_b["version"],
        "frames": run_b["inputs"],
        "star_120_frame": run_b["visits"][119]["star_frame"],
        "grand_star_frame": run_b["grand_star_frame"],
        "stars": 120,
    }

    return {
        "generated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "pair_id": pair_id,
        "same_rom": same_rom,
        "left_run": left_obj,
        "right_run": right_obj,
        # Backward-compatible aliases
        "jp_master": left_obj,
        "us_ref": right_obj,
        "summary": {
            "total_delta": run_a["inputs"] - run_b["inputs"],
            "grand_star_delta": grand_delta,
            "star_120_delta": run_a["visits"][119]["star_frame"] - run_b["visits"][119]["star_frame"],
            "gp_delta": tot_gp_delta,
            "gp_star_delta": tot_gp_star_delta,
            "sel_delta": tot_sel_delta,
            "dialog_delta": tot_dialog_delta,
            "no_dialog_delta": tot_no_dialog_delta,
            "version_delta": tot_version_delta,
            "optimised_delta": tot_opt_delta,
            "sel_pad_total": tot_sel_pad,
            "hub_delta": tot_hub_delta,
            "exit_delta": tot_exit_delta,
            "stars_faster": stars_faster,
            "stars_tied": stars_tied,
            "stars_slower": stars_slower,
            "unmerged_count": len(unmerged_out),
            "unmerged_raw_save": unmerged_raw_save,
            "unmerged_same_prefix_save": sum(u["save_frames"] for u in unmerged_out if u["same_prefix"]),
            "projected_after_unmerged": run_a["inputs"] + unmerged_raw_save,
        },
        "stars": stars_out,
        "unmerged": unmerged_out,
    }


# ---------------------------------------------------------------------------
# Manifest-driven mode (`--spec`), used by `venturi_cli.py publish`
# ---------------------------------------------------------------------------

SPEC_GENERATOR_VERSION = 3


def decode_lag(vi_doc: dict | None) -> dict[int, int]:
    """Sparse per-input-frame VI deltas (only frames whose vi_delta != 2) from a compact `vi_<id>.json`."""
    lag = (vi_doc or {}).get("lag") or {}
    out: dict[int, int] = {}
    f = 0
    for gap, d in zip(lag.get("f") or [], lag.get("d") or []):
        f += int(gap)
        out[f] = int(d)
    return out


def build_visits_vi(left_vi: dict | None, right_vi: dict | None, left_trace_visits: list | None,
                    right_trace_visits: list | None = None) -> list:
    """Per-visit (V000..V099) deterministic real-N64 VI comparison, matched by visit index."""
    if not left_vi or not right_vi:
        return []
    lv = {v["idx"]: v for v in left_vi.get("visits") or []}
    rv = {v["idx"]: v for v in right_vi.get("visits") or []}
    l_lag = decode_lag(left_vi)
    r_lag = decode_lag(right_vi)

    def spikes(lag: dict[int, int], f0: int, f1: int):
        vals = [d for f, d in lag.items() if f0 <= f < f1 and d >= 3]
        return len(vals), (max(vals) if vals else 0)

    star_frames = [(v["star_frame"], f"{v['course']}:{v['mask']}") for v in (left_trace_visits or [])]
    l_star = {f"{v['course']}:{v['mask']}": v for v in (left_trace_visits or [])}
    r_star = {f"{v['course']}:{v['mask']}": v for v in (right_trace_visits or [])}

    def span_vis(lag: dict[int, int], v: dict | None):
        if not v or v.get("spawn_frame") is None:
            return None
        f0, f1 = v["spawn_frame"], visit_end(v)
        return 2 * (f1 - f0) + sum(d - 2 for f, d in lag.items() if f0 <= f < f1)

    def watch_star(keys: list, course: str):
        """The star whose playback span (what the dual player shows) carries the largest |ΔVIs|;
        ties prefer the visit's own course (castle/hub stars can fall inside the visit span), then the last star."""
        best, best_score = None, None
        for i, k in enumerate(keys):
            a_vis, b_vis = span_vis(l_lag, l_star.get(k)), span_vis(r_lag, r_star.get(k))
            score = (abs(a_vis - b_vis) if a_vis is not None and b_vis is not None else -1,
                     k.split(":")[0].lower() == course.lower(), i)
            if best_score is None or score > best_score:
                best, best_score = k, score
        return best

    out = []
    for idx in sorted(set(lv) & set(rv)):
        a, b = lv[idx], rv[idx]
        keys = [k for sf, k in star_frames if a["start_frame"] < sf <= a["end_frame"]]
        ls, lmax = spikes(l_lag, a["start_frame"], a["end_frame"])
        rs, rmax = spikes(r_lag, b["start_frame"], b["end_frame"])
        d_vis = a["dur_vis"] - b["dur_vis"]
        out.append({
            "visit": a["visit"],
            "idx": idx,
            "course": a["course"],
            "course_right": b["course"],
            "is_100c": bool(a.get("is_100c")),
            "stars_out": a.get("stars_out"),
            "star_keys": keys,
            "primary_star_key": watch_star(keys, a["course"]),
            "left": {
                "start_frame": a["start_frame"], "end_frame": a["end_frame"],
                "frames": a["dur_frames"], "vis": a["dur_vis"], "lag_vis": a["lag_vis"],
                "spikes": ls, "max_vi_delta": lmax,
            },
            "right": {
                "start_frame": b["start_frame"], "end_frame": b["end_frame"],
                "frames": b["dur_frames"], "vis": b["dur_vis"], "lag_vis": b["lag_vis"],
                "spikes": rs, "max_vi_delta": rmax,
            },
            "d_vis": d_vis,
            "d_lag_vis": a["lag_vis"] - b["lag_vis"],
            "d_frames": a["dur_frames"] - b["dur_frames"],
            "d_sec": round(d_vis / 60.0, 3),
        })
    return out


def pick_default_star(stars: list) -> str | None:
    """Star with the largest non-zero |visit delta| (ties: earliest), else the first star."""
    best = None
    for s in stars:
        d = s["delta"].get("gp")
        if d is None or d == 0:
            continue
        if best is None or abs(d) > abs(best["delta"]["gp"]):
            best = s
    if best is None:
        return stars[0]["key"] if stars else None
    return best["key"]


def pick_default_vi_visit(visits_vi: list) -> str | None:
    """Visit with the largest non-zero |ΔVIs| (ties: earliest), else the first visit."""
    best = None
    for v in visits_vi:
        if v["d_vis"] == 0:
            continue
        if best is None or abs(v["d_vis"]) > abs(best["d_vis"]):
            best = v
    if best is None:
        return visits_vi[0]["visit"] if visits_vi else None
    return best["visit"]


def candidate_reference(candidate, reference):
    """Some unmerged prefixes end at pickup. Compare those at the grab on both sides."""
    if not candidate["exits_course"] and reference["exits_course"]:
        return {**reference, "actionable_frame": None, "exits_course": False, "exit": None, "gp": reference["gp_star"]}
    return reference


def analyze_unmerged(master: dict, others: dict, copy_files: bool = True) -> dict:
    """Frame-0 replay every UNMERGED_SPECS candidate against the JP `master` run.

    Returns {other_id: [unmerged records with divergence_vs_us against that run]}.
    """
    master_by_key = {(v["course"], v["mask"]): v for v in master["visits"]}
    idx_by_key = {f"{v['course']}:{v['mask']}": i for i, v in enumerate(master["visits"], start=1)}
    others_by_key = {oid: {(v["course"], v["mask"]): v for v in run["visits"]} for oid, run in others.items()}
    out: dict[str, list] = {oid: [] for oid in others}
    for spec in UNMERGED_SPECS:
        src = spec["src"]
        if not src.exists():
            print(f"      SKIP missing {spec['id']}: {src}")
            continue
        cand = replay_full_trace(src, forced_rom="jp", record_trace=True)
        cand_by_key = {(v["course"], v["mask"]): v for v in cand["visits"]}
        pkey = spec["primary"]
        if pkey not in cand_by_key or pkey not in master_by_key:
            print(f"      SKIP {spec['id']}: primary star {pkey} not reached")
            continue
        cv, mv = cand_by_key[pkey], master_by_key[pkey]
        mv = candidate_reference(cv, mv)
        d_sf = cv["star_frame"] - mv["star_frame"]
        d_gp = (cv["gp"] - mv["gp"]) if (cv["gp"] is not None and mv["gp"] is not None) else None
        d_sel = (cv["sel"] - mv["sel"]) if (cv["sel"] is not None and mv["sel"] is not None) else None
        d_hub = (cv["hub"] - mv["hub"]) if (cv["hub"] is not None and mv["hub"] is not None) else None
        metric = spec["metric"]
        if metric == "gp":
            save = d_gp if d_gp is not None else 0
        elif metric == "visit_gp":
            save = sum((cand_by_key[sk]["gp"] or 0) for sk in spec["stars"] if sk in cand_by_key) - sum(
                candidate_reference(cand_by_key[sk], master_by_key[sk])["gp"] for sk in spec["stars"] if sk in cand_by_key)
        elif metric == "hub":
            save = d_hub if d_hub is not None else 0
        elif metric == "sel":
            save = d_sel if d_sel is not None else 0
        else:
            save = d_sf
        same_prefix = metric == "star_frame" or d_sf == save
        if save >= 0:
            print(f"      SKIP {spec['id']}: not faster than the JP master (save={save:+d}f on {metric})")
            continue
        align_m = "load" if (d_sel and d_sel < 0 and cv.get("load_frame") and mv.get("load_frame")) else "spawn"
        first_key = spec["stars"][0]

        def span(v, by_key):
            start = by_key.get(first_key, v)
            sp = dict(v)
            if start is not v and start.get("spawn_frame") is not None:
                sp["spawn_frame"] = start["spawn_frame"]
                sp["load_frame"] = start.get("load_frame")
                sp["sel"] = start.get("sel")
            return sp

        cv_span = span(cv, cand_by_key)
        mv_span = span(mv, master_by_key)
        div_vs_master = compute_visit_divergence(
            cv_span, cand["trace"], mv_span, master["trace"], "Unmerged", "JP Master", align_mode=align_m, same_rom=True)
        if copy_files:
            REPLAYS_UNMERGED.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, REPLAYS_UNMERGED / spec["out_name"])
        primary_key_str = f"{pkey[0]}:{pkey[1]}"
        base_rec = {
            "id": spec["id"], "label": spec["label"],
            "stars": [f"{c}:{m}" for c, m in spec["stars"]],
            "primary_key": primary_key_str, "primary_index": idx_by_key[primary_key_str],
            "file": f"obrrt2/unmerged/{spec['out_name']}", "source_name": src.name, "version": "jp",
            "frames": cand["inputs"], "total_stars": len(cand["visits"]), "save_frames": save, "metric": metric,
            "same_prefix": same_prefix, "status": spec["status"], "note": spec["note"],
            "cand_spawn_frame": cv_span["spawn_frame"], "cand_star_frame": cv["star_frame"],
            "master_spawn_frame": mv_span["spawn_frame"], "master_star_frame": mv["star_frame"],
            "delta_star_frame": d_sf, "delta_gp": d_gp, "delta_sel": d_sel, "delta_hub": d_hub,
            "end_rng": cand["end_rng"], "divergence_vs_master": div_vs_master,
        }
        for oid, run in others.items():
            ob = others_by_key[oid]
            if pkey not in ob:
                continue
            div = compute_visit_divergence(
                cv_span, cand["trace"], span(candidate_reference(cv, ob[pkey]), ob), run["trace"], "Unmerged", oid, align_mode=align_m,
                same_rom=(run["rom"] == "jp"))
            out[oid].append({**base_rec, "divergence_vs_us": div})
        print(f"      OK {spec['id']:<14} save={save:+d}f ({metric}) | {cand['inputs']}f ({len(cand['visits'])}★)")
    return out


def spec_main(spec_path: Path, force: bool = False) -> int:
    """Write one pair JSON per `spec["pairs"]` entry (skipping pairs whose `cache_key` is unchanged).

    spec = {
      "runs":  [{"id", "path", "rom", "short", "title", "file", "sha256", "vi_json"?}],
      "pairs": [{"id", "left", "right", "out", "cache_key"}],
      "unmerged": true|false,          # attach UNMERGED_SPECS to pairs whose left run is JP
      "copy_unmerged": true|false,
    }
    """
    spec = json.loads(Path(spec_path).read_text(encoding="utf-8"))
    runs_meta = {r["id"]: r for r in spec["runs"]}
    todo = []
    for p in spec["pairs"]:
        out = Path(p["out"])
        if not force and out.exists():
            try:
                old = json.loads(out.read_text(encoding="utf-8"))
                if old.get("generator_version") == SPEC_GENERATOR_VERSION and old.get("cache_key") == p["cache_key"]:
                    print(f"      cached {out.name} ({p['id']})")
                    continue
            except (OSError, ValueError):
                pass
        todo.append(p)
    if not todo:
        print("All pair delta JSONs are up to date.")
        return 0

    need = sorted({p["left"] for p in todo} | {p["right"] for p in todo})
    traces = {}
    for rid in need:
        m = runs_meta[rid]
        print(f"      Replaying {rid} ({m['rom']}) from Frame 0: {m['path']}")
        tr = replay_full_trace(Path(m["path"]), forced_rom=m["rom"], record_trace=True)
        if len(tr["visits"]) != 121:
            raise SystemExit(f"ERROR: {rid}: expected 121 visits (120 stars + Grand Star), got {len(tr['visits'])}")
        traces[rid] = tr
        print(f"      {rid}: {tr['inputs']}f, 120★@{tr['visits'][119]['star_frame']}, Grand@{tr['grand_star_frame']}")

    vi_docs = {}
    for rid in need:
        vj = runs_meta[rid].get("vi_json")
        vi_docs[rid] = json.loads(Path(vj).read_text(encoding="utf-8")) if vj and Path(vj).exists() else None

    unmerged_by_left: dict[str, dict] = {}
    if spec.get("unmerged", True):
        for jp_id in sorted({p["left"] for p in todo if runs_meta[p["left"]]["rom"] == "jp"}):
            others = {p["right"]: traces[p["right"]] for p in todo if p["left"] == jp_id}
            print(f"      Analyzing unmerged JP candidates vs {jp_id} …")
            unmerged_by_left[jp_id] = analyze_unmerged(traces[jp_id], others, spec.get("copy_unmerged", True))

    for p in todo:
        lid, rid = p["left"], p["right"]
        ml, mr = runs_meta[lid], runs_meta[rid]
        meta = lambda m: {"id": m["id"], "short": m["short"], "title": m["title"], "file": m["file"], "version": m["rom"]}
        same_rom = ml["rom"] == mr["rom"]
        unm = unmerged_by_left.get(lid, {}).get(rid, [])
        payload = build_pair_payload(p["id"], traces[lid], meta(ml), traces[rid], meta(mr), same_rom=same_rom, unmerged_out=unm)
        payload["cache_key"] = p["cache_key"]
        payload["generator_version"] = SPEC_GENERATOR_VERSION
        payload["left_run"]["sha256"] = ml.get("sha256")
        payload["right_run"]["sha256"] = mr.get("sha256")
        visits_vi = build_visits_vi(vi_docs[lid], vi_docs[rid], traces[lid]["visits"], traces[rid]["visits"])
        payload["visits_vi"] = visits_vi
        lv, rv = vi_docs[lid], vi_docs[rid]
        payload["vi_summary"] = ({
            "left_vis": lv["total_vis"], "right_vis": rv["total_vis"], "delta_vis": lv["total_vis"] - rv["total_vis"],
            "left_lag_vis": lv["total_lag_vis"], "right_lag_vis": rv["total_lag_vis"],
            "delta_lag_vis": lv["total_lag_vis"] - rv["total_lag_vis"],
            "delta_sec": round((lv["total_vis"] - rv["total_vis"]) / 60.0, 3),
            "visits_faster": sum(1 for v in visits_vi if v["d_vis"] < 0),
            "visits_tied": sum(1 for v in visits_vi if v["d_vis"] == 0),
            "visits_slower": sum(1 for v in visits_vi if v["d_vis"] > 0),
        } if lv and rv else None)
        payload["default_star"] = pick_default_star(payload["stars"])
        payload["default_vi_visit"] = pick_default_vi_visit(visits_vi)
        out = Path(p["out"])
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        s = payload["summary"]
        vs = payload["vi_summary"] or {}
        print(f"      Wrote {out.name:<40} ({out.stat().st_size / 1024:6.1f} KB) | {s['total_delta']:+d}f total, "
              f"Grand {s['grand_star_delta']:+d}f, ΔVIs {vs.get('delta_vis', 0):+d} | default star {payload['default_star']}, "
              f"visit {payload['default_vi_visit']}")
    return 0


def main():
    ap = argparse.ArgumentParser(description="Generate multi-pair star delta JSONs and copy verified replays for sm64-viewer.")
    ap.add_argument("--jp-master", type=Path, default=DEFAULT_JP_MASTER)
    ap.add_argument("--us-ref", type=Path, default=DEFAULT_US_REF)
    ap.add_argument("--us-wr", type=Path, default=DEFAULT_US_WR)
    ap.add_argument("--no-copy", action="store_true", help="Skip copying .m64 files into public/replays/")
    ap.add_argument("--no-index", action="store_true", help="Skip updating public/replays/index.json")
    ap.add_argument("--spec", type=Path, help="manifest-driven mode (venturi_cli.py publish): JSON of runs + pairs to write")
    ap.add_argument("--force", action="store_true", help="with --spec: regenerate pairs even if their cache_key is unchanged")
    args = ap.parse_args()
    if args.spec:
        sys.exit(spec_main(args.spec, force=args.force))

    print(f"[1/5] Replaying JP master: {args.jp_master}")
    jp = replay_full_trace(args.jp_master, forced_rom="jp", record_trace=True)
    assert len(jp["visits"]) == 121, f"Expected 121 visits (120 stars + Grand Star) in JP master, got {len(jp['visits'])}"
    print(f"      JP PASS: {jp['inputs']}f, 120★@{jp['visits'][119]['star_frame']}, Grand@{jp['grand_star_frame']}")

    print(f"[2/5] Replaying US 7310M reference: {args.us_ref}")
    us = replay_full_trace(args.us_ref, forced_rom="us", record_trace=True)
    assert len(us["visits"]) == 121, f"Expected 121 visits (120 stars + Grand Star) in US ref, got {len(us['visits'])}"
    print(f"      US 7310M PASS: {us['inputs']}f, 120★@{us['visits'][119]['star_frame']}, Grand@{us['grand_star_frame']}")

    print(f"[3/5] Replaying US 120★ WR: {args.us_wr}")
    us_wr = replay_full_trace(args.us_wr, forced_rom="us", record_trace=True)
    assert len(us_wr["visits"]) == 121, f"Expected 121 visits (120 stars + Grand Star) in US WR, got {len(us_wr['visits'])}"
    print(f"      US WR PASS: {us_wr['inputs']}f, 120★@{us_wr['visits'][119]['star_frame']}, Grand@{us_wr['grand_star_frame']}")

    jp_out_name = f"jp120-live-{jp['inputs']}.m64"
    us_out_name = f"us120-7310m-{us['inputs']}.m64"
    us_wr_out_name = args.us_wr.name

    if not args.no_copy:
        REPLAYS_OBRRT2.mkdir(parents=True, exist_ok=True)
        REPLAYS_UNMERGED.mkdir(parents=True, exist_ok=True)
        # Keep older jp120-live-*.m64 snapshots intact so existing links never break.
        shutil.copy2(args.jp_master, REPLAYS_OBRRT2 / jp_out_name)
        shutil.copy2(args.us_ref, REPLAYS_OBRRT2 / us_out_name)
        if args.us_wr.resolve() != (REPLAYS_OBRRT2 / us_wr_out_name).resolve():
            shutil.copy2(args.us_wr, REPLAYS_OBRRT2 / us_wr_out_name)

    us_by_key = {(v["course"], v["mask"]): v for v in us["visits"]}
    jp_by_key = {(v["course"], v["mask"]): v for v in jp["visits"]}
    us_wr_by_key = {(v["course"], v["mask"]): v for v in us_wr["visits"]}

    # Build primary star index lookup from JP order (same 121 stars)
    jp_idx_by_key = {f"{v['course']}:{v['mask']}": i for i, v in enumerate(jp["visits"], start=1)}

    print("[4/5] Verifying and analyzing unmerged JP candidates from Frame 0...")
    unmerged_out_7310m = []
    unmerged_out_us_wr = []
    for spec in UNMERGED_SPECS:
        src = spec["src"]
        if not src.exists():
            print(f"      SKIP missing {spec['id']}: {src}")
            continue
        cand = replay_full_trace(src, forced_rom="jp", record_trace=True)
        cand_by_key = {(v["course"], v["mask"]): v for v in cand["visits"]}
        pkey = spec["primary"]
        if pkey not in cand_by_key or pkey not in jp_by_key:
            print(f"      SKIP {spec['id']}: primary star {pkey} not reached")
            continue

        cv = cand_by_key[pkey]
        mv = jp_by_key[pkey]
        mv = candidate_reference(cv, mv)
        d_sf = cv["star_frame"] - mv["star_frame"]
        d_gp = (cv["gp"] - mv["gp"]) if (cv["gp"] is not None and mv["gp"] is not None) else None
        d_sel = (cv["sel"] - mv["sel"]) if (cv["sel"] is not None and mv["sel"] is not None) else None
        d_hub = (cv["hub"] - mv["hub"]) if (cv["hub"] is not None and mv["hub"] is not None) else None

        metric = spec["metric"]
        if metric == "star_frame":
            save = d_sf
            same_prefix = True
        elif metric == "gp":
            save = d_gp if d_gp is not None else 0
            same_prefix = (d_sf == save)
        elif metric == "visit_gp":
            c_tot = sum((cand_by_key[sk]["gp"] or 0) for sk in spec["stars"] if sk in cand_by_key)
            m_tot = sum(candidate_reference(cand_by_key[sk], jp_by_key[sk])["gp"] for sk in spec["stars"] if sk in cand_by_key)
            save = c_tot - m_tot
            same_prefix = (d_sf == save)
        elif metric == "hub":
            save = d_hub if d_hub is not None else 0
            same_prefix = (d_sf == save)
        elif metric == "sel":
            save = d_sel if d_sel is not None else 0
            same_prefix = (d_sf == save)
        else:
            save = d_sf
            same_prefix = True

        if save >= 0:
            print(f"      SKIP {spec['id']}: not faster than current master (save={save:+d}f on {metric})")
            continue

        align_m = "load" if (d_sel and d_sel < 0 and cv.get("load_frame") and mv.get("load_frame")) else "spawn"
        first_key = spec["stars"][0]
        cv_start = cand_by_key.get(first_key, cv)
        mv_start = jp_by_key.get(first_key, mv)
        cv_span = dict(cv)
        mv_span = dict(mv)
        if cv_start is not cv and cv_start.get("spawn_frame") is not None:
            cv_span["spawn_frame"] = cv_start["spawn_frame"]
            cv_span["load_frame"] = cv_start.get("load_frame")
            cv_span["sel"] = cv_start.get("sel")
        if mv_start is not mv and mv_start.get("spawn_frame") is not None:
            mv_span["spawn_frame"] = mv_start["spawn_frame"]
            mv_span["load_frame"] = mv_start.get("load_frame")
            mv_span["sel"] = mv_start.get("sel")

        div_vs_master = compute_visit_divergence(
            cv_span, cand["trace"], mv_span, jp["trace"], "Unmerged", "Merged JP", align_mode=align_m, same_rom=True
        )

        def make_div_vs_us(u_by_key, u_trace, u_label):
            uv = candidate_reference(cv, u_by_key[pkey])
            uv_start = u_by_key.get(first_key, uv)
            uv_span = dict(uv)
            if uv_start is not uv and uv_start.get("spawn_frame") is not None:
                uv_span["spawn_frame"] = uv_start["spawn_frame"]
                uv_span["load_frame"] = uv_start.get("load_frame")
                uv_span["sel"] = uv_start.get("sel")
            return compute_visit_divergence(
                cv_span, cand["trace"], uv_span, u_trace, "Unmerged", u_label, align_mode=align_m
            )

        div_vs_7310m = make_div_vs_us(us_by_key, us["trace"], "US 7310M")
        div_vs_us_wr = make_div_vs_us(us_wr_by_key, us_wr["trace"], "US WR")

        if not args.no_copy:
            shutil.copy2(src, REPLAYS_UNMERGED / spec["out_name"])

        star_keys_str = [f"{c}:{m}" for c, m in spec["stars"]]
        primary_key_str = f"{pkey[0]}:{pkey[1]}"

        base_rec = {
            "id": spec["id"],
            "label": spec["label"],
            "stars": star_keys_str,
            "primary_key": primary_key_str,
            "primary_index": jp_idx_by_key[primary_key_str],
            "file": f"obrrt2/unmerged/{spec['out_name']}",
            "source_name": src.name,
            "version": "jp",
            "frames": cand["inputs"],
            "total_stars": len(cand["visits"]),
            "save_frames": save,
            "metric": metric,
            "same_prefix": same_prefix,
            "status": spec["status"],
            "note": spec["note"],
            "cand_spawn_frame": cv_span["spawn_frame"],
            "cand_star_frame": cv["star_frame"],
            "master_spawn_frame": mv_span["spawn_frame"],
            "master_star_frame": mv["star_frame"],
            "delta_star_frame": d_sf,
            "delta_gp": d_gp,
            "delta_sel": d_sel,
            "delta_hub": d_hub,
            "end_rng": cand["end_rng"],
            "divergence_vs_master": div_vs_master,
        }
        unmerged_out_7310m.append({**base_rec, "divergence_vs_us": div_vs_7310m})
        unmerged_out_us_wr.append({**base_rec, "divergence_vs_us": div_vs_us_wr})
        print(f"      OK {spec['id']:<14} save={save:+d}f ({metric}) | {cand['inputs']}f ({len(cand['visits'])}★) -> {spec['out_name']}")

    meta_jp = {
        "id": "jp_master",
        "short": "JP Master",
        "title": f"JP 120★ Live Master ({jp['inputs']:,}f)",
        "file": f"obrrt2/{jp_out_name}",
        "version": "jp",
    }
    meta_7310m = {
        "id": "us_7310m",
        "short": "Old US 7310M",
        "title": f"Old US 120★ WR 7310M ({us['inputs']:,}f)",
        "file": f"obrrt2/{us_out_name}",
        "version": "us",
    }
    meta_us_wr = {
        "id": "us_wr",
        "short": "New US WR",
        "title": f"New US 120★ WR ({us_wr['inputs']:,}f)",
        "file": f"obrrt2/{us_wr_out_name}",
        "version": "us",
    }

    print("[5/5] Building & writing all 3 pairwise star delta JSONs...")
    DELTA_DIR.mkdir(parents=True, exist_ok=True)

    pairs_to_write = [
        ("jp_master-us_7310m", jp, meta_jp, us, meta_7310m, False, unmerged_out_7310m, DELTA_JSON_OUT),
        ("us_wr-us_7310m", us_wr, meta_us_wr, us, meta_7310m, True, [], DELTA_US_WR_VS_7310M_OUT),
        ("jp_master-us_wr", jp, meta_jp, us_wr, meta_us_wr, False, unmerged_out_us_wr, DELTA_JP_VS_US_WR_OUT),
    ]

    for pid, ra, ma, rb, mb, srom, unm, out_path in pairs_to_write:
        payload = build_pair_payload(pid, ra, ma, rb, mb, same_rom=srom, unmerged_out=unm)
        out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        size_kb = out_path.stat().st_size / 1024.0
        s = payload["summary"]
        print(
            f"      Wrote {out_path.name:<34} ({size_kb:5.1f} KB) | "
            f"{ma['short']} {ra['inputs']:,}f vs {mb['short']} {rb['inputs']:,}f "
            f"({s['total_delta']:+d}f total, 120★ {s['star_120_delta']:+d}f, Grand {s['grand_star_delta']:+d}f, "
            f"ver {s['version_delta']:+d}f, opt {s['optimised_delta']:+d}f)"
        )

    if not args.no_index:
        update_replays_index(
            jp_out_name,
            jp["inputs"],
            jp["visits"][119]["star_frame"],
            jp["grand_star_frame"],
            us["inputs"],
        )
        print(f"Updated {INDEX_JSON} with {jp_out_name}")


if __name__ == "__main__":
    main()
