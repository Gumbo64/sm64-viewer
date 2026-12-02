import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ArMap from './ArMap3D';
import { KIND_COLORS, commitRows, getPath, getViewer, HEAD_COLOR, kindColor, listSessions, objectiveLabel, routeUrl, TENT_COLOR, toPts } from './arData';
import { clock, zoneName } from '../oss/zones';
import { COLLISION } from '../tree/collisionTable';

import '../oss/oss.css';
import '../routes/routes.css';
import './ar.css';

const hasZone = (z) => `${z >> 8}:${z & 0xff}` in COLLISION;
const LIST_POLL_MS = 5000;
const LIVE_POLL_MS = 3000;
const IDLE_POLL_MS = 15000;

/** Seconds since a unix time, ticking every second while `on`. */
function useNow(on) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}
const ago = (now, t) => (t == null ? '' : `${Math.max(0, Math.round(now - t))} s ago`);
const hms = (t) => (t == null ? '' : new Date(t * 1000).toLocaleTimeString());

function LiveDot({ live, updated, now, paused }) {
  return (
    <span className="live" title={live ? 'the ar daemon is running: this page re-reads the session every few seconds' : 'no daemon is running on this session'}>
      <span className={`dot${live ? ' on' : ''}`} />
      {live ? (paused ? 'paused' : 'live') : 'stopped'}
      {updated != null && ` · updated ${ago(now, updated)}`}
    </span>
  );
}

/**
 * Agent route sessions (`ar`). Without a session, the list (oss2's /api/ar);
 * with one, its commit tree, map, status, queue and events, re-read every few
 * seconds while its daemon runs. `state` = { session }; `onState` keeps the
 * URL in step; `onPlay({ url, start, title, state })` opens a route in the player.
 */
export default function ArView({ state, onState, onPlay, onBack }) {
  const session = state.session || '';
  return session ? <ArSession key={session} session={session} onState={onState} onPlay={onPlay} /> : <ArList onState={onState} onBack={onBack} />;
}

function ArList({ onState, onBack }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let stop = false;
    const load = () => listSessions().then((l) => !stop && (setList(l), setError(null)), (e) => !stop && setError(String(e.message ?? e)));
    load();
    const t = setInterval(load, LIST_POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);
  const now = useNow(true);
  return (
    <div className="oss-app routes-app routes-list-app">
      <header>
        <button onClick={onBack} title="Back to the replay list">← Replays</button>
        <h1>Agent route sessions</h1>
        <span className="stat">objective-rrt-v2 <b>ar</b> sessions</span>
      </header>
      <main className="routes-list">
        {error ? (
          <div className="empty bad">Couldn't list the sessions: {error} (is oss2/tools/serve.py on port 8091, with /api/ar?)</div>
        ) : !list ? (
          <div className="empty">Loading…</div>
        ) : !list.length ? (
          <div className="empty">No session in agent/sessions yet.</div>
        ) : (
          <table className="routes-table">
            <thead>
              <tr>
                <th>Session</th>
                <th>Status</th>
                <th className="r">Frame</th>
                <th className="r">Stars</th>
                <th className="r">Commits</th>
                <th>Front objective</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.name} className="clickable" onClick={() => onState({ session: s.name })}>
                  <td>
                    <a href={`?ar=${encodeURIComponent(s.name)}`} onClick={(e) => e.preventDefault()}>{s.name}</a>
                  </td>
                  <td className="muted">
                    <LiveDot live={s.live} updated={s.updated} now={now} paused={!!s.paused} />
                    {!s.live && ` · ${new Date(s.updated * 1000).toLocaleString()}`}
                  </td>
                  <td className="r">{s.frontier_frame ?? s.head_frame ?? '—'}</td>
                  <td className="r"><b>{s.stars ?? '—'}</b></td>
                  <td className="r">{s.commits}</td>
                  <td className="muted">{s.front ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </main>
    </div>
  );
}

function ArSession({ session, onState, onPlay }) {
  const [v, setV] = useState(null);
  const [error, setError] = useState(null);
  const [live, setLive] = useState(null); // live.json as { pts, base, frontier, head }
  const [sessions, setSessions] = useState(null);
  const pathCache = useRef(new Map()); // commit id -> pts (commits never change)
  const pending = useRef(new Set());
  const [pathVer, setPathVer] = useState(0);
  const [zoneSel, setZoneSel] = useState(null); // null = follow the frontier
  const [selected, setSelected] = useState(null);
  const [showKinds, setShowKinds] = useState(() => Object.fromEntries(Object.keys(KIND_COLORS).map((k) => [k, true])));
  const liveKey = useRef('');

  // The daemon's liveness as the server judges it (pid alive, status fresh); viewer.json's own flag is stale once the daemon dies.
  const isLive = sessions ? !!sessions.find((x) => x.name === session)?.live : !!v?.live;
  const now = useNow(true);

  // viewer.json (and the live path) every few seconds while the daemon runs, slowly otherwise.
  useEffect(() => {
    let stop = false, timer;
    const poll = async () => {
      let next = IDLE_POLL_MS;
      try {
        const nv = await getViewer(session);
        if (stop) return;
        setV((old) => (old && old.updated === nv.updated && old.live === nv.live ? old : nv));
        setError(null);
        if (nv.live) next = LIVE_POLL_MS; // (viewer.json's flag; a dead daemon is caught by the next listSessions)
        listSessions().then((l) => !stop && setSessions(l), () => {});
        const lj = await getPath(session, 'live');
        if (stop) return;
        if (lj?.points) {
          const key = `${lj.head}|${lj.base}|${lj.frontier}|${lj.points.length}`;
          if (key !== liveKey.current) {
            liveKey.current = key;
            setLive({ pts: toPts(lj, hasZone), base: lj.base ?? 0, frontier: lj.frontier, head: lj.head });
          }
        } else if (!nv.live) {
          liveKey.current = '';
          setLive(null);
        }
        // Commits' paths, once each.
        const need = nv.commits.filter((c) => c.has_path && !pathCache.current.has(c.id) && !pending.current.has(c.id));
        for (let i = 0; i < need.length; i += 6) {
          await Promise.all(
            need.slice(i, i + 6).map(async (c) => {
              pending.current.add(c.id);
              const f = await getPath(session, c.id);
              pending.current.delete(c.id);
              if (f?.points) pathCache.current.set(c.id, toPts(f, hasZone));
            }),
          );
          if (stop) return;
          setPathVer((n) => n + 1);
        }
      } catch (e) {
        if (!stop) setError(String(e.message ?? e));
      }
      if (!stop) timer = setTimeout(poll, next);
    };
    poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [session]);

  const commits = useMemo(() => v?.commits ?? [], [v]);
  const byId = useMemo(() => new Map(commits.map((c) => [c.id, c])), [commits]);
  const rows = useMemo(() => commitRows(commits), [commits]);
  const paths = useMemo(
    () => commits.filter((c) => pathCache.current.has(c.id)).map((c) => ({ id: c.id, kind: c.kind, onPath: !!c.on_path, pts: pathCache.current.get(c.id) })),
    [commits, pathVer], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Areas with something drawn in them, and which one the map shows.
  const zoneCounts = useMemo(() => {
    const n = new Map();
    for (const p of paths) for (const q of p.pts) n.set(q[1], (n.get(q[1]) ?? 0) + 1);
    for (const q of live?.pts ?? []) n.set(q[1], (n.get(q[1]) ?? 0) + 1);
    return n;
  }, [paths, live]);
  const frontierZone = live?.pts.length ? live.pts[live.pts.length - 1][1] : paths.find((p) => p.id === v?.head)?.pts.at(-1)?.[1] ?? null;
  const zone = zoneSel ?? frontierZone;
  const zones = [...zoneCounts.keys()].sort((a, b) => a - b);
  if (zone != null && !zoneCounts.has(zone)) zones.push(zone);

  const select = useCallback(
    (id) => {
      setSelected(id);
      const pts = id && pathCache.current.get(id);
      if (pts?.length) setZoneSel(pts[pts.length - 1][1]);
    },
    [],
  );
  const play = (c, liveToo) => {
    const head = c.id === v.head;
    onPlay({
      url: routeUrl(session, c.id, liveToo),
      start: Math.max(0, liveToo && live ? live.base - 90 : c.from),
      title: `${session} · ${c.id}${liveToo ? ' live' : ''}${head && !liveToo ? ' (HEAD)' : ''}`,
      state: { session },
    });
  };

  if (error && !v)
    return (
      <div className="oss-app routes-app routes-list-app">
        <header>
          <button onClick={() => onState({ session: '' })}>← Sessions</button>
          <h1>Agent route session</h1>
        </header>
        <main className="routes-list"><div className="empty bad">Couldn't load {session}: {error}</div></main>
      </div>
    );
  if (!v)
    return (
      <div className="oss-app routes-app routes-list-app">
        <header><h1>Agent route session</h1></header>
        <main className="routes-list"><div className="empty">Loading {session}…</div></main>
      </div>
    );

  const st = v.status;
  const headC = byId.get(v.head);
  const front = st?.front;
  const stars = headC?.summary?.stars;
  const frontLabel = front ? objectiveLabel(v, front.id) : null;
  const selC = selected && byId.get(selected);

  return (
    <div className="oss-app ar-app">
      <header>
        <button onClick={() => onState({ session: '' })} title="All agent route sessions">← Sessions</button>
        <h1>Agent route</h1>
        <select value={session} onChange={(e) => onState({ session: e.target.value })} aria-label="Session">
          {!sessions?.some((x) => x.name === session) && <option value={session}>{session}</option>}
          {sessions?.map((x) => <option key={x.name} value={x.name}>{x.name}{x.live ? ' (live)' : ''}</option>)}
        </select>
        <LiveDot live={isLive} updated={v.updated} now={now} paused={!!st?.paused} />
        {st?.paused && <span className="stat bad">paused: {typeof st.paused === 'string' ? st.paused : JSON.stringify(st.paused)}</span>}
        <span className="stat">HEAD <b>{v.head}</b> @ {headC?.to ?? '—'}</span>
        <span className="stat">stars <b>{stars ?? '—'}</b></span>
        {st?.frontier_frame != null && (
          <>
            <span className="stat" title="Frame where the tentative part, still open to change, begins">base <b>{st.base_frame}</b></span>
            <span className="stat">frontier <b>{st.frontier_frame}</b></span>
            <span className="stat" title="Frames between base and frontier: open to change">behind <b>{st.behind ?? (st.frontier_frame ?? 0) - (st.base_frame ?? 0)}</b></span>
            <span className="stat">gen <b>{st.generation}</b></span>
            {st.speed && <span className="stat">speed <b>{Math.round(st.speed.frontier_fps ?? st.speed.committed_fps ?? 0)}</b> f/s</span>}
          </>
        )}
        {front && (
          <span className="stat" title={front.key}>
            front <b>{frontLabel}</b>
            {front.eta != null && <> · ETA <b>{front.eta.toFixed(1)}</b></>}
            {front.best != null && <> · best <b>{front.best.toFixed(1)}</b></>}
            {front.frames_on_it != null && <> · {front.frames_on_it} frames on it</>}
          </span>
        )}
        {error && <span className="stat bad" title={error}>poll failed</span>}
        {live && headC && (
          <button className="routes-play" onClick={() => play(headC, true)} title="Open HEAD plus the work in progress, up to the frontier, in the replay player">
            ▶ Play live
          </button>
        )}
      </header>

      <aside>
        <h2>Commits <span className="muted small">· {commits.length}</span></h2>
        <div className="ar-kinds">
          {Object.entries(KIND_COLORS).filter(([k]) => k !== 'root').map(([k, col]) => (
            <label key={k} title={`Draw the ${k} branches`}>
              <input type="checkbox" checked={showKinds[k]} onChange={() => setShowKinds((s) => ({ ...s, [k]: !s[k] }))} />
              <i className="routes-sw" style={{ background: col }} />{k}
            </label>
          ))}
        </div>
        <div className="ar-tree">
          {rows.map(({ c, depth }) => (
            <div key={c.id} className={`ar-commit${c.id === selected ? ' sel' : ''}${c.on_path ? ' onpath' : ''}${c.id === v.head ? ' head' : ''}`} style={{ marginLeft: depth * 14 }} onClick={() => select(c.id === selected ? null : c.id)}>
              <div className="ar-row">
                <i className="routes-sw" style={{ background: c.on_path ? HEAD_COLOR : kindColor(c.kind) }} />
                <b>{c.id}</b>
                <span className="ar-kind" style={{ color: kindColor(c.kind) }}>{c.kind}</span>
                {c.id === v.head && <span className="ar-head">HEAD</span>}
                <span className="muted small r">{c.from}→{c.to} · {c.frames}f</span>
              </div>
              <div className="ar-label">{c.label || (c.kind === 'root' ? c.note : '')}</div>
              {c.note && c.kind !== 'root' && <div className="ar-note">{c.note}</div>}
              {c.id === selected && (
                <div className="ar-actions">
                  <span className="muted small">{c.summary && `stars ${c.summary.stars} · ${zoneName((c.summary.level << 8) + c.summary.area)} · ${clock(c.to)}`}</span>
                  <button className="routes-play" onClick={(e) => { e.stopPropagation(); play(c, false); }} title="Open this commit's inputs from power-on in the replay player">▶ Play</button>
                  {c.id === v.head && live && (
                    <button className="routes-play" onClick={(e) => { e.stopPropagation(); play(c, true); }}>▶ Play live</button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </aside>

      <main className="routes-main ar-main">
        <div className="overlay">
          <select value={zone ?? ''} onChange={(e) => setZoneSel(Number(e.target.value))} aria-label="Area">
            {zones.map((z) => <option key={z} value={z}>{zoneName(z)} · {zoneCounts.get(z) ?? 0} pts</option>)}
          </select>
          <button aria-pressed={zoneSel == null} onClick={() => setZoneSel(null)} title="Keep the map on the area of the live frontier">Follow frontier</button>
          <span className="ar-legend"><i className="routes-sw" style={{ background: HEAD_COLOR }} />HEAD path</span>
          <span className="ar-legend"><i className="routes-sw" style={{ background: '#fff' }} />live, fixed</span>
          <span className="ar-legend"><i className="routes-dash" style={{ borderColor: TENT_COLOR }} />open to change</span>
        </div>
        {zone == null ? (
          <div className="oss-map-empty">No path yet.</div>
        ) : (
          <ArMap zone={zone} paths={paths} live={live} byId={byId} selected={selected} onSelect={select} showKinds={showKinds} fitKey={`${session}|${zoneSel}`} />
        )}
        {selC && (
          <div className="routes-bar ar-sel">
            <b>{selC.id}</b> {selC.kind} · {selC.label || '(no objective)'} · frames {selC.from}–{selC.to} ({selC.frames}){selC.note && <i> · {selC.note}</i>}
          </div>
        )}
      </main>

      <aside className="right">
        <h2>Queue</h2>
        {!v.queue.length && <div className="muted small">empty</div>}
        <div className="ar-queue">
          {v.queue.map((id, i) => {
            const o = v.objectives.find((x) => x.id === id);
            return (
              <div key={id} className={i === 0 ? 'front' : ''} title={JSON.stringify(o?.sel)}>
                <span className="muted small">{i === 0 ? 'front' : i + 1}</span> <b>{id}</b> {o?.label}
                {o?.note && <div className="ar-note">{o.note}</div>}
              </div>
            );
          })}
        </div>
        <ObjectiveHistory v={v} />
        <h2>Events <span className="muted small">· newest first</span></h2>
        <div className="ar-events">
          {[...v.events].reverse().map((e) => <EventRow key={e.seq} e={e} v={v} />)}
        </div>
      </aside>
    </div>
  );
}

function ObjectiveHistory({ v }) {
  const done = v.objectives.filter((o) => o.status !== 'queued');
  if (!done.length) return null;
  return (
    <details>
      <summary className="muted small">{done.length} met / scrapped objectives</summary>
      <div className="ar-queue">
        {done.map((o) => (
          <div key={o.id} className={o.status === 'scrapped' ? 'scrapped' : 'metd'}>
            <b>{o.id}</b> <span className={o.status === 'met' ? 'ok' : 'bad'}>{o.status}</span> {o.label}
            {o.met_commits?.length > 0 && <span className="muted small"> · {o.met_commits.join(', ')}</span>}
          </div>
        ))}
      </div>
    </details>
  );
}

const CLASS = {
  met: 'ok', committed: 'ok', back_improved: 'ok',
  stalled: 'warn', stuck: 'bad', lost: 'bad', unresolved: 'warn', window_empty: 'warn', window_low: 'muted',
  rewind: 'acc', back_start: 'acc', tentative: 'acc',
};

function eventText(e, v) {
  const o = (id) => (id ? objectiveLabel(v, id) : '');
  switch (e.ev) {
    case 'met': return `${e.commit ?? e.commits?.join(', ') ?? ''} met ${o(e.objective)} in ${e.segment_frames ?? e.frames} frames`.trim();
    case 'committed': return `${e.commit} committed ${o(e.objective)}, ${e.segment_frames} frames (to ${e.to})`;
    case 'stalled': return `${o(e.objective)}: no progress for ${e.frames_on_it} frames (best ${e.best?.toFixed?.(1)}, ETA ${e.eta?.toFixed?.(1)})`;
    case 'stuck': return `${o(e.objective)}: stuck`;
    case 'lost': return `${o(e.objective)}: lost at frame ${e.frame}`;
    case 'unresolved': return `${o(e.objective)}: not offered at frame ${e.frame}`;
    case 'rewind': return `rewind to ${e.target} (frame ${e.frame}), ${e.abandoned ? `abandoned ${e.abandoned}` : 'nothing abandoned'}${e.note ? `: ${e.note}` : ''}`;
    case 'back_start': return `back: re-solving ${e.from}→${e.to} for ${(e.objectives ?? []).join(', ')}`;
    case 'back_improved': return `back improved ${e.old_end}→${e.new_end} (saved ${e.saved} frames)`;
    case 'front': return `front ${o(e.objective)} at frame ${e.frame}, ETA ${e.eta?.toFixed?.(1)}`;
    case 'zone': return `area ${e.from?.join(':')} → ${e.to?.join(':')} at frame ${e.frame}`;
    case 'tentative': return `tentative route restored (${e.restored_frames} frames)`;
    case 'population': return `population generation ${e.generation}${e.restored_from ? `, restored from ${e.restored_from}` : ''}`;
    case 'serve': return `daemon started at frame ${e.frame} (HEAD ${e.head})`;
    case 'created': return `created: ${e.start}`;
    case 'window_low': case 'window_empty': return `${e.ev === 'window_empty' ? 'window empty' : 'window low'}: ${e.queued} queued`;
    case 'waiting': return `waiting at frame ${e.frame} (${e.queued} queued)`;
    case 'pressed': return `pressed through ${e.frames} modal frames from ${e.from}`;
    case 'stopped': return `daemon stopped at frame ${e.frame}`;
    default: {
      const { seq, ev, t, state, ...rest } = e; // eslint-disable-line no-unused-vars
      return JSON.stringify(rest).slice(0, 200);
    }
  }
}

function EventRow({ e, v }) {
  if (e.ev === 'note')
    return (
      <div className="ar-ev ar-note-ev">
        <div className="muted small">{hms(e.t)} · #{e.seq} · note{e.by ? ` by ${e.by}` : ''}</div>
        <div className="ar-note-text">{e.text}</div>
      </div>
    );
  return (
    <div className={`ar-ev ${CLASS[e.ev] ?? ''}`}>
      <span className="muted small">{hms(e.t)}</span> <b>{e.ev}</b> <span className="ar-ev-text">{eventText(e, v)}</span>
    </div>
  );
}
