// Venturi 120-star Best Run Trajectory & Lens First-Entry helpers.

const BASE = typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
  ? import.meta.env.BASE_URL.replace(/\/?$/, '/')
  : '/';

export const VENTURI_DEFAULT_ATLAS = 'star120_jp.json';
export const VENTURI_DEFAULT_STAGE = 'Course_THI_Huge';
export const VENTURI_DEFAULT_STAR = 'THI:100c';
export const VENTURI_SETTINGS_KEY = 'sm64-viewer:venturi-settings-v3';

let venturiDataPromise = null;
let routeGatesPromise = null;

/** Fetch and cache the Frame-0 verified 120-star trajectory + Lens first-entry dataset. */
export function fetchVenturiData({ signal } = {}) {
  if (!venturiDataPromise) {
    venturiDataPromise = fetch(`${BASE}venturi/best120_trajectory.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`Venturi dataset HTTP ${r.status}`);
        return r.json();
      })
      .catch((e) => {
        venturiDataPromise = null;
        throw e;
      });
  }
  return venturiDataPromise.then((d) => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return d;
  });
}

/** Fetch and cache the Frame-0 empirical US & JP Routes & Gates dataset (RNG/GT crits, 0f manip spots, RngLens). */
export function fetchRouteGates({ signal } = {}) {
  if (!routeGatesPromise) {
    routeGatesPromise = fetch(`${BASE}venturi/route_gates.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`Route gates dataset HTTP ${r.status}`);
        return r.json();
      })
      .catch((e) => {
        routeGatesPromise = null;
        throw e;
      });
  }
  return routeGatesPromise.then((d) => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return d;
  });
}

/** Smooth 5-stop perceptual gradient for normalized star time t in [0, 1].
 *  Cyan (#06b6d4) -> Emerald (#10b981) -> Gold (#facc15) -> Orange (#f97316) -> Magenta (#ec4899)
 */
const TIME_STOPS = [
  [0.0, 6, 182, 212],
  [0.25, 16, 185, 129],
  [0.5, 250, 204, 21],
  [0.75, 249, 115, 22],
  [1.0, 236, 72, 153],
];

export const TIME_GRADIENT_CSS =
  'linear-gradient(90deg, #06b6d4 0%, #10b981 25%, #facc15 50%, #f97316 75%, #ec4899 100%)';

/** High-contrast distinct route colors for "Union all routes & lenses" mode. */
export const ROUTE_PALETTE = [
  '#22d3ee', // cyan
  '#fb7185', // coral / rose
  '#4ade80', // emerald
  '#facc15', // gold
  '#c084fc', // violet
  '#f97316', // orange
  '#38bdf8', // sky
  '#a3e635', // lime
  '#f472b6', // pink
  '#fbbf24', // amber
];

export function hexToRgb01(hex) {
  const h = String(hex || '#22d3ee').replace('#', '');
  const n = parseInt(h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function colorForTime(t) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  for (let i = 0; i < TIME_STOPS.length - 1; i++) {
    const a = TIME_STOPS[i];
    const b = TIME_STOPS[i + 1];
    if (clamped >= a[0] && clamped <= b[0]) {
      const u = (clamped - a[0]) / Math.max(1e-6, b[0] - a[0]);
      const r = (a[1] + (b[1] - a[1]) * u) / 255;
      const g = (a[2] + (b[2] - a[2]) * u) / 255;
      const bl = (a[3] + (b[3] - a[3]) * u) / 255;
      return [r, g, bl];
    }
  }
  const last = TIME_STOPS[TIME_STOPS.length - 1];
  return [last[1] / 255, last[2] / 255, last[3] / 255];
}

export function hexForTime(t) {
  const [r, g, b] = colorForTime(t);
  const h = (v) => Math.round(v * 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** Return all trajectory entries (star visits + hub/castle/Bowser transit passes). */
export function getAllEntries(data) {
  if (!data) return [];
  const stars = Array.isArray(data.stars) ? data.stars : [];
  const hubs = Array.isArray(data.hub_passes) ? data.hub_passes : [];
  return hubs.length ? [...stars, ...hubs] : stars;
}

/** Check whether an entry's star-count span [min_stars, max_stars] overlaps a Stage's [minStars, maxStars] window. */
export function matchesStageStarWindow(entry, minStars, maxStars) {
  if (minStars == null && maxStars == null) return true;
  const eMin = entry?.min_stars != null ? Number(entry.min_stars) : null;
  const eMax = entry?.max_stars != null ? Number(entry.max_stars) : eMin;
  if (eMin == null || eMax == null) return true;
  if (minStars != null && eMax < minStars) return false;
  if (maxStars != null && eMin > maxStars) return false;
  return true;
}

/**
 * Find a star/visit or hub pass by id.
 * When `starId === ''` or `null` (explicitly no pass selected for a 0-pass stage), returns `null`.
 * When `fallback` is true (or `starId === undefined`), falls back to `data.default_star || THI:100c`.
 */
export function getStarById(data, starId, { fallback = false } = {}) {
  const list = getAllEntries(data);
  if (!list.length) return null;
  if (starId === '' || starId === null) {
    return fallback ? (list.find((s) => s.id === (data.default_star || VENTURI_DEFAULT_STAR)) || list[0]) : null;
  }
  if (starId) {
    const exact = list.find((s) => s.id === starId);
    if (exact) return exact;
    if (!fallback) return null;
  }
  return list.find((s) => s.id === (data.default_star || VENTURI_DEFAULT_STAR)) || list[0];
}

/** Unpack a compact segment's flat [f,x,y,z,coins,stars,...] array into point objects. */
export function unpackSegmentPoints(seg, starStart, starEnd) {
  const arr = seg?.pts || [];
  const span = Math.max(1, (starEnd ?? seg.ef) - (starStart ?? seg.sf));
  const pts = [];
  for (let i = 0; i + 5 < arr.length; i += 6) {
    const f = arr[i];
    pts.push({
      frame: f,
      x: arr[i + 1],
      y: arr[i + 2],
      z: arr[i + 3],
      coins: arr[i + 4],
      stars: arr[i + 5],
      level: seg.l,
      area: seg.a,
      t: Math.max(0, Math.min(1, (f - starStart) / span)),
    });
  }
  return pts;
}

/**
 * Filter a star/visit's disjoint trajectory segments strictly to `(level, area)`.
 * Never merges separate segments, preserving warp/subarea/teleport breaks cleanly.
 */
export function getSegmentsForArea(star, level, area) {
  if (!star || !Array.isArray(star.segments)) return [];
  const out = [];
  for (let idx = 0; idx < star.segments.length; idx++) {
    const seg = star.segments[idx];
    if (seg.l !== level || seg.a !== area) continue;
    const points = unpackSegmentPoints(seg, star.start_frame, star.end_frame);
    if (points.length >= 1) {
      out.push({
        segIndex: idx,
        level: seg.l,
        area: seg.a,
        startFrame: seg.sf,
        endFrame: seg.ef,
        points,
      });
    }
  }
  return out;
}

/**
 * Sample Mario's exact state & 3D position on `star` at `targetFrame`.
 * Interpolates smoothly within a continuous segment, never across segment breaks.
 */
export function sampleStarAtFrame(star, targetFrame) {
  if (!star || !Array.isArray(star.segments) || !star.segments.length) return null;
  const clamped = Math.max(star.start_frame, Math.min(star.end_frame, Math.round(Number(targetFrame) || star.start_frame)));
  const span = Math.max(1, star.end_frame - star.start_frame);

  // Find segment containing clamped, or nearest segment if clamped lands in a 1f gap
  let chosenSeg = null;
  let chosenIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < star.segments.length; i++) {
    const seg = star.segments[i];
    if (clamped >= seg.sf && clamped <= seg.ef) {
      chosenSeg = seg;
      chosenIdx = i;
      break;
    }
    const d = clamped < seg.sf ? seg.sf - clamped : clamped - seg.ef;
    if (d < bestDist) {
      bestDist = d;
      chosenSeg = seg;
      chosenIdx = i;
    }
  }
  if (!chosenSeg) return null;
  const arr = chosenSeg.pts;
  const n = Math.floor(arr.length / 6);
  if (n === 0) return null;

  // Binary search for largest point index with f <= clamped
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid * 6] <= clamped) lo = mid;
    else hi = mid - 1;
  }
  const i0 = lo * 6;
  const f0 = arr[i0];
  if (f0 === clamped || lo + 1 >= n) {
    return {
      frame: clamped,
      x: arr[i0 + 1],
      y: arr[i0 + 2],
      z: arr[i0 + 3],
      coins: arr[i0 + 4],
      stars: arr[i0 + 5],
      level: chosenSeg.l,
      area: chosenSeg.a,
      segIndex: chosenIdx,
      t: Math.max(0, Math.min(1, (clamped - star.start_frame) / span)),
    };
  }
  const i1 = (lo + 1) * 6;
  const f1 = arr[i1];
  const u = f1 > f0 ? Math.max(0, Math.min(1, (clamped - f0) / (f1 - f0))) : 0;
  return {
    frame: clamped,
    x: arr[i0 + 1] + (arr[i1 + 1] - arr[i0 + 1]) * u,
    y: arr[i0 + 2] + (arr[i1 + 2] - arr[i0 + 2]) * u,
    z: arr[i0 + 3] + (arr[i1 + 3] - arr[i0 + 3]) * u,
    coins: arr[i0 + 4],
    stars: arr[i0 + 5],
    level: chosenSeg.l,
    area: chosenSeg.a,
    segIndex: chosenIdx,
    t: Math.max(0, Math.min(1, (clamped - star.start_frame) / span)),
  };
}

/**
 * Look up the exact Frame-0 verified first-entry frame for a Lens node.
 * Prefers first entry inside `selectedStarId` when hit in that star; otherwise returns global first entry.
 */
export function getLensFirstEntry(data, nodeId, selectedStarId = null) {
  const hits = data?.lens_hits;
  if (!hits || nodeId == null) return null;
  const h = hits[String(nodeId)];
  if (!h) return null;
  if (selectedStarId && h.by_star && h.by_star[selectedStarId]) {
    const s = h.by_star[selectedStarId];
    return {
      id: Number(nodeId),
      name: h.name,
      kind: h.kind,
      frame: s.f,
      pos: s.p,
      level: s.l,
      area: s.a,
      starId: selectedStarId,
      framesActive: s.n,
      inSelectedStar: true,
      globalFrame: h.f,
    };
  }
  return {
    id: Number(nodeId),
    name: h.name,
    kind: h.kind,
    frame: h.f,
    pos: h.p,
    level: h.l,
    area: h.a,
    starId: h.star || null,
    framesActive: h.n,
    inSelectedStar: Boolean(selectedStarId && h.star === selectedStarId),
    globalFrame: h.f,
  };
}

/** Return all Lenses hit within `starId`, sorted by first-entry frame (excluding Root/Busy unless requested). */
export function getLensesForStar(data, starId, { includeGlobalModals = false } = {}) {
  const hits = data?.lens_hits;
  if (!hits || !starId) return [];
  const skip = new Set(['Root', 'Busy', 'DialogOption', 'SaveMenuOption', 'ActSelectOption']);
  const out = [];
  for (const [idStr, h] of Object.entries(hits)) {
    const s = h.by_star?.[starId];
    if (!s) continue;
    if (!includeGlobalModals && skip.has(h.kind)) continue;
    out.push({
      id: Number(idStr),
      name: h.name,
      kind: h.kind,
      frame: s.f,
      pos: s.p,
      level: s.l,
      area: s.a,
      starId,
      framesActive: s.n,
    });
  }
  out.sort((a, b) => a.frame - b.frame || a.id - b.id);
  return out;
}

/**
 * Union ALL star/visit & hub-pass routes that pass through `(level, area)` (scoped to
 * `stage`'s `[minStars, maxStars]` window when provided), assigning each distinct route
 * its own high-contrast color while preserving clean disjoint segments.
 */
export function getUnionRoutesForArea(data, level, area, stage = null) {
  const entries = getAllEntries(data);
  if (!entries.length || level == null) return [];
  const minStars = stage?.minStars ?? null;
  const maxStars = stage?.maxStars ?? null;
  const out = [];
  for (const entry of entries) {
    if (!matchesStageStarWindow(entry, minStars, maxStars)) continue;
    const segs = getSegmentsForArea(entry, level, area);
    if (!segs.length) continue;
    const color = ROUTE_PALETTE[out.length % ROUTE_PALETTE.length];
    out.push({
      starId: entry.id,
      title: entry.title,
      course: entry.course,
      isHub: Boolean(entry.is_hub),
      color,
      rgb: hexToRgb01(color),
      segments: segs,
    });
  }
  return out;
}

/**
 * Union ALL Lenses hit anywhere in `(level, area)` across stars/passes of the run
 * (scoped to `allowedEntryIds` when provided), sorted chronologically by earliest entry frame.
 */
export function getUnionLensesForArea(data, level, area, { includeGlobalModals = false, allowedEntryIds = null } = {}) {
  const hits = data?.lens_hits;
  if (!hits || level == null) return [];
  const skip = new Set(['Root', 'Busy', 'DialogOption', 'SaveMenuOption', 'ActSelectOption']);
  const filterSet = allowedEntryIds && allowedEntryIds.size > 0 ? allowedEntryIds : null;
  const out = [];
  for (const [idStr, h] of Object.entries(hits)) {
    if (!includeGlobalModals && skip.has(h.kind)) continue;
    let best = null;
    let bestStar = null;
    for (const [sid, s] of Object.entries(h.by_star || {})) {
      if (filterSet && !filterSet.has(sid)) continue;
      if (s.l === level && (area == null || s.a === area)) {
        if (!best || s.f < best.f) {
          best = s;
          bestStar = sid;
        }
      }
    }
    if (!best && !filterSet && h.l === level && (area == null || h.a === area)) {
      best = { f: h.f, p: h.p, l: h.l, a: h.a, n: h.n };
      bestStar = h.star || null;
    }
    if (best) {
      out.push({
        id: Number(idStr),
        name: h.name,
        kind: h.kind,
        frame: best.f,
        pos: best.p,
        level: best.l,
        area: best.a,
        starId: bestStar,
        framesActive: best.n,
      });
    }
  }
  out.sort((a, b) => a.frame - b.frame || a.id - b.id);
  return out;
}

/** Find the star/visit or hub pass covering a given frame. */
export function findStarForFrame(data, frame) {
  const list = getAllEntries(data);
  for (const s of list) {
    if (frame >= s.start_frame && frame <= s.end_frame) return s;
  }
  return null;
}

const HUB_LEVEL_SET = new Set([6, 16, 26]);

/**
 * Build an ordered catalog of Stages from an Atlas tree, each tightly coupled to
 * ONLY the stars/visits and hub transit passes from `venturiData` that actually
 * touch that Stage's `(level, area, min_stars..max_stars)` window!
 */
export function buildStageCatalog(atlasRoot, venturiData) {
  if (!atlasRoot) return [];
  const rawStages = [];
  function walk(n) {
    if (!n) return;
    if (n.kind === 'Stage' && n.params?.level != null) {
      rawStages.push(n);
    }
    for (const ch of n.children || []) walk(ch);
  }
  walk(atlasRoot);

  const allEntries = getAllEntries(venturiData);
  const hitsById = venturiData?.lens_hits || {};
  const isStar120 = venturiData?.atlas && atlasRoot?.name === 'Star120JPAtlas';

  return rawStages.map((stNode) => {
    const level = Number(stNode.params.level);
    const area = stNode.params.area != null ? Number(stNode.params.area) : null;
    const minStars = stNode.params.min_stars != null ? Number(stNode.params.min_stars) : null;
    const maxStars = stNode.params.max_stars != null ? Number(stNode.params.max_stars) : null;
    const nodeHit = isStar120 ? hitsById[String(stNode.id)] : null;

    const matchingEntries = [];
    const entryFrameByStar = {};

    for (const entry of allEntries) {
      if (!matchesStageStarWindow(entry, minStars, maxStars)) continue;

      // Exact Frame-0 Stage hit when viewing star120_jp
      const exactHit = nodeHit?.by_star?.[entry.id];
      if (exactHit) {
        matchingEntries.push(entry);
        entryFrameByStar[entry.id] = exactHit.f;
        continue;
      }
      // Geometry/segment match for any Atlas (works across star120_jp, star120_us & all 30+ Atlases!)
      const seg = (entry.segments || []).find(
        (sg) => sg.l === level && (area == null || sg.a === area),
      );
      if (seg) {
        matchingEntries.push(entry);
        entryFrameByStar[entry.id] = seg.sf;
      }
    }

    matchingEntries.sort((a, b) => a.start_frame - b.start_frame);

    // Pick a clean default star/pass for this Stage:
    // THI:100c for Course_THI_Huge, else 100c star, else first star visit, else longest hub transit pass!
    let defaultEntry = null;
    if (stNode.name === VENTURI_DEFAULT_STAGE) {
      defaultEntry = matchingEntries.find((s) => s.id === VENTURI_DEFAULT_STAR) || null;
    }
    if (!defaultEntry) {
      defaultEntry =
        matchingEntries.find((s) => s.is_100c) ||
        matchingEntries.find((s) => !s.is_hub) ||
        matchingEntries.reduce((best, s) => (!best || s.duration > best.duration ? s : best), null) ||
        null;
    }

    const starCount = matchingEntries.filter((e) => !e.is_hub).length;
    const passCount = matchingEntries.filter((e) => e.is_hub).length;

    return {
      id: stNode.name,
      nodeId: stNode.id,
      name: stNode.name,
      level,
      area: area ?? 1,
      explicitArea: area,
      minStars,
      maxStars,
      stars: matchingEntries,
      starCount,
      passCount,
      entryFrameByStar,
      defaultStarId: defaultEntry?.id || null,
      firstEntryFrame: defaultEntry ? (entryFrameByStar[defaultEntry.id] ?? defaultEntry.start_frame) : null,
      isHub: HUB_LEVEL_SET.has(level),
    };
  });
}

/** Pick the best initial Stage for an Atlas so switching Atlases never strands the user on a stale Stage. */
export function pickDefaultStageForAtlas(stageCatalog, atlasFilename = VENTURI_DEFAULT_ATLAS) {
  if (!stageCatalog?.length) return null;
  if (atlasFilename === VENTURI_DEFAULT_ATLAS || String(atlasFilename).includes('thi')) {
    const thi = stageCatalog.find((s) => s.id === VENTURI_DEFAULT_STAGE || (s.level === 13 && s.area === 1));
    if (thi) return thi;
  }
  // Prefer a non-hub course stage with matching stars
  const courseWithStars = stageCatalog.find((s) => !s.isHub && s.stars.length > 0);
  if (courseWithStars) return courseWithStars;
  // Next prefer any non-hub stage
  const anyCourse = stageCatalog.find((s) => !s.isHub);
  if (anyCourse) return anyCourse;
  // Finally any stage with stars or first stage
  return stageCatalog.find((s) => s.stars.length > 0) || stageCatalog[0];
}

/** Find the Stage in `stageCatalog` matching an explicit stageId, or a (level, area), or a starId. */
export function resolveStage(stageCatalog, { stageId, starId, level, area } = {}) {
  if (!stageCatalog?.length) return null;
  if (stageId) {
    const exact = stageCatalog.find((s) => s.id === stageId);
    if (exact) return exact;
  }
  if (starId) {
    const byStarArea =
      level != null
        ? stageCatalog.find((s) => s.level === level && (area == null || s.area === area) && s.stars.some((st) => st.id === starId))
        : null;
    if (byStarArea) return byStarArea;
    const byStar = stageCatalog.find((s) => s.stars.some((st) => st.id === starId));
    if (byStar) return byStar;
  }
  if (level != null) {
    const byArea = stageCatalog.find((s) => s.level === level && (area == null || s.area === area));
    if (byArea) return byArea;
    const byLvl = stageCatalog.find((s) => s.level === level);
    if (byLvl) return byLvl;
  }
  return null;
}

/** Load persisted Venturi user preferences (survives popstate Back/Forward and reloads). */
export function loadVenturiSettings(defaults) {
  try {
    const raw = localStorage.getItem(VENTURI_SETTINGS_KEY);
    if (!raw) return { ...defaults };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...defaults };
    return { ...defaults, ...parsed };
  } catch {
    return { ...defaults };
  }
}

export function saveVenturiSettings(settings) {
  try {
    localStorage.setItem(VENTURI_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore private-mode storage quota errors.
  }
}

/** Parse Venturi / OSS2 navigation state from URLSearchParams. */
export function readVenturiUrlState(search) {
  const q = search instanceof URLSearchParams ? search : new URLSearchParams(search || '');
  const rootKey = q.has('venturi') ? 'venturi' : q.has('oss2') ? 'oss2' : 'venturi';
  const rawRun = q.get(rootKey);
  const run = rawRun && rawRun !== '1' ? rawRun : '';
  const lensRaw = q.get('lens') ?? q.get('facet');
  const frameRaw = q.get('frame');
  const panelRaw = q.get('panel') || (q.has('gates') ? 'gates' : undefined);
  return {
    rootKey,
    run,
    atlas: q.get('atlas') || undefined,
    page: q.get('page') === 'explorer' ? 'explorer' : 'live3d',
    panel: panelRaw === 'gates' ? 'gates' : undefined,
    stage: q.get('stage') || undefined,
    star: q.get('star') || undefined,
    level: q.get('level') != null && q.get('level') !== '' ? Number(q.get('level')) : undefined,
    area: q.get('area') != null && q.get('area') !== '' ? Number(q.get('area')) : undefined,
    lens: lensRaw != null && lensRaw !== '' && Number.isFinite(Number(lensRaw)) ? Number(lensRaw) : undefined,
    frame: frameRaw != null && frameRaw !== '' && Number.isFinite(Number(frameRaw)) ? Number(frameRaw) : undefined,
  };
}

/** Build a clean query param object preserving the caller's `?venturi=` or `?oss2=` key. */
export function buildVenturiQuery(s, rootKey = 'venturi') {
  const key = rootKey === 'oss2' ? 'oss2' : 'venturi';
  const hasRun = Boolean(s.run && s.run !== '1');
  return {
    [key]: hasRun ? s.run : '1',
    atlas: !hasRun && s.atlas && s.atlas !== VENTURI_DEFAULT_ATLAS ? s.atlas : undefined,
    page: s.page === 'explorer' ? 'explorer' : undefined,
    panel: s.panel === 'gates' ? 'gates' : undefined,
    stage: !hasRun && s.stage ? s.stage : undefined,
    star: !hasRun && s.star ? s.star : undefined,
    level: s.level != null ? String(s.level) : undefined,
    area: s.area != null ? String(s.area) : undefined,
    lens: s.lens != null ? String(s.lens) : undefined,
    frame: !hasRun && s.frame != null ? String(Math.round(s.frame)) : undefined,
  };
}
