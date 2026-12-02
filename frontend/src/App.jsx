import { useCallback, useEffect, useRef, useState } from 'react';
import RomGate from './components/RomGate';
import ReplayPicker from './components/ReplayPicker';
import { Viewer, parseReplay } from 'sm64-binds-frontend/replay';
import TreeView from './components/TreeView';
import OssView from './oss/OssView';
import Oss2View from './oss2/Oss2View';
import RoutesView from './routes/RoutesView';
import ArView from './ar/ArView';
import EvoView from './evo/EvoView';
import { savePending, takePending } from './lib/pending';
import { regionsFor } from './lib/regions';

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
    if (v !== undefined && v !== null && (v !== '' || k === 'tree' || k === 'oss' || k === 'oss2' || k === 'routes' || k === 'ar' || k === 'evo')) url.searchParams.set(k, v);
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
  // ?oss2[=run]&page=explorer&level=L&area=A&facet=ID shows the OSS2 Atlas-Directive Live Visualizer.
  const [oss2, setOss2] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    return q.has('oss2') && !q.get('m64')
      ? {
          run: q.get('oss2') && q.get('oss2') !== '1' ? q.get('oss2') : '',
          page: q.get('page') ?? undefined,
          level: q.get('level') ?? undefined,
          area: q.get('area') ?? undefined,
          facet: q.get('facet') ?? undefined,
        }
      : null;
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
    if (q.get('back') === 'oss2') return { back: 'oss2', oss2: q.get('oss2') || '1', page: q.get('page') ?? undefined, level: q.get('level') ?? undefined, area: q.get('area') ?? undefined, facet: q.get('facet') ?? undefined };
    return null;
  });

  const loadUrl = useCallback(async (url, start = 0, title, from) => {
    setError(null);
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const name = title ?? decodeURIComponent(url.split('/').pop() || 'replay.m64');
      const rep = await makeReplay(name, await r.arrayBuffer(), url);
      const back = from ?? backTo;
      setQuery({ m64: url, start: start || undefined, ...back });
      if (from) setBackTo(from);
      setInitial({ frame: start, speed: 1, playing: true });
      setReplay(rep);
    } catch (e) {
      setError(`Couldn't load ${url}: ${e.message ?? e}`);
    }
  }, [backTo]);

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
          setReplay(await makeReplay(pending.name, pending.buffer, pending.source));
          if (pending.backTo) setBackTo(pending.backTo);
          setInitial({ frame: pending.frame, speed: pending.speed, playing: pending.playing, exportJob: pending.exportJob });
        } catch (e) {
          setError(String(e.message ?? e));
        }
      } else {
        const q = new URLSearchParams(window.location.search);
        if (q.get('m64')) await loadUrl(q.get('m64'), Number(q.get('start')) || 0, q.get('title') || undefined);
      }
      setBooting(false);
    })();
  }, [loadUrl]);

  const loadFile = async (file) => {
    setError(null);
    try {
      const rep = await makeReplay(file.name, await file.arrayBuffer(), null);
      setQuery({});
      setInitial({ frame: 0, speed: 1, playing: true });
      setReplay(rep);
    } catch (e) {
      setError(String(e.message ?? e));
    }
  };

  // Going backwards needs a fresh emulator: reload the page and fast-forward.
  // `exportJob` reopens the export dialog there (exporting from an earlier frame).
  const rewind = useCallback(
    async (frame, speed, playing, exportJob) => {
      await savePending({ name: replay.name, buffer: replay.buffer, source: replay.source, frame, speed, playing, exportJob, backTo });
      window.location.reload();
    },
    [replay, backTo],
  );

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
    setQuery({ oss2: '1' });
    setOss2({ run: '' });
  };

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
        onState={(s) => setQuery({ oss2: s.run || '1', page: s.page, level: s.level, area: s.area, facet: s.facet })}
        onPlay={({ url, start, title, state }) =>
          loadUrl(url, start, title, {
            back: 'oss2',
            oss2: state?.run || '1',
            page: state?.page,
            level: state?.level,
            area: state?.area,
            facet: state?.facet,
          })
        }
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
  if (!replay) return <ReplayPicker onFile={loadFile} onUrl={loadUrl} onTree={openTree} onOss={openOss} onOss2={openOss2} onRoutes={openRoutes} onAr={openAr} onEvo={openEvo} error={error} />;
  return (
    <Viewer
      replay={replay}
      initial={initial}
      onRewind={rewind}
      onClose={close}
      playerOptions={backTo?.back === 'evo' ? { headless: false } : undefined}
      backLabel={backTo ? ({ oss: '← Cells', oss2: '← Atlas', routes: '← Route', ar: '← Session', evo: '← Evolution' }[backTo.back] ?? '← Tree') : '← Replays'}
    />
  );
}

export default function App() {
  const q = new URLSearchParams(window.location.search);
  if (q.has('oss2') && !q.get('m64')) {
    return (
      <Oss2View
        state={{
          run: q.get('oss2') && q.get('oss2') !== '1' ? q.get('oss2') : '',
          page: q.get('page') ?? undefined,
          level: q.get('level') ?? undefined,
          area: q.get('area') ?? undefined,
          facet: q.get('facet') ?? undefined,
        }}
        onState={(s) => setQuery({ oss2: s.run || '1', page: s.page, level: s.level, area: s.area, facet: s.facet })}
        onPlay={({ url, start, title, state }) => {
          const dest = new URL(window.location.href);
          dest.search = '';
          dest.searchParams.set('m64', url);
          if (start > 0) dest.searchParams.set('start', String(start));
          if (title) dest.searchParams.set('title', title);
          dest.searchParams.set('back', 'oss2');
          dest.searchParams.set('oss2', state?.run || '1');
          if (state?.page) dest.searchParams.set('page', state.page);
          if (state?.level != null) dest.searchParams.set('level', String(state.level));
          if (state?.area != null) dest.searchParams.set('area', String(state.area));
          if (state?.facet != null) dest.searchParams.set('facet', String(state.facet));
          window.location.href = dest.toString();
        }}
        onBack={() => {
          setQuery({});
          window.location.reload();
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
