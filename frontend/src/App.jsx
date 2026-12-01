import { useCallback, useEffect, useRef, useState } from 'react';
import RomGate, { RomDialog } from './components/RomGate';
import { useRoms } from './lib/romContext';
import ReplayPicker from './components/ReplayPicker';
import VersionSwitch from './components/VersionSwitch';
import { Player, Viewer, parseReplay } from 'sm64-binds-frontend/replay';
import TreeView from './components/TreeView';
import OssView from './oss/OssView';
import RoutesView from './routes/RoutesView';
import { savePending, takePending } from './lib/pending';
import { regionsFor } from './lib/regions';
import { VERSION_LABEL, VERSION_NAME, activateVersion, lastVersion } from './lib/roms';
import { chooseVersion } from './lib/version';

async function makeReplay(name, buffer, source) {
  const { pads, header } = parseReplay(buffer);
  if (pads.length === 0) throw new Error(`${name} has no input frames.`);
  return { name, buffer, source, pads, header, regions: await regionsFor(source, pads.length) };
}

function setQuery(params) {
  const url = new URL(window.location.href);
  url.search = '';
  // An empty ?tree= or ?oss= still opens that view (its run list).
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && (v !== '' || k === 'tree' || k === 'oss' || k === 'routes')) url.searchParams.set(k, v);
  window.history.replaceState(null, '', url);
}

// The tree view's state from the URL, and back.
const treeParams = (q) => ({ run: q.get('tree') || undefined, zone: q.get('zone') ?? undefined, node: q.get('node') ?? undefined, static: q.get('static') ?? undefined });
const treeUrl = (s) => ({ tree: s.run ?? '', zone: s.zone, node: s.node ?? undefined, static: s.static });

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
  // ?routes[=run]&leg= shows objective-rrt-v2's landmark-route runs (back=routes).
  const [routes, setRoutes] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return q.has('routes') && !q.get('m64') ? { run: q.get('routes'), leg: q.get('leg') ?? undefined } : null;
  });
  const [backTo, setBackTo] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('back') === 'tree') return { back: 'tree', ...treeUrl(treeParams(q)) };
    if (q.get('back') === 'routes') return { back: 'routes', routes: q.get('routes') ?? '', leg: q.get('leg') ?? undefined };
    if (q.get('back') === 'oss') return { back: 'oss', oss: q.get('oss') ?? '', q: q.get('q') ?? undefined, zone: q.get('zone') ?? undefined, node: q.get('node') ?? undefined };
    return null;
  });

  // The game version (US / JP) the replay plays on: the package's current ROM
  // is switched to it before the viewer mounts (see lib/roms.js).
  const { stored } = useRoms();
  const [version, setVersion] = useState(null);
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

  const loadUrl = useCallback(async (url, start0 = 0, title, from, asked) => {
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
      setQuery({ m64: url, start: start0 || undefined, version: got.wanted ?? got.version, ...back });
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
        if (q.get('m64')) await loadUrl(q.get('m64'), Number(q.get('start')) || 0, undefined, undefined, q.get('version'));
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
  const makePlayer = useCallback((rep, onChange) => {
    const p = new Player(rep.pads, onChange);
    const attach = p.attach.bind(p);
    p.attach = async (container) => {
      await attach(container);
      const got = p.get_version();
      if (got) await checkVersion.current(got);
    };
    return (player.current = p);
  }, []);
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

  const openRoutes = () => {
    setQuery({ routes: '' });
    setRoutes({ run: '' });
  };

  if (preparing)
    return (
      <div className="center-screen">
        <div className="spinner" />
        <p className="muted">Preparing the game ({VERSION_NAME[preparing]})…</p>
      </div>
    );
  if (booting) return null;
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
  if (!replay) return <ReplayPicker onFile={loadFile} onUrl={loadUrl} onTree={openTree} onOss={openOss} onRoutes={openRoutes} error={error} />;
  return (
    <>
      <Viewer
        replay={replay}
        initial={initial}
        onRewind={rewind}
        onClose={close}
        backLabel={backTo ? ({ oss: '← Cells', routes: '← Route' }[backTo.back] ?? '← Tree') : '← Replays'}
        makePlayer={makePlayer}
        topbarExtra={(view) => (
          <>
            <VersionSwitch running={(view && player.current?.get_version()) || version} stored={stored} onPick={swap} />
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
  return (
    <RomGate>
      <Main />
    </RomGate>
  );
}
