import { useEffect, useState } from 'react';
import DropZone from './DropZone';
import StarChart from './StarChart';
import { RomDialog } from './RomGate';
import { useRoms } from '../lib/romContext';
import { VERSIONS, VERSION_LABEL, VERSION_NAME } from '../lib/roms';
import ModeSwitch from './ModeSwitch';
import { fetchRunsManifest, getRun, resolveRunId, runForFile } from '../delta/deltaState';

/** The stored ROMs (US / JP), with a button to add a missing one. */
function RomStatus() {
  const { stored } = useRoms();
  const [ask, setAsk] = useState(null);
  return (
    <>
    <p className="muted small rom-status">
      ROMs:
      {VERSIONS.map((v) =>
        stored.includes(v) ? (
          <span key={v} title={`${VERSION_NAME[v]} is stored in this browser`}>
            {VERSION_LABEL[v]} ✓
          </span>
        ) : (
          <button key={v} className="toggle" onClick={() => setAsk(v)} title={`Add the ${VERSION_NAME[v]} ROM`}>
            + {VERSION_LABEL[v]}
          </button>
        ),
      )}
      <span>· a replay plays on the version its file names (the JP 120-star and 16-star WIP runs on JP, the other listed runs on US) and can be switched while it plays.</span>
    </p>
    {ask && <RomDialog version={ask} onCancel={() => setAsk(null)} onDone={() => setAsk(null)} />}
    </>
  );
}

const BASE = import.meta.env.BASE_URL.replace(/\/?$/, '/');
const PREFS_KEY = 'sm64-viewer:timeline';

function loadPrefs() {
  try {
    return { newestFirst: true, importantOnly: false, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') };
  } catch {
    return { newestFirst: true, importantOnly: false };
  }
}

// `date` in index.json is an ISO timestamp (UTC, e.g. "2026-10-19T08:45:00Z"),
// shown in the viewer's own time zone, or a plain date ("2026-01-29") that
// means that calendar day everywhere and has no time of day.
const DATE_ONLY = /^(\d{4})-(\d\d)-(\d\d)$/;
const dateOnly = (ex) => typeof ex.date === 'string' && DATE_ONLY.test(ex.date);
const when = (ex) => {
  if (!ex.date) return null;
  const m = DATE_ONLY.exec(ex.date);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(ex.date);
};
const validDate = (d) => d && !Number.isNaN(d.getTime());

function localDay(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Examples in date order, grouped by local day. Undated ones go last either way. */
function groupByDay(examples, newestFirst) {
  const time = (e) => (validDate(when(e)) ? when(e).getTime() : null);
  const dated = examples.filter((e) => time(e) !== null).sort((a, b) => (time(a) - time(b)) * (newestFirst ? -1 : 1));
  const sorted = [...dated, ...examples.filter((e) => time(e) === null)];
  const days = new Map();
  for (const ex of sorted) {
    const day = time(ex) !== null ? localDay(when(ex)) : 'undated';
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(ex);
  }
  return [...days.entries()];
}

function formatDay(day) {
  if (day === 'undated') return 'Undated';
  const d = new Date(`${day}T00:00:00`); // local midnight
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * One timeline entry. Every field is optional except `title`:
 * - `file` (+ `start`): a replay in public/replays, opened when the card is clicked
 * - `description`: a line of text
 * - `table`: { columns: [...], rows: [...], highlight?: rowIndex[], note? }; a row is
 *   either an array of cells or { cells: [...], file, start } to make it open a replay;
 *   a cell may be { text, file, start?, title? } to make that cell open its own replay,
 *   or { text, href, title? } to link somewhere (a `?…` href is relative to the app, e.g. a tree view)
 * - `links`: [{ label, url }] (and `video`, shown as "Watch the video")
 * - `image`: a path in public/ or a URL, with optional `alt`
 * - `regions`: [{ from, to?, label, note?, color? }] annotating frame ranges of the
 *   replay (on an entry or a table row with a `file`), shown on the viewer's
 *   timeline and over the picture; see lib/regions.js
 * - `stars`: { got, total, groups: [{ name, short, stars: [{ name, got, step?, frame? }] }],
 *   switches?: [{ name, got }], note? }: a board of which stars a run has and which are left;
 *   a star with a `frame` opens the entry's replay just before it
 * - `progress`: a campaign progress file in public/replays (tools/seg120/progress_json.py), drawn live as
 *   stars by samples searched with the keys and cap switches marked
 */
function TimelineEntry({ ex, onUrl, compareHref }) {
  // The chart's hovered point ([samples, stars, wall time, step, route frame]): the board shows that moment.
  const [upto, setUpto] = useState(null);
  const at = when(ex);
  const time = validDate(at) && !dateOnly(ex) && (
    <time className="tl-time" dateTime={at.toISOString()} title={at.toString()}>
      {at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
    </time>
  );
  const head = (
    <>
      <b>
        {ex.important && (
          <span className="tl-star" title="Important">
            ★{' '}
          </span>
        )}
        {ex.title}
      </b>
      {ex.description && <span className="muted small">{ex.description}</span>}
    </>
  );
  const links = [
    ...(ex.video ? [{ label: 'Watch the video', url: ex.video }] : []),
    ...(compareHref && !(ex.links ?? []).some((l) => l.url === compareHref) ? [{ label: 'Compare vs Ref', url: compareHref }] : []),
    ...(ex.links ?? []),
  ];
  return (
    <>
      {time}
      {ex.file ? (
        <button className="tl-card" onClick={() => onUrl(`${BASE}replays/${ex.file}`, ex.start ?? 0, ex.title)}>
          {head}
          <span className="tl-kind small">Replay ▸</span>
        </button>
      ) : (
        <div className="tl-card tl-static">{head}</div>
      )}
      {ex.progress && <StarChart file={ex.progress} onHover={setUpto} />}
      {ex.stars && <StarBoard board={ex.stars} file={ex.file} onUrl={onUrl} title={ex.title} upto={upto} />}
      {ex.table && <ResultTable table={ex.table} onUrl={onUrl} title={ex.title} />}
      {ex.image && <img className="tl-image" src={ex.image.startsWith('http') ? ex.image : `${BASE}${ex.image}`} alt={ex.alt ?? ex.title} />}
      {links.length > 0 && (
        <div className="tl-links">
          {links.map((l) => {
            const internal = l.url.startsWith('?');
            const isDl = Boolean(l.download);
            const href = internal || isDl ? `${BASE}${l.url}` : l.url;
            return (
              <a
                key={l.url}
                className="video-link small"
                href={href}
                download={isDl ? (typeof l.download === 'string' ? l.download : '') : undefined}
                target={internal || isDl ? undefined : '_blank'}
                rel={internal || isDl ? undefined : 'noreferrer'}
              >
                {l.label} {isDl ? '⬇' : internal ? '▸' : '↗'}
              </a>
            );
          })}
        </div>
      )}
    </>
  );
}

/** Which stars a run has (gold) and which are left (outline), one row per course. */
function StarBoard({ board, file, onUrl, title, upto }) {
  const [open, setOpen] = useState(true);
  // While the chart is hovered: only the stars had by then, by the star's route frame (else its campaign step);
  // a star with neither shows as had only at the latest point.
  const had = (x) => {
    if (!upto || !x.got) return x.got;
    const [, , , step, frame] = upto;
    if (x.frame != null && frame != null) return x.frame <= frame;
    if (x.step != null && step != null) return x.step <= step;
    return upto[1] >= board.got;
  };
  const gotNow = upto ? board.groups.reduce((a, g) => a + g.stars.filter(had).length, 0) : board.got;
  const left = board.total - gotNow;
  const tip = (x) =>
    `${x.name}: ${x.got ? 'collected' : 'not yet'}` +
    (x.got && x.frame ? ` at route frame ${x.frame}${x.step != null ? ` (campaign step ${x.step})` : ''}` : '');
  return (
    <div className="star-board">
      <button className="star-board-head toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <b>{gotNow}</b> of {board.total} stars · {left} left{upto ? ` · at step ${upto[3]}` : ''} {open ? '▾' : '▸'}
      </button>
      {open && (
        <>
          <div className="star-grid" role="table" aria-label="Stars collected and left">
            {board.groups.map((g) => {
              const n = g.stars.filter(had).length;
              return (
                <div className="star-row" role="row" key={g.short}>
                  <span className="star-course" role="rowheader" title={g.name}>
                    {g.short}
                  </span>
                  <span className="star-cells" role="cell">
                    {g.stars.map((x, i) => {
                      const play = x.got && x.frame && file;
                      const h = had(x);
                      return (
                        <button
                          key={i}
                          className={`star-cell${h ? ' got' : ''}${play ? ' playable' : ''}${upto && x.got && !h ? ' later' : ''}`}
                          title={tip(x)}
                          aria-label={tip(x)}
                          disabled={!play}
                          onClick={() => play && onUrl(`${BASE}replays/${file}`, Math.max(0, x.frame - 150), `${title}: ${x.name}`)}
                        >
                          {h ? '★' : '☆'}
                        </button>
                      );
                    })}
                  </span>
                  <span className="star-count muted small" role="cell">
                    {n}/{g.stars.length}
                  </span>
                </div>
              );
            })}
          </div>
          {board.switches && (
            <p className="small star-switches">
              {board.switches.map((w) => (
                <span key={w.name} className={w.got ? 'got' : 'muted'}>
                  {w.got ? '■' : '□'} {w.name}
                </span>
              ))}
            </p>
          )}
          {board.note && <p className="muted small tl-note">{board.note}</p>}
        </>
      )}
    </div>
  );
}

function ResultTable({ table, onUrl, title }) {
  const hl = new Set(table.highlight ?? []);
  const rows = table.rows.map((r) => (Array.isArray(r) ? { cells: r } : r));
  const playable = rows.some((r) => r.file);
  const open = (r) => onUrl(`${BASE}replays/${r.file}`, r.start ?? 0, `${title}: ${r.cells[0]}`);
  return (
    <div className="tl-table-wrap">
      <table className={`tl-table${playable ? ' playable' : ''}`}>
        <thead>
          <tr>
            {playable && (
              <th>
                <span className="visually-hidden">Replay</span>
              </th>
            )}
            {table.columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr
              key={i}
              className={[hl.has(i) && 'hl', r.file && 'clickable'].filter(Boolean).join(' ') || undefined}
              onClick={r.file ? () => open(r) : undefined}
              title={r.file ? `Play this run (${r.file})` : undefined}
            >
              {playable && (
                <td className="play-cell">
                  {r.file && (
                    <button
                      className="play-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        open(r);
                      }}
                    >
                      ▶ Play
                    </button>
                  )}
                </td>
              )}
              {r.cells.map((v, j) =>
                v && typeof v === 'object' && v.href ? (
                  <td key={j}>
                    <a
                      className="play-btn cell-btn"
                      href={v.href.startsWith('?') ? `${BASE}${v.href}` : v.href}
                      title={v.title ?? v.text}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {v.text}
                    </a>
                  </td>
                ) : v && typeof v === 'object' ? (
                  <td key={j} className="num">
                    <button
                      className="play-btn cell-btn"
                      title={v.title ?? `Play ${v.file}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUrl(`${BASE}replays/${v.file}`, v.start ?? 0, `${title}: ${r.cells[0]}, ${table.columns[j]}`);
                      }}
                    >
                      {typeof v.text === 'number' ? v.text.toLocaleString('en-US') : v.text}
                    </button>
                  </td>
                ) : (
                  <td key={j} className={typeof v === 'number' ? 'num' : j === 0 ? 'label' : v === '—' ? 'empty' : undefined}>
                    {typeof v === 'number' ? v.toLocaleString('en-US') : v}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {table.note && <p className="muted small tl-note">{table.note}</p>}
    </div>
  );
}

const fmtN = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
const signed = (n, unit) => (n == null ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n).toLocaleString('en-US')}${unit}`);

/** `?compare=` query for a run vs the manifest reference, in a metric. */
const compareQuery = (manifest, runId, metric = 'frames') =>
  `?compare=${runId},${manifest.reference_id}${metric === 'vi' ? '&metric=vi' : ''}`;

/** Live 2D matrix (US, JP) × (Input Frames, Real-N64 VIs) from runs_manifest.json. */
function LiveMatrix({ manifest, onRun }) {
  const ref = getRun(manifest, manifest.reference_id);
  const cell = (rom, metric) => getRun(manifest, resolveRunId(manifest, manifest.matrix?.[rom]?.[metric]));
  const dl = (run) => (
    <span className="matrix-dl small">
      {run.file && (
        <a href={`${BASE}replays/${run.file}`} download={run.file.split('/').pop()} title="Canonical Mupen64-rr / TASVideos .m64">
          ⬇ .m64
        </a>
      )}
      {run.file_mupen64plus && (
        <a href={`${BASE}replays/${run.file_mupen64plus}`} download={run.file_mupen64plus.split('/').pop()} title="Mupen64Plus (+1f neutral boot poll) .m64">
          ⬇ +1f
        </a>
      )}
    </span>
  );
  return (
    <section className="live-matrix" aria-label="Live 120-star matrix" data-testid="live-matrix">
      <div className="tl-head">
        <h2>Live 120★ Matrix</h2>
        <span className="muted small">Generated {manifest.generated_at}</span>
      </div>
      {ref && (
        <p className="small matrix-ref">
          Reference:{' '}
          <a href={manifest.reference?.url || '#'} target="_blank" rel="noreferrer">
            <b>{manifest.reference?.name || ref.short}</b>
          </a>{' '}
          · <span className="mono">{fmtN(ref.frames)}f</span> · <span className="mono">{fmtN(ref.vis)} VIs</span>{' '}
          {ref.file && (
            <button className="link" onClick={() => onRun(ref)}>
              ▶ Watch
            </button>
          )}
        </p>
      )}
      <table className="matrix-table">
        <thead>
          <tr>
            <th>ROM</th>
            <th>Input Frames (vs Ref)</th>
            <th>Real-N64 VIs (vs Ref)</th>
          </tr>
        </thead>
        <tbody>
          {['us', 'jp'].map((rom) => (
            <tr key={rom}>
              <th scope="row">{VERSION_LABEL[rom]}</th>
              {['frames', 'vi'].map((metric) => {
                const run = cell(rom, metric);
                if (!run) return <td key={metric}>—</td>;
                const val = metric === 'frames' ? `${fmtN(run.frames)}f` : `${fmtN(run.vis)} VIs`;
                const d = ref ? (metric === 'frames' ? run.frames - ref.frames : run.vis != null && ref.vis != null ? run.vis - ref.vis : null) : null;
                const unit = metric === 'frames' ? 'f' : ' VIs';
                return (
                  <td key={metric} data-testid={`matrix-${rom}-${metric}`}>
                    <div className="matrix-val mono">
                      <b>{val}</b>{' '}
                      <span className={d < 0 ? 'pos-fast' : d > 0 ? 'pos-slow' : 'muted'}>
                        ({signed(d, unit)}
                        {metric === 'vi' && d != null ? ` / ${d < 0 ? '−' : d > 0 ? '+' : '±'}${(Math.abs(d) / 60).toFixed(2)}s` : ''})
                      </span>
                    </div>
                    <div className="small muted">{run.short}</div>
                    <div className="matrix-actions">
                      <button className="play-btn" onClick={() => onRun(run)} disabled={!run.file} data-testid={`matrix-watch-${rom}-${metric}`}>
                        ▶ Watch
                      </button>
                      <a className="play-btn cell-btn" href={`${BASE}${compareQuery(manifest, run.id, metric)}`} data-testid={`matrix-compare-${rom}-${metric}`}>
                        ◫ vs Ref
                      </a>
                      {dl(run)}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Start screen: open a file, pick a bundled example, or load from a URL. */
export default function ReplayPicker({ onFile, onUrl, onTree, onOss, onOss2, onGates, onRoutes, onAr, onEvo, onDelta, onRun, error }) {
  const [examples, setExamples] = useState([]);
  const [manifest, setManifest] = useState(null);
  useEffect(() => {
    fetchRunsManifest(BASE).then(setManifest, () => setManifest(null));
  }, []);
  const compareHrefFor = (ex) => {
    const run = ex.file ? runForFile(manifest, ex.file) : null;
    if (!run || run.id === manifest.reference_id) return null;
    return compareQuery(manifest, run.id, run.roles?.includes('frames') ? 'frames' : 'vi');
  };
  const [url, setUrl] = useState('');
  const [prefs, setPrefs] = useState(loadPrefs);
  const toggle = (k) =>
    setPrefs((p) => {
      const next = { ...p, [k]: !p[k] };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        // Preferences just won't persist.
      }
      return next;
    });
  const shown = prefs.importantOnly ? examples.filter((e) => e.important) : examples;
  const hasImportant = examples.some((e) => e.important);

  useEffect(() => {
    fetch(`${BASE}replays/index.json`)
      .then((r) => (r.ok ? r.json() : []))
      .then(setExamples)
      .catch(() => setExamples([]));
  }, []);

  return (
    <div className="center-screen">
      <div className="card wide">
        <div className="tl-head">
          <h1>Load a replay</h1>
          <div className="tl-links">
          {onDelta && <ModeSwitch mode="watch" onCompare={onDelta} />}
          {onTree && (
            <button className="toggle" onClick={onTree} title="The Objective-RRT search trees, live">
              Search trees ▸
            </button>
          )}
          {onOss && (
            <button className="toggle" onClick={onOss} title="The objective-scattershot cells, live">
              Scattershots ▸
            </button>
          )}
          {onOss2 && (
            <button
              className="toggle"
              onClick={onOss2}
              title="Venturi Interactive Atlas Explorer & 3D Route Map: 120-star JP trajectory, Lenses, time-colored disjoint routes, and first-entry jumps"
              data-testid="open-venturi-btn"
            >
              Venturi Atlas ▸
            </button>
          )}
          {onGates && (
            <button
              className="toggle"
              onClick={onGates}
              title="US 7310M & JP 120★ Routes & Gates inside the 3D Route Viewer: RNG/GT precision, 3D divergence pins, and 0f manip spots"
              data-testid="open-gates-btn"
            >
              🧭 Routes &amp; Gates ▸
            </button>
          )}
          {onRoutes && (
            <button className="toggle" onClick={onRoutes} title="objective-rrt-v2's landmark-route (legs) runs">
              Routes ▸
            </button>
          )}
          {onAr && (
            <button className="toggle" onClick={onAr} title="objective-rrt-v2's agent route sessions (ar), live">
              Agent routes ▸
            </button>
          )}
          {onEvo && (
            <button className="toggle" onClick={onEvo} title="Interactive 3D SM64 model evolution & live click-to-sample scattershot">
              Model evolution ▸
            </button>
          )}
          </div>
        </div>
        <DropZone accept=".m64" onFile={onFile} label="Drop an .m64 here or click to choose" />
        <p className="muted small">
          Raw input files (4 bytes per frame, as written by sm64-AI-binds and sm64-twin) and Mupen64 .m64
          files (with the 0x400-byte header) are both detected automatically.
        </p>
        <RomStatus />
        {manifest && onRun && <LiveMatrix manifest={manifest} onRun={onRun} />}

        <h2>From a URL</h2>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) onUrl(url.trim(), 0);
          }}
        >
          <input
            className="grow"
            type="url"
            placeholder="https://…/replay.m64"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button type="submit">Load</button>
        </form>
        {examples.length > 0 && (
          <>
            <div className="tl-head">
              <h2>Examples</h2>
              <div className="tl-controls" role="group" aria-label="Timeline options">
                <button
                  id="tl-order"
                  className="toggle"
                  aria-pressed={prefs.newestFirst}
                  onClick={() => toggle('newestFirst')}
                >
                  {prefs.newestFirst ? '↓ Newest first' : '↓ Oldest first'}
                </button>
                {hasImportant && (
                  <button
                    id="tl-important"
                    className="toggle"
                    aria-pressed={prefs.importantOnly}
                    onClick={() => toggle('importantOnly')}
                  >
                    ★ Important only
                  </button>
                )}
              </div>
            </div>
            <ol className="tl">
              {groupByDay(shown, prefs.newestFirst).map(([day, items]) => (
                <li key={day} className="tl-day">
                  <h3 className="tl-date">
                    <time dateTime={day}>{formatDay(day)}</time>
                  </h3>
                  <ol className="tl-items">
                    {items.map((ex, i) => (
                      <li key={ex.file ?? `${day}-${i}`} className="tl-item">
                        <span
                          className={`tl-dot${ex.file ? '' : ' tl-dot-result'}${ex.important ? ' tl-dot-important' : ''}`}
                          aria-hidden="true"
                        />
                        <TimelineEntry ex={ex} onUrl={onUrl} compareHref={manifest ? compareHrefFor(ex) : null} />
                      </li>
                    ))}
                  </ol>
                </li>
              ))}
            </ol>
          </>
        )}

        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}
