import { useCallback, useEffect, useRef, useState } from 'react';
import RomGate, { RomDialog } from './components/RomGate';
import { useRoms } from './lib/romContext';
import ReplayPicker from './components/ReplayPicker';
import VersionSwitch from './components/VersionSwitch';
import ObjectViewer from './components/ObjectViewer';
import { Player, Viewer, parseReplay, regionAt } from 'sm64-binds-frontend/replay';
import TreeView from './components/TreeView';
import OssView from './oss/OssView';
import Oss2View from './oss2/Oss2View';
import { buildVenturiQuery, readVenturiUrlState } from './oss2/venturiData';
import RoutesView from './routes/RoutesView';
import ArView from './ar/ArView';
import EvoView from './evo/EvoView';
import DeltaView from './delta/DeltaView';
import { deltaStateToQuery, fetchRunsManifest, getRun, readDeltaState, readRunLink, resolveRunId, runForFile } from './delta/deltaState';
import EmbedPlayer from './delta/EmbedPlayer';
import { savePending, takePending } from './lib/pending';
import { regionsFor } from './lib/regions';
import { VERSION_LABEL, VERSION_NAME, activateVersion, lastVersion } from './lib/roms';
import { chooseVersion } from './lib/version';
import { enhancePlayer } from './lib/safePlayer';

async function makeReplay(name, buffer, source) {
  const { pads, header } = parseReplay(buffer);
  if (pads.length === 0) throw new Error(`${name} has no input frames.`);
  return { name, buffer, source, pads, header, regions: await regionsFor(source, pads.length) };
}

function setQuery(params, { push = false } = {}) {
  const url = new URL(window.location.href);
  url.search = '';
  // An empty ?tree= or ?oss= still opens that view (its run list).
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && (v !== '' || k === 'tree' || k === 'oss' || k === 'oss2' || k === 'venturi' || k === 'routes' || k === 'ar' || k === 'evo' || k === 'delta' || k === 'compare')) url.searchParams.set(k, v);
  // Keep `?compare=<left>,<right>` readable (URLSearchParams escapes the comma).
  const search = url.search.replace(/%2C/gi, ',').replace(/%3A/gi, ':');
  if (search === window.location.search) return;
  const dest = `${url.pathname}${search}${url.hash}`;
  if (push) window.history.pushState(null, '', dest);
  else window.history.replaceState(null, '', dest);
}

// The tree view's state from the URL, and back.
const treeParams = (q) => ({ run: q.get('tree') || undefined, zone: q.get('zone') ?? undefined, node: q.get('node') ?? undefined, static: q.get('static') ?? undefined });
const treeUrl = (s) => ({ tree: s.run ?? '', zone: s.zone, node: s.node ?? undefined, static: s.static });
const BASE_URL = import.meta.env.BASE_URL.replace(/\/?$/, '/');

/** `?compare=` link for a run against the manifest reference (or, for the reference itself, vs the US Frames WR). */
function compareLinkFor(manifest, run) {
  if (!manifest || !run) return null;
  const ref = manifest.reference_id;
  const other = run.id === ref ? resolveRunId(manifest, manifest.matrix?.us?.frames) : ref;
  if (!other || other === run.id) return null;
  const metric = run.roles?.includes('vi') && !run.roles?.includes('frames') ? 'vi' : 'frames';
  return { href: `${BASE_URL}?compare=${run.id},${other}${metric === 'vi' ? '&metric=vi' : ''}`, label: run.id === ref ? 'Compare vs US WR' : 'Compare vs Ref' };
}

function Main() {
  const [replay, setReplay] = useState(null);
  const [initial, setInitial] = useState(null);
  const [error, setError] = useState(null);
  const [booting, setBooting] = useState(true);
  // ?tree[=run]&zone=&node= shows the search-tree view and ?oss[=run]&q= the
  // objective-scattershot cells; a replay opened from one carries `back=tree`
  // or `back=oss` and its params (`backTo`), so its back button returns there.
  const [tree, setTree] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return q.has('tree') && !q.get('m64') ? treeParams(q) : null;
  });
  const [oss, setOss] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return q.has('oss') && !q.get('m64') ? { run: q.get('oss'), q: q.get('q') ?? '', zone: q.get('zone') ?? undefined, node: q.get('node') ?? undefined } : null;
  });
  // ?venturi[=run] (or alias ?oss2[=run]) shows the Venturi Interactive Atlas Explorer.
  const [oss2, setOss2] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return (q.has('venturi') || q.has('oss2')) && !q.get('m64') ? readVenturiUrlState(q) : null;
  });
  // ?routes[=run]&leg= shows objective-rrt-v2's landmark-route runs (back=routes).
  const [routes, setRoutes] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return q.has('routes') && !q.get('m64') ? { run: q.get('routes'), leg: q.get('leg') ?? undefined } : null;
  });
  // ?ar[=session] shows the agent route sessions (`ar`), live (back=ar).
  const [ar, setAr] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return q.has('ar') && !q.get('m64') ? { session: q.get('ar') ?? '' } : null;
  });
  // ?evo[=task]&sid= shows interactive 3D SM64 model evolution & live scattershot sampling (back=evo).
  const [evo, setEvo] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return q.has('evo') && !q.get('m64') ? { task: q.get('evo') ?? '', sid: q.get('sid') || undefined } : null;
  });
  const [backTo, setBackTo] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('back') === 'tree') return { back: 'tree', ...treeUrl(treeParams(q)) };
    if (q.get('back') === 'ar') return { back: 'ar', ar: q.get('ar') ?? '' };
    if (q.get('back') === 'evo') return { back: 'evo', evo: q.get('evo') ?? '', sid: q.get('sid') || undefined };
    if (q.get('back') === 'routes') return { back: 'routes', routes: q.get('routes') ?? '', leg: q.get('leg') ?? undefined };
    if (q.get('back') === 'oss') return { back: 'oss', oss: q.get('oss') ?? '', q: q.get('q') ?? undefined, zone: q.get('zone') ?? undefined, node: q.get('node') ?? undefined };
    if (q.get('back') === 'oss2' || q.get('back') === 'venturi') {
      const vs = readVenturiUrlState(q);
      return { back: q.get('back'), ...buildVenturiQuery(vs, q.get('back') === 'oss2' ? 'oss2' : 'venturi') };
    }
    if (q.get('back') === 'delta') return { back: 'delta', ...deltaStateToQuery(readDeltaState(q)) };
    return null;
  });

  // The game version (US / JP) the replay plays on: the package's current ROM
  // is switched to it before the viewer mounts (see lib/roms.js).
  const { stored } = useRoms();
  const [version, setVersion] = useState(null);
  // Create a clean download URL for the active replay's .m64 (works for both URL replays & dropped files)
  const [blobM64Url, setBlobM64Url] = useState(null);
  useEffect(() => {
    if (!replay?.buffer || replay.source) {
      setBlobM64Url(null);
      return;
    }
    const u = URL.createObjectURL(new Blob([replay.buffer], { type: 'application/octet-stream' }));
    setBlobM64Url(u);
    return () => URL.revokeObjectURL(u);
  }, [replay]);
  const m64DownloadHref = replay?.source || blobM64Url || null;
  // Published runs (runs_manifest.json): +1f Mupen64Plus twin downloads and "Compare vs …" links.
  const [manifest, setManifest] = useState(null);
  useEffect(() => {
    fetchRunsManifest(BASE_URL).then(setManifest, () => setManifest(null));
  }, []);
  const currentRun = runForFile(manifest, replay?.source);
  const compareLink = compareLinkFor(manifest, currentRun);
  // Not in the manifest (e.g. an older timeline WR): offer a `-mupen64plus.m64` sibling if one is hosted.
  const [siblingTwin, setSiblingTwin] = useState(null);
  useEffect(() => {
    setSiblingTwin(null);
    const src = replay?.source;
    if (!src || currentRun || !/\.m64$/i.test(src) || /-mupen64plus\.m64$/i.test(src)) return undefined;
    let cancelled = false;
    const twin = src.replace(/\.m64$/i, '-mupen64plus.m64');
    fetch(twin, { method: 'HEAD' })
      .then((r) => {
        if (!cancelled && r.ok && !/html/.test(r.headers.get('content-type') ?? '')) setSiblingTwin(twin);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [replay?.source, currentRun]);
  const m64DownloadName = (() => {
    const raw = (replay?.source ? decodeURIComponent(replay.source.split('/').pop() || '') : replay?.name || 'replay.m64').trim();
    return /\.m64$/i.test(raw) ? raw : `${raw.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'replay'}.m64`;
  })();
  const mupenPlusHref = currentRun?.file_mupen64plus ? `${BASE_URL}replays/${currentRun.file_mupen64plus}` : siblingTwin;
  const mupenPlusName = mupenPlusHref ? decodeURIComponent(mupenPlusHref.split('/').pop() || 'replay-mupen64plus.m64') : null;
  // The version the link or the file names (null: none), when it may differ
  // from `version` because its ROM isn't stored: the player says so.
  const [wanted, setWanted] = useState(null);
  const [preparing, setPreparing] = useState(null); // the version being switched to
  const start = useCallback(
    async (rep, init, asked, wantedBefore) => {
      const choice = chooseVersion({ asked, buffer: rep.buffer, source: rep.source, here: window.location.href, stored, last: lastVersion() });
      const v = choice.version;
      const want = choice.wanted && choice.wanted !== v ? choice.wanted : (wantedBefore ?? choice.wanted);
      setWanted(want);
      setPreparing(v);
      try {
        await activateVersion(v);
      } finally {
        setPreparing(null);
      }
      setVersion(v);
      setInitial(init);
      setReplay(rep);
      return { version: v, wanted: want };
    },
    [stored],
  );

  const loadUrl = useCallback(async (url, start0 = 0, title, from, asked, land0, runId) => {
    setError(null);
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const name = title ?? decodeURIComponent(url.split('/').pop() || 'replay.m64');
      const rep = await makeReplay(name, await r.arrayBuffer(), url);
      const back = from ?? backTo;
      if (from) setBackTo(from);
      const got = await start(rep, { frame: start0, speed: 1, playing: true }, asked);
      // The link keeps the version it asked for (or the file names), not a fallback.
      setQuery({
        // A published run keeps its clean `?run=<id>` deep link.
        ...(runId ? { run: runId } : { m64: url }),
        start: start0 || undefined,
        land: land0 > 0 ? land0 : undefined,
        obj: new URLSearchParams(window.location.search).get('obj')?.trim(),
        title: runId ? undefined : title || undefined,
        version: runId ? undefined : (got.wanted ?? got.version),
        ...back,
      });
    } catch (e) {
      setError(`Couldn't load ${url}: ${e.message ?? e}`);
    }
  }, [backTo, start]);

  // A pending rewind (page reloaded on purpose) or ?m64=<url>&start=<frame>,
  // once: loadUrl changes when a replay sets backTo, which mustn't reload it.
  const booted = useRef(false);
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    (async () => {
      const pending = await takePending();
      if (pending) {
        try {
          const rep = await makeReplay(pending.name, pending.buffer, pending.source);
          if (pending.backTo) setBackTo(pending.backTo);
          await start(rep, { frame: pending.frame, speed: pending.speed, playing: pending.playing, exportJob: pending.exportJob }, pending.version, pending.wanted);
        } catch (e) {
          setError(String(e.message ?? e));
        }
      } else {
        const q = new URLSearchParams(window.location.search);
        const landParam = q.get('land');
        const runLink = readRunLink(q);
        if (runLink && !q.get('m64')) {
          try {
            const m = await fetchRunsManifest(BASE_URL);
            const run = getRun(m, resolveRunId(m, runLink.runId));
            if (!run?.file) throw new Error(`unknown run "${runLink.runId}"`);
            await loadUrl(`${BASE_URL}replays/${run.file}`, runLink.start, run.label, undefined, run.rom, landParam != null ? Number(landParam) : undefined, run.id);
          } catch (e) {
            setError(`Couldn't open ?run=${runLink.runId}: ${e.message ?? e}`);
          }
        } else if (q.get('m64')) {
          await loadUrl(
            q.get('m64'),
            Number(q.get('start')) || 0,
            q.get('title') || undefined,
            undefined,
            q.get('version'),
            landParam != null ? Number(landParam) : undefined,
          );
        }
      }
      setBooting(false);
    })();
  }, [loadUrl, start]);

  const loadFile = async (file) => {
    setError(null);
    try {
      const rep = await makeReplay(file.name, await file.arrayBuffer(), null);
      setQuery({});
      await start(rep, { frame: 0, speed: 1, playing: true });
    } catch (e) {
      setError(String(e.message ?? e));
    }
  };

  // Going backwards needs a fresh emulator: reload the page and fast-forward.
  // `exportJob` reopens the export dialog there (exporting from an earlier frame).
  const rewind = useCallback(
    async (frame, speed, playing, exportJob, toVersion = version) => {
      // A switch to another version is what the user wants from now on.
      const want = toVersion === version ? wanted : null;
      await savePending({ name: replay.name, buffer: replay.buffer, source: replay.source, frame, speed, playing, exportJob, backTo, version: toVersion, wanted: want });
      window.location.reload();
    },
    [replay, backTo, version, wanted],
  );

  // Switching version reloads too (a fresh emulator on the other game build),
  // seeking back to the same frame. A version without a ROM asks for it first.
  const player = useRef(null);
  const [askRom, setAskRom] = useState(null);
  const swap = useCallback(
    (v) => {
      if (!stored.includes(v)) {
        player.current?.pause?.();
        setAskRom(v);
        return;
      }
      const p = player.current;
      if (replay.source) {
        const url = new URL(window.location.href);
        url.searchParams.set('version', v);
        window.history.replaceState(null, '', url);
      }
      rewind(p?.frame ?? 0, p?.speed ?? 1, p?.playing ?? false, undefined, v);
    },
    [stored, replay, rewind],
  );
  // Another tab can switch the package's single current ROM between this
  // tab's activateVersion and the game's startup. If the game came up on the
  // other version, make ours current again and reload (once per tab session).
  const checkVersion = useRef(null);
  checkVersion.current = async (got) => {
    if (!version) return;
    if (got === version) {
      try {
        sessionStorage.removeItem('sm64-viewer:reactivated');
      } catch {
        // Nothing to clear.
      }
      return;
    }
    let retried = false;
    try {
      retried = sessionStorage.getItem('sm64-viewer:reactivated') === version;
      sessionStorage.setItem('sm64-viewer:reactivated', version);
    } catch {
      retried = true;
    }
    if (retried) {
      setError(`The game started on ${VERSION_NAME[got]}, not ${VERSION_NAME[version]} (another tab switched it?). Reload to try again.`);
      return;
    }
    await activateVersion(version);
    const p = player.current;
    rewind(p?.frame || initial?.frame || 0, p?.speed ?? 1, initial?.playing ?? false, undefined, version);
  };
  const makePlayer = useCallback(
    (rep, onChange) => {
      const p = new Player(rep.pads, onChange, backTo?.back === 'evo' ? { headless: false } : undefined);
      const safe = enhancePlayer(p, { checkpointEvery: 120, rawMaxSpan: 3500 });
      const landParam = new URLSearchParams(window.location.search).get('land');
      if (landParam != null) safe.setSafeLand(Number(landParam));
      const attach = p.attach.bind(p);
      p.attach = async (container) => {
        await attach(container);
        const got = p.get_version();
        if (got) await checkVersion.current(got);
      };
      return (player.current = p);
    },
    [backTo?.back],
  );
  if (import.meta.env.DEV) window.sm64viewer = { player, version };

  // Leaving a replay also reloads, so its emulator instance is released;
  // one opened from the tree or the cells goes back there.
  const close = () => {
    setQuery(backTo ? { ...backTo, back: undefined } : {});
    window.location.reload();
  };

  const openTree = () => {
    setQuery({ tree: '' });
    setTree({});
  };

  const openOss = () => {
    setQuery({ oss: '' });
    setOss({ run: '', q: '' });
  };

  const openOss2 = () => {
    setQuery({ venturi: '1' }, { push: true });
    setOss2({ rootKey: 'venturi', run: '' });
  };

  const openGates = () => {
    setQuery({ venturi: '1', panel: 'gates' }, { push: true });
    setOss2({ rootKey: 'venturi', run: '', panel: 'gates' });
  };

  // Sync top-level Venturi view when user presses browser Back/Forward between Picker <-> Venturi
  useEffect(() => {
    const onPop = () => {
      const q = new URLSearchParams(window.location.search);
      if ((q.has('venturi') || q.has('oss2')) && !q.get('m64')) {
        setOss2(readVenturiUrlState(q));
      } else if (!q.get('m64')) {
        setOss2(null);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const openRoutes = () => {
    setQuery({ routes: '' });
    setRoutes({ run: '' });
  };

  const openAr = () => {
    setQuery({ ar: '' });
    setAr({ session: '' });
  };

  const openEvo = () => {
    setQuery({ evo: '' });
    setEvo({ task: '' });
  };

  const openDelta = () => {
    const dest = new URL(window.location.href);
    dest.search = '?compare=';
    window.location.href = dest.toString();
  };

  const openRun = (run, start0 = 0) => loadUrl(`${BASE_URL}replays/${run.file}`, start0, run.label, undefined, run.rom, undefined, run.id);

  if (preparing)
    return (
      <div className="center-screen">
        <div className="spinner" />
        <p className="muted">Preparing the game ({VERSION_NAME[preparing]})…</p>
      </div>
    );
  if (booting) return null;
  if (evo && !replay)
    return (
      <EvoView
        state={evo}
        onState={(s) => {
          setEvo(s);
          setQuery({ evo: s.task ?? '', sid: s.sid || undefined });
        }}
        onPlay={({ url, start, title, state }) => loadUrl(url, start, title, { back: 'evo', evo: state?.task ?? '', sid: state?.sid || undefined })}
        onBack={() => {
          setQuery({});
          window.location.reload();
        }}
      />
    );
  if (ar && !replay)
    return (
      <ArView
        state={ar}
        onState={(s) => {
          setAr(s);
          setQuery({ ar: s.session ?? '' });
        }}
        onPlay={({ url, start, title, state }) => loadUrl(url, start, title, { back: 'ar', ar: state.session })}
        onBack={() => {
          setQuery({});
          window.location.reload();
        }}
      />
    );
  if (routes && !replay)
    return (
      <RoutesView
        state={routes}
        onState={(s) => {
          setRoutes(s);
          setQuery({ routes: s.run ?? '', leg: s.leg });
        }}
        onPlay={({ url, start, title, state }) => loadUrl(url, start, title, { back: 'routes', routes: state.run, leg: state.leg })}
        onBack={() => {
          setQuery({});
          window.location.reload();
        }}
      />
    );
  if (tree && !replay)
    return (
      <TreeView
        state={tree}
        onState={(s) => setQuery({ tree: s.run ?? '', zone: s.zone, node: s.node ?? undefined, static: tree.static })}
        onPlay={({ url, start, title, state }) => loadUrl(url, start, title, { back: 'tree', ...treeUrl({ ...state, static: tree.static }) })}
        onBack={() => {
          setQuery({});
          window.location.reload();
        }}
      />
    );
  if (oss2 && !replay)
    return (
      <Oss2View
        state={oss2}
        onState={(s, opts) => setQuery(buildVenturiQuery(s, oss2.rootKey), opts)}
        onPlay={({ url, start, land, version: ver, title, state }) =>
          loadUrl(
            url,
            start,
            title,
            {
              back: oss2.rootKey === 'oss2' ? 'oss2' : 'venturi',
              ...buildVenturiQuery(state || {}, oss2.rootKey),
            },
            ver,
            land,
          )
        }
        onBack={() => {
          setQuery({}, { push: true });
          setOss2(null);
        }}
      />
    );
  if (oss && !replay)
    return (
      <OssView
        state={oss}
        onState={(s) => setQuery({ oss: s.run ?? '', q: s.q, zone: s.zone, node: s.node })}
        onPlay={({ url, start, title, state }) => loadUrl(url, start, title, { back: 'oss', oss: state.run, q: state.q || undefined, zone: state.zone, node: state.node })}
        onBack={() => {
          setQuery({});
          window.location.reload();
        }}
      />
    );
  if (!replay) return <ReplayPicker onFile={loadFile} onUrl={loadUrl} onTree={openTree} onOss={openOss} onOss2={openOss2} onGates={openGates} onRoutes={openRoutes} onAr={openAr} onEvo={openEvo} onDelta={openDelta} onRun={openRun} error={error} />;
  return (
    <>
      <Viewer
        replay={replay}
        initial={initial}
        onRewind={rewind}
        onClose={close}
        playerOptions={backTo?.back === 'evo' ? { headless: false } : undefined}
        backLabel={backTo ? ({ oss: '← Cells', oss2: '← Venturi', venturi: '← Venturi', routes: '← Route', ar: '← Session', evo: '← Evolution', delta: '← Compare' }[backTo.back] ?? '← Tree') : '← Replays'}
        makePlayer={makePlayer}
        panelExtra={(view) => {
          const region = regionAt(replay.regions, view?.frame);
          return (
            <>
              <ObjectViewer player={player.current} view={view} shareable={!!replay.source} />
              {replay.regions.length > 0 && (
                <>
                  <h3>Regions</h3>
                  <ul className="events regions">
                    {replay.regions.map((r) => (
                      <li key={`${r.from}-${r.label}`} className={r === region ? 'current' : undefined}>
                        <button className="link" title={r.note} onClick={() => {
                          const p = player.current;
                          if (view && p && !p.seek(r.from)) rewind(r.from, p.speed, p.playing);
                        }}>
                          <span className="swatch" style={{ background: r.color }} />
                          <span className="mono">{r.from}</span> {r.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          );
        }}
        topbarExtra={(view) => (
          <>
            <VersionSwitch running={(view && player.current?.get_version()) || version} stored={stored} onPick={swap} />
            {m64DownloadHref && (
              <a
                className="download-m64-btn"
                href={m64DownloadHref}
                download={m64DownloadName}
                data-testid="download-m64-btn"
                title={`Download ${m64DownloadName}`}
              >
                ⬇ .m64
              </a>
            )}
            {mupenPlusHref && (
              <a
                className="download-m64-btn secondary"
                href={mupenPlusHref}
                download={mupenPlusName}
                data-testid="download-m64-mupen-btn"
                title="Download Mupen64Plus (+1f boot-poll) .m64"
              >
                ⬇ Mupen64Plus
              </a>
            )}
            {compareLink && (
              <a className="download-m64-btn secondary" href={compareLink.href} data-testid="compare-vs-btn" title="Open the universal side-by-side viewer">
                ◫ {compareLink.label}
              </a>
            )}
            {wanted && wanted !== version && (
              <span className="version-notice small" role="status">
                Made for {VERSION_LABEL[wanted]}, playing on {VERSION_LABEL[version]}.{' '}
                <button className="link" onClick={() => swap(wanted)}>
                  Add the {VERSION_LABEL[wanted]} ROM
                </button>
              </span>
            )}
            {error && <span className="error small">{error}</span>}
          </>
        )}
      />
      {askRom && (
        <RomDialog
          version={askRom}
          onCancel={() => setAskRom(null)}
          onDone={(v) => {
            setAskRom(null);
            const p = player.current;
            rewind(p?.frame ?? 0, p?.speed ?? 1, p?.playing ?? false, undefined, v);
          }}
        />
      )}
    </>
  );
}

export default function App() {
  const [routeSearch, setRouteSearch] = useState(() => window.location.search);
  useEffect(() => {
    const onPop = () => setRouteSearch(window.location.search);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const q = new URLSearchParams(routeSearch);
  if (q.get('embed') === '1') {
    return <EmbedPlayer />;
  }
  if ((q.has('delta') || q.has('compare')) && !q.get('m64') && !q.get('run')) {
    const base = import.meta.env.BASE_URL.replace(/\/?$/, '/');
    return (
      <DeltaView
        initialState={readDeltaState(q)}
        onStateChange={(s) => setQuery(deltaStateToQuery(s))}
        onOpenSolo={({ file, version, start, land, title, deltaState }) => {
          const deltaParams = deltaStateToQuery(deltaState);
          // Sync current history entry before navigating so browser Back also restores exact options.
          setQuery(deltaParams);
          const dest = new URL(window.location.href);
          dest.search = '';
          dest.searchParams.set('m64', `${base}replays/${file}`);
          if (version) dest.searchParams.set('version', version);
          if (start > 0) dest.searchParams.set('start', String(start));
          if (land != null && land > 0) dest.searchParams.set('land', String(land));
          if (title) dest.searchParams.set('title', title);
          dest.searchParams.set('back', 'delta');
          for (const [k, v] of Object.entries(deltaParams)) {
            if (v !== undefined && v !== null) dest.searchParams.set(k, String(v));
          }
          window.location.href = dest.toString();
        }}
        onBack={() => {
          setQuery({}, { push: true });
          setRouteSearch('');
        }}
      />
    );
  }
  if ((q.has('venturi') || q.has('oss2') || q.has('gates')) && !q.get('m64')) {
    const rootKey = q.has('oss2') ? 'oss2' : 'venturi';
    const initState = readVenturiUrlState(q);
    return (
      <Oss2View
        state={initState}
        onState={(s, opts) => setQuery(buildVenturiQuery(s, rootKey), opts)}
        onPlay={({ url, start, land, version: ver, title, state }) => {
          const vParams = buildVenturiQuery(state || {}, rootKey);
          setQuery(vParams);
          const dest = new URL(window.location.href);
          dest.search = '';
          dest.searchParams.set('m64', url);
          if (ver) dest.searchParams.set('version', ver);
          if (start > 0) dest.searchParams.set('start', String(start));
          if (land != null && land > 0) dest.searchParams.set('land', String(land));
          if (title) dest.searchParams.set('title', title);
          dest.searchParams.set('back', rootKey);
          for (const [k, v] of Object.entries(vParams)) {
            if (v !== undefined && v !== null) dest.searchParams.set(k, String(v));
          }
          window.location.href = dest.toString();
        }}
        onBack={() => {
          setQuery({}, { push: true });
          setRouteSearch('');
        }}
      />
    );
  }
  return (
    <RomGate>
      <Main />
    </RomGate>
  );
}
