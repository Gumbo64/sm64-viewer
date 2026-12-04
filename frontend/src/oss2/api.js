// API client & shared metadata/helpers for OSS2 Atlas-Directive Live Visualizer.
import { LEVELS, levelName, shortName } from '../oss/zones';

let resolvedBase = null;

async function fetchJsonWithFallback(path, { signal, etag } = {}) {
  const candidates = resolvedBase
    ? [resolvedBase]
    : ['/oss2-api', `http://${window.location.hostname}:8095`];

  let lastErr = null;
  for (const base of candidates) {
    try {
      const headers = {};
      if (etag) headers['If-None-Match'] = etag;
      const res = await fetch(`${base}${path}`, {
        cache: 'no-store',
        signal,
        headers,
      });
      if (res.status === 304) {
        resolvedBase = base;
        return { notModified: true, etag: res.headers.get('etag') || etag, data: null };
      }
      const ct = res.headers.get('content-type') || '';
      if (!res.ok) {
        if (ct.includes('application/json')) {
          const body = await res.json();
          throw new Error(body.error || `HTTP ${res.status}`);
        }
        throw new Error(`HTTP ${res.status}`);
      }
      if (!ct.includes('application/json')) {
        // Vite SPA fallback returned HTML when proxy isn't active yet -> try direct port
        throw new Error('Non-JSON response');
      }
      const data = await res.json();
      resolvedBase = base;
      return { notModified: false, etag: res.headers.get('etag'), data };
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error('Failed to reach oss2_viz_server (port 8095)');
}

export const fetchRuns = async (opts) => (await fetchJsonWithFallback('/api/oss2/runs', opts)).data;
export const fetchAtlases = async (opts) => (await fetchJsonWithFallback('/api/oss2/atlases', opts)).data;

export const fetchAtlas = ({ run, atlas } = {}, opts) => {
  const qs = new URLSearchParams();
  if (run) qs.set('run', run);
  if (atlas) qs.set('atlas', atlas);
  return fetchJsonWithFallback(`/api/oss2/atlas?${qs.toString()}`, opts);
};

export const fetchRunData = ({ run, level, area, maxCells = 6000 }, opts) => {
  const qs = new URLSearchParams();
  qs.set('run', run);
  if (level != null) qs.set('level', String(level));
  if (area != null) qs.set('area', String(area));
  qs.set('max_cells', String(maxCells));
  return fetchJsonWithFallback(`/api/oss2/run_data?${qs.toString()}`, opts);
};

export const fetchCellKey = async ({ run, id }, opts) => {
  const qs = new URLSearchParams();
  qs.set('run', run);
  qs.set('id', String(id));
  return (await fetchJsonWithFallback(`/api/oss2/cell?${qs.toString()}`, opts)).data;
};

export const fetchFacetReplays = async ({ run, facet }, opts) => {
  const qs = new URLSearchParams();
  qs.set('run', run);
  qs.set('facet', String(facet));
  return (await fetchJsonWithFallback(`/api/oss2/facet_replays?${qs.toString()}`, opts)).data;
};

export function replayM64Url(run, cellId, { download = false } = {}) {
  const base = resolvedBase || '/oss2-api';
  const qs = new URLSearchParams();
  qs.set('run', run);
  qs.set('cell', String(cellId));
  if (download) qs.set('download', '1');
  return `${base}/api/oss2/replay.m64?${qs.toString()}`;
}

export const MODAL_KINDS = new Set(['Busy', 'DialogOption', 'SaveMenuOption', 'ActSelectOption']);

export const QUEST_KINDS = new Set([
  'StarCollect',
  'Boss',
  'BossHit',
  'WhompKingPound',
  'PostPound',
  'TuxieReturnBaby',
  'PenguinRaceTalk',
  'PenguinRaceWin',
  'KleptoHit',
  'PyramidPillarTouch',
  'BigBullyPushOff',
  'BullyPushOff',
  'MipsCatch',
  'NpcTalk',
  'PurpleSwitchPress',
]);

export function kindCategory(kind) {
  if (kind === 'Root') return 'Root';
  if (kind === 'Stage') return 'Stage';
  if (kind === 'Lens') return 'Lens';
  if (kind === 'Side') return 'Side';
  if (MODAL_KINDS.has(kind)) return 'Modal';
  return 'Quest';
}

export const CATEGORY_STYLE = {
  Root: { color: '#818cf8', bg: 'rgba(129, 140, 248, 0.16)', border: '#6366f1', label: 'Root' },
  Stage: { color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.14)', border: '#0284c7', label: 'Stage' },
  Lens: { color: '#34d399', bg: 'rgba(52, 211, 153, 0.16)', border: '#10b981', label: 'Lens' },
  Side: { color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.16)', border: '#d97706', label: 'Side' },
  Quest: { color: '#fb7185', bg: 'rgba(251, 113, 133, 0.16)', border: '#e11d48', label: 'Quest/Boss' },
  Modal: { color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.14)', border: '#64748b', label: 'Modal' },
};

export function kindColor(kind) {
  if (kind === 'StarCollect') return '#facc15';
  if (kind === 'Boss' || kind === 'BossHit' || kind === 'WhompKingPound') return '#f43f5e';
  if (kind === 'PurpleSwitchPress') return '#c084fc';
  if (kind === 'MipsCatch' || kind === 'NpcTalk') return '#f472b6';
  if (kind === 'TuxieReturnBaby' || kind === 'PenguinRaceTalk' || kind === 'PenguinRaceWin') return '#67e8f9';
  if (kind === 'BigBullyPushOff' || kind === 'BullyPushOff') return '#fb923c';
  if (kind === 'KleptoHit' || kind === 'PyramidPillarTouch') return '#fcd34d';
  if (kind === 'PostPound') return '#a78bfa';
  return CATEGORY_STYLE[kindCategory(kind)]?.color || '#cbd5e1';
}

export function formatClock(frames) {
  if (frames == null || !Number.isFinite(frames)) return '—';
  const s = frames / 30;
  const m = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1).padStart(4, '0');
  return `${m}:${rem}`;
}

export function formatNum(n) {
  if (n == null) return '—';
  return Number(n).toLocaleString('en-US');
}

export function formatLevelArea(level, area) {
  if (level == null) return 'Global';
  const name = levelName(level);
  if (area != null) return `${name} (L${level} A${area})`;
  return `${name} (L${level})`;
}

export function shortLevelArea(level, area) {
  if (level == null) return 'Global';
  if (area != null) return shortName((level << 8) | area);
  const n = LEVELS[level] ?? `L${level}`;
  return n.length <= 4 ? n.toUpperCase() : n.split(' ').map((w) => w[0]).join('');
}

export function flattenAtlas(root) {
  const nodes = [];
  const byId = new Map();
  const parentOf = new Map();
  const stages = [];

  if (!root) return { nodes, byId, parentOf, stages };

  function walk(node, parentId, depth) {
    const wrapped = { ...node, parentId, depth };
    nodes.push(wrapped);
    byId.set(node.id, wrapped);
    if (parentId != null) parentOf.set(node.id, parentId);
    if (node.kind === 'Stage') stages.push(wrapped);
    for (const ch of node.children || []) {
      walk(ch, node.id, depth + 1);
    }
  }
  walk(root, null, 0);
  return { nodes, byId, parentOf, stages };
}

/**
 * Resolve the 3D position & geometry descriptor for any Atlas Facet node
 * within a given (level, area).
 */
export function getFacetVolumeInfo(node) {
  const kind = node.kind;
  const p = node.params || {};
  const st = node.stats || {};

  if (kind === 'Lens') {
    if (Array.isArray(p.center) && p.center.length === 3) {
      return {
        type: 'lens_sphere',
        center: p.center,
        radius: Number(p.radius) || 400,
        liveAnchored: false,
      };
    }
    if (Array.isArray(p.min) && Array.isArray(p.max)) {
      const center = [
        (p.min[0] + p.max[0]) * 0.5,
        (p.min[1] + p.max[1]) * 0.5,
        (p.min[2] + p.max[2]) * 0.5,
      ];
      return {
        type: 'lens_box',
        min: p.min,
        max: p.max,
        center,
        radius: Math.max(
          Math.abs(p.max[0] - p.min[0]),
          Math.abs(p.max[1] - p.min[1]),
          Math.abs(p.max[2] - p.min[2]),
        ) * 0.5,
        liveAnchored: false,
      };
    }
  }

  if (kind === 'Side' && Array.isArray(p.point) && Array.isArray(p.normal)) {
    return {
      type: 'side_plane',
      center: p.point,
      normal: p.normal,
      radius: Number(p.radius) || 1200,
      liveAnchored: false,
    };
  }

  if (kind === 'Stage') {
    if (Array.isArray(st.bounds) && st.bounds.length === 6) {
      const b = st.bounds;
      return {
        type: 'stage_bounds',
        bounds: b,
        center: [(b[0] + b[3]) * 0.5, (b[1] + b[4]) * 0.5, (b[2] + b[5]) * 0.5],
        gridLog2: p.grid_log2 ?? 8,
        yGridLog2: p.y_grid_log2 ?? p.grid_log2 ?? 8,
        liveAnchored: true,
      };
    }
    return null;
  }

  if (QUEST_KINDS.has(kind)) {
    if (Array.isArray(st.centroid) && st.centroid.length === 3 && (st.cells || 0) > 0) {
      return {
        type: 'quest_marker',
        center: st.centroid,
        radius: Number(p.step) ? Math.min(520, Math.max(220, Number(p.step) * 0.55)) : 320,
        liveAnchored: true,
      };
    }
    if (node.landmark?.pos) {
      return {
        type: 'quest_marker',
        center: node.landmark.pos,
        radius: node.landmark.radius || 420,
        liveAnchored: false,
        landmarkNote: node.landmark.note,
      };
    }
  }

  return null;
}

/** Check whether a Stage (or facet belonging to a stage) applies to (level, area). */
export function matchesLevelArea(node, level, area) {
  const stage = node.kind === 'Stage' ? node.params : node.stage;
  if (!stage || stage.level == null) return false;
  if (Number(stage.level) !== Number(level)) return false;
  if (stage.area != null && area != null && Number(stage.area) !== Number(area)) return false;
  return true;
}

export function gatePillsForNode(node) {
  const p = node.params || {};
  const pills = [];
  if (p.level != null) {
    pills.push({ text: p.area != null ? `L${p.level} A${p.area}` : `L${p.level}`, tone: 'level' });
  }
  if (p.min_stars != null || p.max_stars != null) {
    const lo = p.min_stars ?? 0;
    const hi = p.max_stars != null ? p.max_stars : '∞';
    pills.push({ text: lo === hi ? `★${lo}` : `★${lo}–${hi}`, tone: 'star' });
  }
  if (p.min_keys != null || p.max_keys != null) {
    const lo = p.min_keys ?? 0;
    const hi = p.max_keys != null ? p.max_keys : '∞';
    pills.push({ text: lo === hi ? `🔑${lo}` : `🔑${lo}–${hi}`, tone: 'key' });
  }
  if (p.key_red_coins) {
    const s = p.red_coin_star != null ? ` ★${p.red_coin_star + 1}` : '';
    pills.push({ text: `Red Coins${s}`, tone: 'redcoin' });
  }
  if (p.key_health) pills.push({ text: 'Health', tone: 'health' });
  if (p.key_coins) pills.push({ text: `Coins${p.coin_step ? `/${p.coin_step}` : ''}`, tone: 'coin' });
  if (p.require_ddd_sub === true) pills.push({ text: 'DDD Sub ✓', tone: 'ddd' });
  if (p.require_ddd_sub === false) pills.push({ text: 'Pre-DDD Sub', tone: 'ddd' });
  if (p.grid_log2 != null) {
    const xz = 1 << p.grid_log2;
    const y = p.y_grid_log2 != null && p.y_grid_log2 !== p.grid_log2 ? `/${1 << p.y_grid_log2}y` : '';
    pills.push({ text: `Grid ${xz}u${y}`, tone: 'grid' });
  }
  if (p.payoff_speed != null) pills.push({ text: `Payoff >${p.payoff_speed}`, tone: 'lens' });
  if (p.radius != null) pills.push({ text: `r=${p.radius}u`, tone: 'dim' });
  return pills;
}
