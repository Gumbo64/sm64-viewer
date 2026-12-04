#!/usr/bin/env bash
# Regenerate frontend/public/oss2/ (static OSS2 Atlas showcase for GitHub Pages).
# Needs a local sm64-AI-binds checkout next to sm64-viewer; run from anywhere.
set -euo pipefail
cd "$(dirname "$0")/.."
PY=${PYTHON:-/workspaces/sm64-combined/sm64-binds/python/.venv/bin/python}
command -v "$PY" >/dev/null 2>&1 || PY=python3

# Featured first (listed at the top of the atlas picker), then every atlas that
# passes `atlas_audit validate` (star16_crackhex*, star16_moatwarp_jp v1 fail and are left out).
FEATURED=(star120_jp star16_moatwarp_jp_v2 star16_1trip_jp coin100_bob_koopa_jp coin100_thi_koopa_jp coin100_wf)
OTHERS=(bob_coins bob_rush coin100_bbh coin100_bob_jp coin100_hmc_jp coin100_jrb coin100_pass1_bits_s1
  coin100_pass1_bowser3 coin100_pass1_rr_s4_exp coin100_rr_jp coin100_sl coin100_sl_jp coin100_ssl
  coin100_ssl_jp coin100_thi_jp coin100_ttc coin100_ttc_jp coin100_ttm_jp coin100_wdw_jp grounds_explore
  pss_abc star0 star16 star16_1trip star16_basement star16_bob_1trip star16_lblj star16_proven_1trip)
RUNS=(star16_wr_jp_e24 battletest_v081_sl_100c_s5_v2)

args=()
for a in "${FEATURED[@]}"; do args+=(--atlas "$a.json" --featured "$a.json"); done
for a in "${OTHERS[@]}"; do args+=(--atlas "$a.json"); done
for r in "${RUNS[@]}"; do args+=(--run "$r"); done
exec "$PY" scripts/build_oss2_static.py "${args[@]}" "$@"
