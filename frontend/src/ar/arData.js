// Agent route sessions of objective-rrt-v2's `ar` tool (agent/README.md): the
// session dirs under agent/sessions, served by oss2/tools/serve.py through the
// /oss proxy as /api/ar and /ar/<session>/... Plain data here (no React).

export const OSS_API = import.meta.env?.VITE_OSS_API ?? '/oss';
export const arUrl = (session, file) => `${OSS_API}/ar/${encodeURIComponent(session)}/${file}`;
/** The replay player's URL for a commit's inputs from power-on (live: HEAD plus the daemon's open part). */
export const routeUrl = (session, commit, live) => arUrl(session, `route.m64?commit=${encodeURIComponent(commit)}${live ? '&live=1' : ''}`);

async function getJson(url, optional) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) {
    if (optional) return null;
    throw new Error(`${url}: HTTP ${r.status}`);
  }
  try {
    return await r.json();
  } catch (e) {
    if (optional) return null;
    throw new Error(`${url}: ${e.message}`);
  }
}

export const listSessions = () => getJson(`${OSS_API}/api/ar`);
export const getViewer = (session) => getJson(arUrl(session, 'viewer.json'));
// A file caught mid-write or missing is just "not now".
export const getPath = (session, name) => getJson(arUrl(session, `paths/${name}.json`), true).catch(() => null);

/** An area as the viewer keys it: level * 256 + area. */
export const zoneKey = (level, area) => level * 256 + area;

// Distinct, muted colours by commit kind (HEAD's path and the live path are drawn in their own colours).
export const KIND_COLORS = {
  root: '#6b7486',
  met: '#7d8fae',
  manual: '#f59e0b',
  abandoned: '#e0675f',
  split: '#c084fc',
  fork: '#22d3ee',
  import: '#5cc98b',
};
export const kindColor = (k) => KIND_COLORS[k] ?? '#8b93a7';
export const HEAD_COLOR = '#f7c948';
export const LIVE_COLOR = '#ffffff';
export const TENT_COLOR = '#3ddcf0';

/** A path file's points as [frame, zone, x, y, z] (a warp's in-between frames in an area without geometry keep the previous area). */
export function toPts(file, hasZone) {
  let last = null;
  return (file?.points ?? []).map((p) => {
    let z = zoneKey(p[1], p[2]);
    if (hasZone && !hasZone(z) && last != null) z = last;
    else last = z;
    return [p[0], z, p[3], p[4], p[5]];
  });
}

/** The maximal runs of `pts` in `zone`, each as an array of points. */
export function runsIn(pts, zone) {
  const out = [];
  let cur = null;
  for (const p of pts) {
    if (p[1] === zone) (cur ??= []).push(p);
    else if (cur) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * The commits as a tree, in display order: [{ c, depth }]. A commit's children
 * are listed on-path first (they continue at the same depth, so a plain chain
 * stays flat); the other children start an indented branch.
 */
export function commitRows(commits) {
  const byId = new Map(commits.map((c) => [c.id, c]));
  const kids = new Map();
  const roots = [];
  for (const c of commits) {
    if (c.parent != null && byId.has(c.parent)) (kids.get(c.parent) ?? kids.set(c.parent, []).get(c.parent)).push(c);
    else roots.push(c);
  }
  const rows = [];
  const walk = (c, depth) => {
    // Iterative along the main chain, recursive only into branches.
    for (;;) {
      const ks = (kids.get(c.id) ?? []).slice().sort((a, b) => (b.on_path ? 1 : 0) - (a.on_path ? 1 : 0) || a.from - b.from || a.id.localeCompare(b.id));
      rows.push({ c, depth, branches: ks.length });
      if (!ks.length) return;
      for (const k of ks.slice(1)) walk(k, depth + 1);
      c = ks[0];
    }
  };
  for (const r of roots) walk(r, 0);
  return rows;
}

export const objectiveLabel = (v, id) => v?.objectives?.find((o) => o.id === id)?.label ?? id;
