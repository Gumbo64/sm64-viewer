// Universal Side-by-Side (Compare) state: everything about which runs exist comes from
// public/replays/runs_manifest.json (written by `venturi_cli.py publish`); nothing about a
// particular run (ids, frame counts, deltas, featured stars) is hardcoded here.

const VALID_SORTS = new Set([
  'index',
  'course',
  'jp',
  'us',
  'gp',
  'no_dialog',
  'version',
  'optimised',
  'peak',
  'unmerged',
]);
const VALID_DIRS = new Set(['asc', 'desc']);
const VALID_PAIRS = new Set(['jp-us', 'unm-jp', 'unm-us']);
const VALID_SPEEDS = new Set([0.25, 0.5, 1, 2, 4]);
export const VALID_METRICS = new Set(['frames', 'vi']);
export const VALID_VI_SORTS = new Set(['idx', 'abs', 'dvis', 'dlag', 'course']);

/** Pre-manifest run ids (old `?delta=1&left=…` links) -> 2D matrix cell [rom, metric]. */
export const LEGACY_RUN_CELLS = {
  us_wr: ['us', 'frames'],
  us_frames: ['us', 'frames'],
  us_vi: ['us', 'vi'],
  jp_master: ['jp', 'vi'],
  jp_frames: ['jp', 'frames'],
  jp_vi: ['jp', 'vi'],
};

const SCROLL_STORAGE_KEY = 'sm64-viewer:delta-scroll';

/** Default sort direction on first click of each table column header. */
export const DEFAULT_SORT_DIR = {
  index: 'asc',
  course: 'asc',
  jp: 'asc',
  us: 'asc',
  gp: 'desc',
  no_dialog: 'desc',
  version: 'desc',
  optimised: 'desc',
  peak: 'desc',
  unmerged: 'asc',
};
export const DEFAULT_VI_SORT_DIR = { idx: 'asc', abs: 'desc', dvis: 'asc', dlag: 'asc', course: 'asc' };

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

let manifestPromise = null;

/** Fetch (once per page) and validate runs_manifest.json. */
export function fetchRunsManifest(base, fetchImpl = globalThis.fetch) {
  if (!manifestPromise) {
    manifestPromise = fetchImpl(`${base}replays/runs_manifest.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} loading replays/runs_manifest.json`);
        return r.json();
      })
      .then(validateManifest)
      .catch((e) => {
        manifestPromise = null;
        throw e;
      });
  }
  return manifestPromise;
}

/** For tests: forget the cached manifest promise. */
export function resetManifestCache() {
  manifestPromise = null;
}

export function validateManifest(raw) {
  if (!raw || !Array.isArray(raw.runs) || !raw.runs.length) throw new Error('runs_manifest.json has no runs');
  const ids = new Set(raw.runs.map((r) => r.id));
  if (!ids.has(raw.reference_id)) throw new Error(`runs_manifest.json: reference_id ${raw.reference_id} is not a run`);
  return { aliases: {}, matrix: {}, pairs: [], ...raw };
}

export function getRun(manifest, id) {
  return manifest?.runs.find((r) => r.id === id) || null;
}

/** Map any run id (canonical, manifest alias, legacy `us_wr`/`jp_master`, or `ref`) to a manifest run id, else null. */
export function resolveRunId(manifest, id) {
  if (!manifest || !id) return null;
  if (getRun(manifest, id)) return id;
  if (id === 'ref' || id === 'reference') return manifest.reference_id;
  const alias = manifest.aliases?.[id];
  if (alias && getRun(manifest, alias)) return alias;
  const cell = LEGACY_RUN_CELLS[id];
  if (cell) {
    const viaMatrix = manifest.matrix?.[cell[0]]?.[cell[1]];
    if (viaMatrix && getRun(manifest, viaMatrix)) return viaMatrix;
  }
  return null;
}

/** The run (if any) whose canonical or +1f Mupen64Plus file is the replay at `source` (a URL or replays/-relative path). */
export function runForFile(manifest, source) {
  if (!manifest || !source) return null;
  const tail = decodeURIComponent(String(source)).split('?')[0];
  return (
    manifest.runs.find(
      (r) => (r.file && tail.endsWith(`replays/${r.file}`)) || (r.file && tail === r.file) || (r.file_mupen64plus && tail.endsWith(r.file_mupen64plus)),
    ) || null
  );
}

const MATRIX_LABEL = { us: 'US', jp: 'JP' };
const METRIC_LABEL = { frames: 'Frames', vi: 'VI' };

/** One-click preset pills auto-built from the 2D (US, JP) × (Frames, VI) matrix. */
export function buildPresets(manifest) {
  if (!manifest) return [];
  const ref = manifest.reference_id;
  const m = manifest.matrix || {};
  const cell = (rom, metric) => resolveRunId(manifest, m[rom]?.[metric]);
  const raw = [];
  for (const rom of ['us', 'jp']) {
    for (const metric of ['frames', 'vi']) {
      raw.push({ label: `${MATRIX_LABEL[rom]} ${METRIC_LABEL[metric]} vs Ref`, left: cell(rom, metric), right: ref, metric });
    }
  }
  raw.push({ label: 'JP vs US WR', left: cell('jp', 'vi'), right: cell('us', 'frames'), metric: 'frames' });
  for (const rom of ['us', 'jp']) {
    if (cell(rom, 'vi') !== cell(rom, 'frames'))
      raw.push({ label: `${MATRIX_LABEL[rom]} VI vs ${MATRIX_LABEL[rom]} Frames`, left: cell(rom, 'vi'), right: cell(rom, 'frames'), metric: 'vi' });
  }
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    if (!p.left || !p.right || p.left === p.right) continue;
    const id = `${p.left}-${p.right}-${p.metric}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ...p, id, highlight: out.length === 0 });
  }
  return out;
}

/** The manifest's default comparison: the first preset (US Frames vs Ref), else the first pair. */
export function defaultComparison(manifest) {
  const p = buildPresets(manifest)[0];
  if (p) return { left: p.left, right: p.right, metric: p.metric };
  const pair = manifest?.pairs?.[0];
  if (pair) return { left: pair.left, right: pair.right, metric: 'frames' };
  return { left: manifest?.runs[0]?.id || null, right: manifest?.reference_id || null, metric: 'frames' };
}

/** Resolve (left, right) against the manifest into valid, distinct run ids. */
export function normalizeRunPair(manifest, leftRaw, rightRaw) {
  const def = defaultComparison(manifest);
  let left = resolveRunId(manifest, leftRaw) || def.left;
  let right = resolveRunId(manifest, rightRaw) || (left === def.right ? def.left : def.right);
  if (left === right) {
    const other = left === manifest.reference_id ? def.left : manifest.reference_id;
    right = other && other !== left ? other : manifest.runs.find((r) => r.id !== left)?.id || right;
  }
  return { left, right };
}

/** Precomputed pair dataset for an ordered (left, right), and whether to flip Left <-> Right. */
export function findPair(manifest, left, right) {
  for (const p of manifest?.pairs || []) {
    if (p.left === left && p.right === right) return { pair: p, file: p.delta_json, swapped: false };
    if (p.left === right && p.right === left) return { pair: p, file: p.delta_json, swapped: true };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Payload flipping (Left <-> Right)
// ---------------------------------------------------------------------------

function neg(v) {
  return v == null ? null : v === 0 ? 0 : -v;
}

function flipSignedText(str) {
  if (!str) return str;
  return str.replace(/([+-])([1-9]\d*f)/g, (_, sign, num) => `${sign === '+' ? '-' : '+'}${num}`);
}

function flipDivergence(div) {
  if (!div) return div;
  return {
    ...div,
    align_a: div.align_b,
    align_b: div.align_a,
    safe_land_a: div.safe_land_b,
    safe_land_b: div.safe_land_a,
    len_a: div.len_b,
    len_b: div.len_a,
    time_stop_a: div.time_stop_b,
    time_stop_b: div.time_stop_a,
    events: (div.events || []).map((ev) => ({
      ...ev,
      label: ['star_grab', 'castle_actionable', 'dialog_tax', 'selector_pad'].includes(ev.kind) ? flipSignedText(ev.label) : ev.label,
      a_frame: ev.b_frame,
      b_frame: ev.a_frame,
      a_action: ev.b_action,
      b_action: ev.a_action,
    })),
    curve: (div.curve || []).map(([rel, dist, tsA, tsB, inpDiff]) => [rel, dist, tsB, tsA, inpDiff]),
  };
}

function flipVisitVi(v) {
  return {
    ...v,
    course: v.course_right ?? v.course,
    course_right: v.course,
    left: v.right,
    right: v.left,
    d_vis: neg(v.d_vis),
    d_lag_vis: neg(v.d_lag_vis),
    d_frames: neg(v.d_frames),
    d_sec: neg(v.d_sec),
    // star keys are taken from the (original) left run; same-visit stars are identical across runs.
  };
}

function flipViSummary(s) {
  if (!s) return s;
  return {
    ...s,
    left_vis: s.right_vis,
    right_vis: s.left_vis,
    delta_vis: neg(s.delta_vis),
    left_lag_vis: s.right_lag_vis,
    right_lag_vis: s.left_lag_vis,
    delta_lag_vis: neg(s.delta_lag_vis),
    delta_sec: neg(s.delta_sec),
    visits_faster: s.visits_slower,
    visits_slower: s.visits_faster,
  };
}

/** Return a new delta payload with Left and Right swapped symmetrically. */
export function flipDeltaPayload(raw) {
  if (!raw) return raw;
  const origLeft = raw.left_run || raw.jp_master;
  const origRight = raw.right_run || raw.us_ref;
  const s = raw.summary || {};

  return {
    ...raw,
    pair_id: `${origRight.id || 'right'}-${origLeft.id || 'left'}`,
    left_run: origRight,
    right_run: origLeft,
    jp_master: origRight,
    us_ref: origLeft,
    summary: {
      ...s,
      total_delta: neg(s.total_delta),
      grand_star_delta: neg(s.grand_star_delta),
      star_120_delta: neg(s.star_120_delta),
      gp_delta: neg(s.gp_delta),
      gp_star_delta: neg(s.gp_star_delta),
      sel_delta: neg(s.sel_delta),
      sel_pad_total: (raw.stars || []).reduce((total, st) => total + (st.us.sel_pad ?? 0), 0),
      dialog_delta: neg(s.dialog_delta),
      no_dialog_delta: neg(s.no_dialog_delta),
      version_delta: neg(s.version_delta),
      optimised_delta: neg(s.optimised_delta),
      hub_delta: neg(s.hub_delta),
      exit_delta: neg(s.exit_delta),
      stars_faster: s.stars_slower,
      stars_slower: s.stars_faster,
      // Unmerged JP candidates are tied to the original (JP) left run.
      unmerged_count: 0,
      unmerged_raw_save: 0,
      unmerged_same_prefix_save: 0,
      projected_after_unmerged: origRight.frames,
    },
    stars: (raw.stars || []).map((st) => ({
      ...st,
      jp: st.us,
      us: st.jp,
      delta: {
        ...st.delta,
        cumulative: neg(st.delta?.cumulative),
        gp: neg(st.delta?.gp),
        gp_star: neg(st.delta?.gp_star),
        dialog: neg(st.delta?.dialog),
        no_dialog: neg(st.delta?.no_dialog),
        version: neg(st.delta?.version),
        optimised: neg(st.delta?.optimised),
        sel: neg(st.delta?.sel),
        hub: neg(st.delta?.hub),
        exit: neg(st.delta?.exit),
        visit_total: neg(st.delta?.visit_total),
      },
      divergence: flipDivergence(st.divergence),
      unmerged_ids: [],
    })),
    visits_vi: (raw.visits_vi || []).map(flipVisitVi),
    vi_summary: flipViSummary(raw.vi_summary),
    unmerged: [],
  };
}

/** Resolve a star param (a COURSE:0xMASK key, any case, or a 1-based star index) against loaded stars. */
export function resolveStarKeyParam(starParam, stars) {
  if (!starParam || !stars?.length) return '';
  const direct = stars.find((s) => s.key === starParam) || stars.find((s) => s.key.toLowerCase() === String(starParam).toLowerCase());
  if (direct) return direct.key;
  const idxNum = Number(starParam);
  if (Number.isInteger(idxNum) && idxNum >= 1) {
    const byIdx = stars.find((s) => s.index === idxNum);
    if (byIdx) return byIdx.key;
  }
  return '';
}

/** Resolve a visit param ('V029', 'v29' or '29') against loaded visits_vi. */
export function resolveVisitParam(visitParam, visits) {
  if (!visitParam || !visits?.length) return '';
  const m = /^v?0*(\d+)$/i.exec(String(visitParam).trim());
  if (!m) return '';
  const idx = Number(m[1]);
  return visits.find((v) => v.idx === idx)?.visit || '';
}

function clipRange(startA, endA, startB, endB, label) {
  return {
    startA, endA, startB, endB, label,
    safeLandA: Math.max(0, startA - 30),
    safeLandB: Math.max(0, startB - 30),
  };
}

function frameBreakdown(delta, total) {
  const parts = [];
  const signed = (n) => `${n > 0 ? '+' : ''}${n}f`;
  const add = (label, n) => {
    if (n) parts.push(`${label} ${signed(n)}`);
  };
  if (delta.exit && delta.gp_star) {
    add('grab', delta.gp_star);
    add('exit', delta.exit);
  } else {
    add('visit', delta.gp);
  }
  add('selector', delta.sel);
  add('hub', delta.hub);
  return parts.join(' · ') + (parts.length > 1 ? ` = ${signed(total)}` : '');
}

/** Published run order is independent of table sorting, filtering and the selected star. */
export function buildAutoplayQueue(data, metric) {
  const queue = [];
  let cumulative = 0;
  if (metric === 'vi') {
    for (const visit of data?.visits_vi || []) {
      const rowDeltaVis = visit.d_vis || 0;
      const rowDeltaFrames = visit.d_frames || 0;
      if (!rowDeltaVis && !rowDeltaFrames) continue;
      const { left, right } = visit;
      const cumVisBefore = cumulative;
      cumulative += rowDeltaVis;
      queue.push({
        visit, starKey: visit.primary_star_key, mode: 'vi',
        rowDeltaVis, rowDeltaFrames, cumVisBefore, cumVisAfter: cumulative,
        // VI visits can span multiple stars and include lag outside the star's gameplay.
        customRange: clipRange(left.start_frame, left.end_frame, right.start_frame, right.end_frame, visit.visit),
      });
    }
    return queue;
  }

  for (const star of data?.stars || []) {
    const { delta, jp, us } = star;
    const mode = delta.gp || delta.sel ? 'visit' : 'hub';
    if (mode === 'hub' && !delta.hub) continue;
    const rowDelta = (delta.gp || 0) + (delta.sel || 0) + (delta.hub || 0);
    const cumBefore = cumulative;
    cumulative += rowDelta;
    queue.push({
      star, starKey: star.key, mode, rowDelta, cumBefore, cumAfter: cumulative,
      breakdown: frameBreakdown(delta, rowDelta),
      // Derive each previous endpoint independently. Cross-ROM star orders can differ.
      customRange: mode === 'hub'
        ? clipRange(jp.load_frame - jp.hub, jp.load_frame, us.load_frame - us.hub, us.load_frame, 'Castle hub')
        : null,
    });
  }
  return queue;
}

/** Sort + filter per-visit VI rows. */
export function sortVisits(visits, { sortBy = 'abs', sortDir, query = '', changedOnly = false } = {}) {
  const dir = (sortDir || DEFAULT_VI_SORT_DIR[sortBy] || 'asc') === 'asc' ? 1 : -1;
  const q = query.trim().toLowerCase();
  let list = visits || [];
  if (changedOnly) list = list.filter((v) => v.d_vis !== 0);
  if (q) list = list.filter((v) => `${v.visit} ${v.course} ${(v.star_keys || []).join(' ')}`.toLowerCase().includes(q));
  const key = {
    idx: (v) => v.idx,
    abs: (v) => Math.abs(v.d_vis),
    dvis: (v) => v.d_vis,
    dlag: (v) => v.d_lag_vis,
    course: (v) => v.course,
  }[VALID_VI_SORTS.has(sortBy) ? sortBy : 'abs'];
  return [...list].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    const cmp = typeof ka === 'string' ? ka.localeCompare(kb) : ka - kb;
    return cmp !== 0 ? cmp * dir : a.idx - b.idx;
  });
}

// ---------------------------------------------------------------------------
// URL state
// ---------------------------------------------------------------------------

/**
 * Parse Compare state from URLSearchParams. Run ids stay raw here (the manifest resolves them):
 *   ?compare=<left>,<right>&metric=frames|vi&star=<KEY>&visit=<VNNN>&sync=vi|frames
 * Legacy: ?delta=1[&left=us_wr&right=us_7310m | &pair=us_wr-us_7310m]&star=…
 */
export function readDeltaState(q) {
  const sortRaw = q.get('sort');
  const dirRaw = q.get('dir');
  const pairRaw = q.get('pair');
  const spdNum = Number(q.get('spd'));
  const metricRaw = q.get('metric');
  const syncRaw = q.get('sync');
  const vsortRaw = q.get('vsort');
  const vdirRaw = q.get('vdir');

  let left = '';
  let right = '';
  const cmp = q.get('compare');
  if (cmp) {
    const [a, b] = cmp.split(',').map((s) => s.trim());
    left = a || '';
    right = b || '';
  }
  if (!left) left = q.get('left') || '';
  if (!right) right = q.get('right') || '';
  // A bare legacy `?delta=1` always meant "JP master vs the US reference".
  if (!cmp && q.has('delta') && !left && !right && !(pairRaw && pairRaw.includes('-'))) {
    left = 'jp_vi';
    right = 'ref';
  }
  let dualPair = 'jp-us';
  if (pairRaw && VALID_PAIRS.has(pairRaw)) {
    dualPair = pairRaw;
  } else if (pairRaw && pairRaw.includes('-')) {
    const [pLeft, pRight] = pairRaw.split('-');
    if (!left) left = pLeft;
    if (!right) right = pRight;
  }

  const sortBy = VALID_SORTS.has(sortRaw) ? sortRaw : 'index';
  const sortDir = VALID_DIRS.has(dirRaw) ? dirRaw : DEFAULT_SORT_DIR[sortBy] || 'asc';
  const viSortBy = VALID_VI_SORTS.has(vsortRaw) ? vsortRaw : 'abs';
  const viSortDir = VALID_DIRS.has(vdirRaw) ? vdirRaw : DEFAULT_VI_SORT_DIR[viSortBy];

  return {
    left,
    right,
    metric: VALID_METRICS.has(metricRaw) ? metricRaw : '',
    autoplay: q.get('autoplay') === '1',
    query: q.get('q') || '',
    sortBy,
    sortDir,
    viSortBy,
    viSortDir,
    changedOnly: q.get('vch') === '1',
    poolOpen: q.get('pool') !== '0',
    starKey: q.get('star') || '',
    visitKey: q.get('visit') || '',
    pair: dualPair,
    unmergedId: q.get('unm') || '',
    speed: VALID_SPEEDS.has(spdNum) ? spdNum : 1,
    sync: syncRaw === 'vi' || syncRaw === 'frames' ? syncRaw : '',
  };
}

/** Effective metric / sync mode (blank = defaults: metric frames, sync follows the metric). */
export const effectiveMetric = (s) => (VALID_METRICS.has(s?.metric) ? s.metric : 'frames');
export const effectiveSync = (s) => (s?.sync === 'vi' || s?.sync === 'frames' ? s.sync : effectiveMetric(s));

/** Serialize Compare state to clean URL query params (omitting defaults). */
export function writeDeltaState(s = {}) {
  const out = { compare: s.left && s.right ? `${s.left},${s.right}` : '' };
  const metric = effectiveMetric(s);
  if (metric !== 'frames') out.metric = metric;
  if (s.autoplay) out.autoplay = '1';
  if (s.sync && s.sync !== metric) out.sync = s.sync;
  if (s.query) out.q = s.query;
  const sortBy = s.sortBy && VALID_SORTS.has(s.sortBy) ? s.sortBy : 'index';
  const sortDir = s.sortDir && VALID_DIRS.has(s.sortDir) ? s.sortDir : DEFAULT_SORT_DIR[sortBy] || 'asc';
  if (sortBy !== 'index' || sortDir !== 'asc') {
    out.sort = sortBy;
    out.dir = sortDir;
  }
  const vsort = VALID_VI_SORTS.has(s.viSortBy) ? s.viSortBy : 'abs';
  const vdir = VALID_DIRS.has(s.viSortDir) ? s.viSortDir : DEFAULT_VI_SORT_DIR[vsort];
  if (vsort !== 'abs' || vdir !== DEFAULT_VI_SORT_DIR.abs) {
    out.vsort = vsort;
    out.vdir = vdir;
  }
  if (s.changedOnly) out.vch = '1';
  if (s.poolOpen === false) out.pool = '0';
  if (s.visitKey) out.visit = s.visitKey;
  if (s.starKey) {
    out.star = s.starKey;
    if (s.pair && s.pair !== 'jp-us' && VALID_PAIRS.has(s.pair)) out.pair = s.pair;
    if (s.unmergedId) out.unm = s.unmergedId;
    if (s.speed && s.speed !== 1 && VALID_SPEEDS.has(Number(s.speed))) out.spd = String(s.speed);
  }
  return out;
}

export { writeDeltaState as deltaStateToQuery };

/** `?run=<id>&start=<F>` deep link -> { runId, start }. */
export function readRunLink(q) {
  const runId = q.get('run') || '';
  const start = Number(q.get('start')); // Validated with other replay links in loadUrl.
  return runId ? { runId, start } : null;
}

// ---------------------------------------------------------------------------
// Real-N64 VI clock (VI-paced real-time sync)
// ---------------------------------------------------------------------------

/** Decode a compact vi_<id>.json sparse lag map into Map(frame -> vi_delta) (absent = `default`, 2). */
export function decodeLagMap(viDoc) {
  const lag = viDoc?.lag;
  const map = new Map();
  if (!lag) return { map, fallback: 2 };
  let f = 0;
  const gaps = lag.f || [];
  const ds = lag.d || [];
  for (let i = 0; i < gaps.length && i < ds.length; i++) {
    f += gaps[i];
    map.set(f, ds[i]);
  }
  return { map, fallback: lag.default ?? 2 };
}

/** VIs spent consuming input frame `f` (state f -> f+1). */
export function viDelta(lag, f) {
  if (!lag) return 2;
  const d = lag.map.get(f);
  return d == null ? lag.fallback : d;
}

/** cum[r] = VIs elapsed from `start` to `start + r` (r = 0..len). */
export function buildViClock(lag, start, len) {
  const cum = new Float64Array(len + 1);
  for (let r = 0; r < len; r++) cum[r + 1] = cum[r] + viDelta(lag, start + r);
  return cum;
}

/** Largest r with cum[r] <= vi (the frame a run has reached after `vi` real VIs). */
export function frameAtVi(cum, vi) {
  let lo = 0;
  let hi = cum.length - 1;
  if (vi >= cum[hi]) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= vi) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Signed integer with thousands separators (VIs). */
export function fmtVis(n) {
  if (n == null) return '—';
  return n > 0 ? `+${n.toLocaleString('en-US')}` : n.toLocaleString('en-US');
}

/** Signed seconds for a VI count (60 VIs = 1 s). */
export function fmtSec(vis) {
  if (vis == null) return '—';
  const s = vis / 60;
  return `${s > 0 ? '+' : ''}${s.toFixed(2)}s`;
}

// ---------------------------------------------------------------------------
// Scroll restore
// ---------------------------------------------------------------------------

export function saveDeltaScroll(y) {
  try {
    sessionStorage.setItem(SCROLL_STORAGE_KEY, String(Math.max(0, Math.round(y || 0))));
  } catch {
    // Ignore storage errors in private mode.
  }
}

export function takeDeltaScroll() {
  try {
    const raw = sessionStorage.getItem(SCROLL_STORAGE_KEY);
    sessionStorage.removeItem(SCROLL_STORAGE_KEY);
    if (raw == null) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}
