// Static OSS2 snapshot support (GitHub Pages has no oss2_viz_server).
//
// scripts/build_oss2_static.py writes the server's own JSON responses under
// public/oss2/; this module maps /api/oss2/* requests onto those files.
// Pure functions only (no import.meta / DOM) so `node --test` can cover them.

/** Hosts where a local oss2_viz_server (:8095 or the Vite /oss2-api proxy) may be running. */
export function isLocalHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h === '0.0.0.0' || h === '::1' || h.endsWith('.local') || h.endsWith('.localhost')) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/**
 * Live API bases to try, in order. Empty on public hosts (GitHub Pages): probing
 * http://host:8095 from an https page is blocked mixed content and only spams the console.
 * `?oss2live=1` forces the probe, `?oss2live=0` (or `?oss2static`) forces the snapshot.
 */
export function liveCandidates({ hostname, protocol = 'http:', search = '', dev = false } = {}) {
  const q = new URLSearchParams(search);
  const force = q.get('oss2live');
  if (force === '0' || q.has('oss2static')) return [];
  if (!(dev || force === '1' || isLocalHost(hostname))) return [];
  const out = ['/oss2-api'];
  if (protocol !== 'https:' || force === '1') out.push(`http://${hostname}:8095`);
  return out;
}

function zoneKey(level, area) {
  return `${Number(level)}_${Number(area)}`;
}

/** Index entry of a run in the static manifest (or undefined). */
export function staticRun(index, run) {
  return (index?.runs || []).find((r) => r.name === run);
}

/**
 * Resolve an /api/oss2/... path against the static manifest.
 * Returns { file } (path relative to the oss2/ root), { data } (answered from the
 * manifest itself), { empty } (a zone the snapshot didn't keep), or { error }.
 */
export function resolveStatic(apiPath, index) {
  const u = new URL(apiPath, 'http://x');
  const q = u.searchParams;
  switch (u.pathname) {
    case '/api/oss2/health':
      return { data: { ok: true, static: true, generated: index?.generated } };
    case '/api/oss2/runs':
      return { data: { runs: index?.runs || [], static: true } };
    case '/api/oss2/atlases':
      return { data: { atlases: index?.atlases || [], static: true } };
    case '/api/oss2/atlas': {
      const run = q.get('run');
      if (run) {
        if (!staticRun(index, run)) return { error: `Run not in static snapshot: ${run}` };
        return { file: `runs/${encodeURIComponent(run)}/atlas.json` };
      }
      const list = index?.atlases || [];
      const want = q.get('atlas');
      const hit = list.find((a) => a.filename === want) || list[0];
      if (!hit) return { error: 'No atlases in static snapshot' };
      return { file: `atlases/${encodeURIComponent(hit.filename)}` };
    }
    case '/api/oss2/run_data': {
      const run = q.get('run');
      const meta = staticRun(index, run);
      if (!meta) return { error: `Run not in static snapshot: ${run}` };
      const zones = meta.zones || [];
      let level = q.get('level');
      let area = q.get('area');
      if (level == null || level === '') {
        [level, area] = meta.auto_zone || zones[0] || [6, 1];
      } else if (area == null || area === '') {
        const z = zones.find(([l]) => Number(l) === Number(level));
        area = z ? z[1] : 1;
      }
      const kept = zones.some(([l, a]) => Number(l) === Number(level) && Number(a) === Number(area));
      if (!kept) return { empty: { run, level: Number(level), area: Number(area) } };
      return { file: `runs/${encodeURIComponent(run)}/run_data/${zoneKey(level, area)}.json` };
    }
    case '/api/oss2/cell':
      // raw facet keys aren't in the snapshot; the inspector just shows none.
      return { data: { run: q.get('run'), id: Number(q.get('id')), raw_key: [] } };
    default:
      return { error: `Not available in the static snapshot: ${u.pathname}` };
  }
}

/** run_data answer for a zone the snapshot skipped (too few cells): same shape, no cells. */
export function emptyRunData({ run, level, area }, meta, template) {
  return {
    ...(template || {}),
    run,
    live: false,
    zone: (level << 8) | area,
    level,
    area,
    total_in_zone: 0,
    returned_cells: 0,
    sampled: false,
    cells: [],
    lineage: [],
    max_stars: meta?.max_stars ?? template?.max_stars ?? null,
    max_keys: meta?.max_keys ?? template?.max_keys ?? null,
  };
}

/** Static .m64 URL for a pre-built replay cell, or null when the snapshot has none. */
export function staticReplayUrl(root, index, run, cellId) {
  const meta = staticRun(index, run);
  if (!meta || !(meta.replays || []).some((id) => Number(id) === Number(cellId))) return null;
  return `${root}runs/${encodeURIComponent(run)}/replays/${Number(cellId)}.m64`;
}
