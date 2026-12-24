import { useCallback, useEffect, useMemo, useState } from 'react';
import { readActiveObjects, readObjectSlot, resolveObjQuery } from '../lib/objectData.js';

function fmt(n, d = 1) {
  if (n == null || !Number.isFinite(n)) return '—';
  return n.toFixed(d);
}

function yawDeg(au) {
  const s16 = ((au << 16) >> 16);
  return ((s16 * 180) / 32768).toFixed(1);
}

function hex(n, width = 4) {
  if (n == null || !Number.isFinite(n)) return '—';
  return '0x' + (n >>> 0).toString(16).padStart(width, '0');
}

function shortBhv(name) {
  return name.startsWith('bhv') ? name.slice(3) : name;
}

// Read on mount so toggling the replay sidebar restores the current URL selection.
export default function ObjectViewer({ player, view, shareable }) {
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get('obj')?.trim() || '');
  const [open, setOpen] = useState(!!query);

  const pickSlot = useCallback((slot) => {
    const url = new URL(window.location.href);
    if (slot == null) url.searchParams.delete('obj');
    else url.searchParams.set('obj', String(slot));
    window.history.replaceState(window.history.state, '', url);
    setQuery(slot == null ? '' : String(slot));
  }, []);

  return (
    <details className="obj-panel" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Objects</summary>
      {open && <ObjectList player={player} view={view} query={query} pickSlot={pickSlot} shareable={shareable} />}
    </details>
  );
}

function ObjectList({ player, view, query, pickSlot, shareable }) {
  const [filter, setFilter] = useState('');
  const [sortBy, setSortBy] = useState('dist'); // 'dist' | 'slot'
  const [copied, setCopied] = useState(false);

  // During worker seeks the displayed progress can be ahead of visual memory.
  const frame = view?.seeking ? -1 : (view?.frame ?? -1);
  const stateKey = view?.state ?? null;
  const engine = player?.engine;
  const version = player?.get_version();
  const snapshot = useMemo(() => {
    if (!engine || !version || frame < 0) return { objects: [] };
    void stateKey;
    const { mario, objects } = readActiveObjects(engine, version);
    const slot = resolveObjQuery(query, objects);
    const selected = slot == null ? null : objects.find((o) => o.slot === slot) ?? readObjectSlot(engine, slot, version, mario);
    return { objects, selected };
  }, [engine, frame, stateKey, version, query]);

  // Once a behavior appears, follow its slot even if it becomes inactive.
  const selectedSlot = snapshot.selected?.slot;
  useEffect(() => {
    if (selectedSlot != null && query !== String(selectedSlot)) pickSlot(selectedSlot);
  }, [query, selectedSlot, pickSlot]);

  const filtered = useMemo(() => {
    const f = filter.trim().toLowerCase();
    let list = snapshot.objects;
    if (f) {
      list = /^\d+$/.test(f)
        ? list.filter((o) => o.slot === Number(f))
        : list.filter((o) => o.behaviorName.toLowerCase().includes(f) || hex(o.behaviorPtr, 8).includes(f));
    }
    const copy = list.slice();
    if (sortBy === 'dist') {
      copy.sort((a, b) => (a.dist ?? 1e9) - (b.dist ?? 1e9) || a.slot - b.slot);
    } else {
      copy.sort((a, b) => a.slot - b.slot);
    }
    return copy;
  }, [snapshot.objects, filter, sortBy]);

  const copyShareUrl = () => {
    if (selectedSlot == null) return;
    const u = new URL(window.location.href);
    u.searchParams.set('obj', String(selectedSlot));
    u.searchParams.set('start', String(frame));
    navigator.clipboard?.writeText(u.toString()).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    }).catch(() => {});
  };

  const sel = snapshot.selected;

  return (
    <div className="obj-viewer" data-testid="object-viewer">
      <div className="obj-header">
        <h3>Active ({snapshot.objects.length})</h3>
        <div className="obj-sort">
          <button
            type="button"
            className={`obj-chip ${sortBy === 'dist' ? 'on' : ''}`}
            aria-pressed={sortBy === 'dist'}
            onClick={() => setSortBy('dist')}
            title="Sort by distance to Mario"
          >
            Dist
          </button>
          <button
            type="button"
            className={`obj-chip ${sortBy === 'slot' ? 'on' : ''}`}
            aria-pressed={sortBy === 'slot'}
            onClick={() => setSortBy('slot')}
            title="Sort by gObjectPool slot index"
          >
            Slot
          </button>
        </div>
      </div>

      {sel && (
        <div className={`obj-card ${sel.active ? (sel.isBully && !sel.bullyAlive ? 'warn' : 'ok') : 'dead'}`} data-testid="selected-object-card">
          <div className="obj-card-top">
            <span className="obj-slot-badge mono">#{sel.slot}</span>
            <span className="obj-bhv-name" title={sel.behaviorName}>{shortBhv(sel.behaviorName)}</span>
            <span className={`obj-status-pill ${sel.active ? (sel.isBully && !sel.bullyAlive ? 'dead' : 'alive') : 'dead'}`}>
              {!sel.active ? 'INACTIVE' : sel.isBully ? (sel.bullyAlive ? 'ALIVE' : `DYING (act=${sel.action})`) : 'ACTIVE'}
            </span>
            {shareable && <button type="button" className="obj-icon-btn" onClick={copyShareUrl} title="Copy URL with ?obj= and current frame">
              {copied ? '✓' : '🔗'}
            </button>}
            <button type="button" className="obj-icon-btn" onClick={() => pickSlot(null)} title="Clear selection">
              ×
            </button>
          </div>

          <div className="obj-grid mono">
            <div><span className="k">Pos</span> <span>{fmt(sel.x, 1)}, {fmt(sel.y, 1)}, {fmt(sel.z, 1)}</span></div>
            <div><span className="k">FwdV</span> <span className="obj-em">{fmt(sel.forwardVel, 2)}</span> <span className="k">Vy</span> <span>{fmt(sel.vy, 1)}</span></div>
            <div><span className="k">Vel</span> <span>{fmt(sel.vx, 1)}, {fmt(sel.vy, 1)}, {fmt(sel.vz, 1)}</span></div>
            <div><span className="k">Yaw</span> <span>{sel.moveYaw} ({yawDeg(sel.moveYaw)}°)</span></div>
            <div><span className="k">Act</span> <span>{sel.action} / sub {sel.subAction} / t {sel.timer}</span></div>
            <div><span className="k">Dist</span> <span>{sel.dist != null ? `${fmt(sel.dist, 1)} u` : '—'}</span> <span className="k">AF</span> <span>{hex(sel.activeFlags, 4)}</span></div>
            <div><span className="k">Bhv</span> <span>{hex(sel.behaviorPtr, 8)}</span> <span className="k">HB</span> <span>{fmt(sel.hitboxRadius, 0)}×{fmt(sel.hitboxHeight, 0)}</span></div>
            {sel.rawNorm && (
              <div><span className="k">Norm</span> <span>raw({fmt(sel.rawNorm[0], 3)}, {fmt(sel.rawNorm[2], 3)}) unit({fmt(sel.unitNorm[0], 3)}, {fmt(sel.unitNorm[2], 3)})</span></div>
            )}
          </div>
        </div>
      )}

      {query && !sel && frame >= 0 && (
        <button type="button" className="obj-icon-btn" onClick={() => pickSlot(null)}>
          Clear unresolved selection “{query}”
        </button>
      )}

      <input
        type="text"
        className="obj-search"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="Filter slot or name (bully, 27, heart…)"
        aria-label="Filter objects"
      />

      <ul className="obj-list" data-testid="object-list">
        {filtered.map((o) => {
          const isSel = selectedSlot === o.slot;
          return (
            <li key={o.slot} className={isSel ? 'selected' : undefined}>
              <button type="button" className="obj-row" aria-pressed={isSel} onClick={() => pickSlot(o.slot)}>
                <span className="obj-row-slot mono">#{o.slot}</span>
                <span className="obj-row-name" title={o.behaviorName}>{shortBhv(o.behaviorName)}</span>
                <span className="obj-row-meta mono">
                  {Math.abs(o.forwardVel) >= 0.05 ? `${fmt(o.forwardVel, 1)}v ` : ''}
                  {o.dist != null ? `${Math.round(o.dist)}u` : ''}
                </span>
              </button>
            </li>
          );
        })}
        {filtered.length === 0 && (
          <li className="obj-empty">{view?.seeking ? 'Seeking…' : engine ? 'No matching active objects' : 'Waiting for engine…'}</li>
        )}
      </ul>
    </div>
  );
}
