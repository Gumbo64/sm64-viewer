#!/usr/bin/env python3
"""Build the static OSS2 showcase served by GitHub Pages (frontend/public/oss2/).

The live Atlas Explorer talks to oss2_viz_server.py on :8095. GitHub Pages has no
server, so this script calls the *same* payload builders that the server uses and
writes their JSON responses to files that `src/oss2/api.js` maps the API onto:

  oss2/index.json                         {static, generated, runs, atlases, featured}
  oss2/atlases/<file>.json                == /api/oss2/atlas?atlas=<file>
  oss2/runs/<run>/atlas.json              == /api/oss2/atlas?run=<run>
  oss2/runs/<run>/run_data/<L>_<A>.json   == /api/oss2/run_data?run=<run>&level=L&area=A
  oss2/runs/<run>/replays/<cell>.m64      == /api/oss2/replay.m64?run=<run>&cell=<cell>
                                             (only for the cells listed in index.json)
  /api/oss2/run_data?run=<run> (no level) loads the zone index.json lists as auto_zone.

Never copies saves/, tree.bin, cells.jsonl or ROMs -- only derived JSON + small .m64s.

Usage (from sm64-viewer/frontend):
  python3 scripts/build_oss2_static.py \
      --atlas star120_jp.json --atlas coin100_bob_koopa_jp.json ... \
      --run star16_wr_jp_e24 --run battletest_v081_sl_100c_s5_v2
"""
import argparse
import importlib.util
import json
import os
import shutil
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
FRONTEND = os.path.dirname(HERE)
DEFAULT_OSS2 = os.path.abspath(os.path.join(FRONTEND, "..", "..", "sm64-AI-binds", "objective-rrt-v2"))

REPLAY_KEYS = ("enter_cell", "leave_cell", "best_cell", "payoff_cell",
               "cross_0_to_1_cell", "cross_1_to_0_cell", "side0_cell", "side1_cell")


def load_server(oss2_root):
    path = os.path.join(oss2_root, "oss2", "tools", "oss2_viz_server.py")
    spec = importlib.util.spec_from_file_location("oss2_viz_server", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def dump(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, separators=(",", ":"), allow_nan=False, default=lambda o: None)


def walk(node):
    yield node
    for ch in node.get("children") or []:
        yield from walk(ch)


def freeze_live(obj):
    """Snapshots are never live; drop ages that only make sense against a running search."""
    if isinstance(obj, dict):
        if "live" in obj:
            obj["live"] = False
        obj.pop("age_s", None)
        for v in obj.values():
            freeze_live(v)
    elif isinstance(obj, list):
        for v in obj:
            freeze_live(v)
    return obj


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--oss2-root", default=DEFAULT_OSS2)
    ap.add_argument("--out", default=os.path.join(FRONTEND, "public", "oss2"))
    ap.add_argument("--atlas", action="append", default=[], help="atlas filename in oss2/atlases (repeatable)")
    ap.add_argument("--featured", action="append", default=[], help="atlas filenames to list first")
    ap.add_argument("--run", action="append", default=[], help="run directory name in runs/ (repeatable)")
    ap.add_argument("--max-cells", type=int, default=1500, help="per-zone cell cap (stratified like the server)")
    ap.add_argument("--min-zone-cells", type=int, default=50, help="skip zones with fewer cells")
    ap.add_argument("--max-replay-kb", type=int, default=1500, help="per-run budget for pre-built .m64 replays")
    args = ap.parse_args()

    srv = load_server(args.oss2_root)
    if os.path.isdir(args.out):
        shutil.rmtree(args.out)
    os.makedirs(args.out)

    # ---- atlases ----
    all_meta = {a["filename"]: a for a in srv.list_atlases()}
    atlases = []
    for fname in args.atlas:
        if fname not in all_meta:
            sys.exit(f"atlas not found: {fname}")
        payload = srv.get_atlas_payload(atlas_file=fname)
        if payload.get("error"):
            sys.exit(f"{fname}: {payload['error']}")
        dump(os.path.join(args.out, "atlases", fname), payload)
        meta = dict(all_meta[fname])
        meta.pop("mtime", None)
        meta["version"] = (meta.get("params") or {}).get("version")
        meta.pop("params", None)
        atlases.append(meta)
        print(f"atlas {fname}: {meta['stages_count']} stages / {meta['facets_count']} facets")
    order = {f: i for i, f in enumerate(args.featured)}
    atlases.sort(key=lambda a: (order.get(a["filename"], len(order)), a["filename"]))
    for a in atlases:
        a["featured"] = a["filename"] in order

    # ---- runs ----
    run_meta = {r["name"]: r for r in srv.list_runs()}
    runs = []
    for name in args.run:
        parsed = srv.get_parsed_run(name)
        if parsed is None:
            sys.exit(f"run not found: {name}")
        rdir = os.path.join(args.out, "runs", name)
        atlas_payload = freeze_live(srv.get_atlas_payload(run_name=name))

        # Pre-build replays for facet transition cells (stages first), within budget.
        version = srv.get_run_version(name, parsed=parsed)
        tree = srv.get_tree_bin(name)
        cells = []
        nodes = list(walk(atlas_payload["atlas"]))
        nodes.sort(key=lambda n: (n.get("kind") != "Stage", n["id"]))
        for n in nodes:
            rep = (n.get("stats") or {}).get("replays") or {}
            for k in REPLAY_KEYS:
                c = rep.get(k)
                if isinstance(c, dict) and c.get("id") is not None:
                    cells.append(int(c["id"]))
        best_id = None
        if parsed.all_cells_by_id:
            best = max(parsed.all_cells_by_id.values(), key=lambda c: (c[8], c[7], -c[3]))
            best_id = int(best[0])
            cells.insert(0, best_id)
        replay_ids, budget = [], args.max_replay_kb * 1024
        seen = set()
        for cid in cells:
            if cid in seen or tree is None:
                continue
            seen.add(cid)
            cell = parsed.all_cells_by_id.get(cid)
            if cell is None:
                continue
            try:
                pads = tree.build_replay(int(cell[1]))
            except IndexError:
                continue
            if not pads:  # root cell: nothing to watch
                continue
            blob = srv.build_m64_header(len(pads) // 4, version) + pads
            if len(blob) > budget:
                continue
            budget -= len(blob)
            p = os.path.join(rdir, "replays", f"{cid}.m64")
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(blob)
            replay_ids.append(cid)

        auto = srv.get_run_data_payload(name, max_cells=args.max_cells)
        auto_zone = [auto["level"], auto["area"]]
        zones = [[z["level"], z["area"]] for z in parsed.zones
                 if z["cells"] >= args.min_zone_cells or [z["level"], z["area"]] == auto_zone]
        keep = {(l, a) for l, a in zones}
        def only_kept(zs):
            return [z for z in zs or [] if (z.get("level"), z.get("area")) in keep]
        for level, area in zones:
            payload = freeze_live(srv.get_run_data_payload(name, level, area, max_cells=args.max_cells))
            payload["zones"] = only_kept(payload.get("zones"))
            dump(os.path.join(rdir, "run_data", f"{level}_{area}.json"), payload)
        tel = atlas_payload.get("run_telemetry")
        if tel:
            tel["zones"] = only_kept(tel.get("zones"))
        dump(os.path.join(rdir, "atlas.json"), atlas_payload)

        meta = freeze_live(dict(run_meta.get(name) or {"name": name}))
        meta.update({
            "live": False,
            "static": True,
            "version": version,
            "max_stars": parsed.max_stars,
            "max_keys": parsed.max_keys,
            "best_frames": parsed.best_frames,
            "cells_count": parsed.total_cells,
            "zones": zones,
            "auto_zone": auto_zone,
            "replays": replay_ids,
            "best_cell": best_id,
        })
        runs.append(meta)
        print(f"run {name}: {parsed.total_cells} cells, {len(zones)} zones, {len(replay_ids)} replays")

    dump(os.path.join(args.out, "index.json"), {
        "static": True,
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "runs": runs,
        "atlases": atlases,
    })
    total = 0
    for root, _, files in os.walk(args.out):
        total += sum(os.path.getsize(os.path.join(root, f)) for f in files)
    print(f"wrote {args.out} ({total / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
