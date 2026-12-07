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

/**
 * Parse Delta Viewer search, column-sort, pool, and DualPlayer options from URLSearchParams.
 */
export function readDeltaState(q) {
  const sortRaw = q.get('sort');
  const dirRaw = q.get('dir');
  const pairRaw = q.get('pair');
  const spdNum = Number(q.get('spd'));

  const sortBy = VALID_SORTS.has(sortRaw) ? sortRaw : 'index';
  const sortDir = VALID_DIRS.has(dirRaw) ? dirRaw : DEFAULT_SORT_DIR[sortBy] || 'asc';

  return {
    query: q.get('q') || '',
    sortBy,
    sortDir,
    poolOpen: q.get('pool') !== '0',
    starKey: q.get('star') || '',
    pair: VALID_PAIRS.has(pairRaw) ? pairRaw : 'jp-us',
    unmergedId: q.get('unm') || '',
    speed: VALID_SPEEDS.has(spdNum) ? spdNum : 1,
  };
}

/**
 * Serialize Delta Viewer state to clean URL query params (omitting defaults).
 */
export function deltaStateToQuery(s = {}) {
  const out = { delta: '1' };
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
