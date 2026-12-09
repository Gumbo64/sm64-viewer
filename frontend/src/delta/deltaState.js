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

export const DELTA_RUNS = [
  {
    id: 'us_wr',
    label: 'New US WR (128,804f)',
    short: 'New US WR',
    version: 'us',
    frames: 128804,
  },
  {
    id: 'us_7310m',
    label: 'Old US 7310M (128,808f)',
    short: 'Old US 7310M',
    version: 'us',
    frames: 128808,
  },
  {
    id: 'jp_master',
    label: 'JP Master (129,266f)',
    short: 'JP Master',
    version: 'jp',
    frames: 129266,
  },
];

export const VALID_RUN_IDS = new Set(DELTA_RUNS.map((r) => r.id));

export const DELTA_PRESETS = [
  { id: 'us_wr-us_7310m', label: 'US New vs Old (-4f)', left: 'us_wr', right: 'us_7310m', highlight: true },
  { id: 'jp_master-us_7310m', label: 'JP vs US 7310M', left: 'jp_master', right: 'us_7310m' },
  { id: 'jp_master-us_wr', label: 'JP vs US WR', left: 'jp_master', right: 'us_wr' },
];

export const DEFAULT_LEFT_RUN = 'jp_master';
export const DEFAULT_RIGHT_RUN = 'us_7310m';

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

/** Ensure (left, right) are valid and distinct run IDs. */
export function normalizeRunPair(leftRaw, rightRaw) {
  let left = VALID_RUN_IDS.has(leftRaw) ? leftRaw : DEFAULT_LEFT_RUN;
  let right = VALID_RUN_IDS.has(rightRaw) ? rightRaw : DEFAULT_RIGHT_RUN;
  if (left === right) {
    if (left === 'us_wr') right = 'us_7310m';
    else if (left === 'us_7310m') right = 'us_wr';
    else right = 'us_7310m';
  }
  return { left, right };
}

/** Map any ordered (left, right) run pair to its static JSON file and whether to flip Left <-> Right. */
export function resolveDeltaDataset(left, right) {
  const pair = normalizeRunPair(left, right);
  const key = `${pair.left}-${pair.right}`;
  if (key === 'jp_master-us_7310m') return { file: 'delta/star_delta.json', swapped: false };
  if (key === 'us_7310m-jp_master') return { file: 'delta/star_delta.json', swapped: true };
  if (key === 'us_wr-us_7310m') return { file: 'delta/star_delta_us_wr_vs_7310m.json', swapped: false };
  if (key === 'us_7310m-us_wr') return { file: 'delta/star_delta_us_wr_vs_7310m.json', swapped: true };
  if (key === 'jp_master-us_wr') return { file: 'delta/star_delta_jp_vs_us_wr.json', swapped: false };
  if (key === 'us_wr-jp_master') return { file: 'delta/star_delta_jp_vs_us_wr.json', swapped: true };
  return { file: 'delta/star_delta.json', swapped: false };
}

function neg(v) {
  return v == null ? null : -v;
}

function flipSignedText(str) {
  if (!str) return str;
  return str.replace(/([+-])(\d+f)/g, (_, sign, num) => `${sign === '+' ? '-' : '+'}${num}`);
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
      label: ev.kind === 'star_grab' || ev.kind === 'dialog_tax' || ev.kind === 'selector_pad' ? flipSignedText(ev.label) : ev.label,
      a_frame: ev.b_frame,
      b_frame: ev.a_frame,
      a_action: ev.b_action,
      b_action: ev.a_action,
    })),
    curve: (div.curve || []).map(([rel, dist, tsA, tsB, inpDiff]) => [rel, dist, tsB, tsA, inpDiff]),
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
      dialog_delta: neg(s.dialog_delta),
      no_dialog_delta: neg(s.no_dialog_delta),
      version_delta: neg(s.version_delta),
      optimised_delta: neg(s.optimised_delta),
      hub_delta: neg(s.hub_delta),
      exit_delta: neg(s.exit_delta),
      stars_faster: s.stars_slower,
      stars_slower: s.stars_faster,
      // When flipped so JP is on the right, keep unmerged pool metrics tied to JP if present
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
    unmerged: [],
  };
}

/** Resolve a star param (either 'RR:0x01' key or numeric '109' 1-based index) against loaded stars. */
export function resolveStarKeyParam(starParam, stars) {
  if (!starParam || !stars?.length) return '';
  const direct = stars.find((s) => s.key === starParam);
  if (direct) return direct.key;
  const idxNum = Number(starParam);
  if (Number.isInteger(idxNum) && idxNum >= 1) {
    const byIdx = stars.find((s) => s.index === idxNum);
    if (byIdx) return byIdx.key;
  }
  return '';
}

/**
 * Parse Delta Viewer run pair, search, column-sort, pool, and DualPlayer options from URLSearchParams.
 */
export function readDeltaState(q) {
  const sortRaw = q.get('sort');
  const dirRaw = q.get('dir');
  const pairRaw = q.get('pair');
  const spdNum = Number(q.get('spd'));

  let leftRaw = q.get('left');
  let rightRaw = q.get('right');
  // Support shorthand ?delta=1&pair=us_wr-us_7310m as well as explicit left/right params
  let dualPair = 'jp-us';
  if (pairRaw && VALID_PAIRS.has(pairRaw)) {
    dualPair = pairRaw;
  } else if (pairRaw && pairRaw.includes('-')) {
    const [pLeft, pRight] = pairRaw.split('-');
    if (VALID_RUN_IDS.has(pLeft) && VALID_RUN_IDS.has(pRight)) {
      if (!leftRaw) leftRaw = pLeft;
      if (!rightRaw) rightRaw = pRight;
    }
  }

  const { left, right } = normalizeRunPair(leftRaw, rightRaw);
  const sortBy = VALID_SORTS.has(sortRaw) ? sortRaw : 'index';
  const sortDir = VALID_DIRS.has(dirRaw) ? dirRaw : DEFAULT_SORT_DIR[sortBy] || 'asc';

  return {
    left,
    right,
    query: q.get('q') || '',
    sortBy,
    sortDir,
    poolOpen: q.get('pool') !== '0',
    starKey: q.get('star') || '',
    pair: dualPair,
    unmergedId: q.get('unm') || '',
    speed: VALID_SPEEDS.has(spdNum) ? spdNum : 1,
  };
}

/**
 * Serialize Delta Viewer state to clean URL query params (omitting defaults).
 */
export function deltaStateToQuery(s = {}) {
  const out = { delta: '1' };
  const { left, right } = normalizeRunPair(s.left, s.right);
  if (left !== DEFAULT_LEFT_RUN || right !== DEFAULT_RIGHT_RUN) {
    out.left = left;
    out.right = right;
  }
  if (s.query) out.q = s.query;
  const sortBy = s.sortBy && VALID_SORTS.has(s.sortBy) ? s.sortBy : 'index';
  const sortDir = s.sortDir && VALID_DIRS.has(s.sortDir) ? s.sortDir : DEFAULT_SORT_DIR[sortBy] || 'asc';
  if (sortBy !== 'index' || sortDir !== 'asc') {
    out.sort = sortBy;
    out.dir = sortDir;
  }
  if (s.poolOpen === false) out.pool = '0';
  if (s.starKey) {
    out.star = s.starKey;
    if (s.pair && s.pair !== 'jp-us' && VALID_PAIRS.has(s.pair)) out.pair = s.pair;
    if (s.unmergedId) out.unm = s.unmergedId;
    if (s.speed && s.speed !== 1 && VALID_SPEEDS.has(Number(s.speed))) out.spd = String(s.speed);
  }
  return out;
}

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
