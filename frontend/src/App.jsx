import { useCallback, useEffect, useRef, useState } from 'react';
import RomGate, { RomDialog } from './components/RomGate';
import { useRoms } from './lib/romContext';
import ReplayPicker from './components/ReplayPicker';
import VersionSwitch from './components/VersionSwitch';
import ObjectViewer from './components/ObjectViewer';
import VisualControls from './components/VisualControls';
import { createVisualControls } from './lib/freecam';
import { Player, Viewer, parseReplay, regionAt } from 'sm64-binds-frontend/replay';
import * as bindings from 'sm64-binds-frontend';
import { loadStateFile, playerState, resolveSnapshot, stateForMovie, stateFormat } from './lib/stateFile';
import { buildMupenM64 } from './lib/m64Export';
import { isLocalHost } from './oss2/staticApi';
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
import { VERSION_LABEL, VERSION_NAME, activateVersion, lastVersion, storedVersions } from './lib/roms';
import { chooseVersion, m64Version } from './lib/version';
import { enhancePlayer, fastForwardVisual } from './lib/safePlayer';
import { fetchBytes, fetchBytesWithHeaders } from './lib/fetchBytes';
import { dashboardClip, packedReplay, PACKED_FRAMES, parseStartFrame } from './lib/replayFrames';

function movieInputs(buffer) {
  return buffer.byteLength >= PACKED_FRAMES * 4 ? packedReplay(buffer) : parseReplay(buffer);
}

async function makeReplay(name, buffer, source) {
  const { pads, header } = movieInputs(buffer);
  if (pads.length === 0) throw new Error(`${name} has no input frames.`);
  return { name, buffer, source, pads, header, regions: source?.startsWith('/m64/') ? [] : await regionsFor(source, pads.length) };
}

function makeNeutralReplayBuffer(frames = 3600, rom = 'jp') {
  return buildMupenM64(new Uint8Array(frames * 4), { rom }).buffer;
}

let exportProbe;
function canExportMupen() {
  if (!location.hostname || !isLocalHost(location.hostname)) return Promise.resolve(false);
  return exportProbe ??= fetch('/api/mupen-export')
    .then(async response => response.ok && (await response.json()).available === true)
    .catch(() => false);
}

function downloadBytes(name, bytes) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

async function downloadMupenPair(buffer, rom, frame) {
  const response = await fetch(`/api/mupen-export?frame=${frame}&rom=${rom}&format=json`, {
    method: 'POST', body: buildMupenM64(buffer, { rom }).buffer,
  });
  if (!response.ok) throw new Error(`Mupen export failed (HTTP ${response.status})`);
  const pair = await response.json();
  if (pair.format !== 'mupen64-rr' || pair.frame !== frame || pair.rom !== rom || !pair.st_b64 || !pair.m64_b64) {
    throw new Error('Unexpected Mupen export response');
  }
  const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const state = decode(pair.st_b64);
  const movie = decode(pair.m64_b64);
  downloadBytes(pair.st_name, state);
  downloadBytes(pair.m64_name, movie);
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

// A tick can advance multiple frames before emitting the displayed state.
// Only the solo viewer records them, including muted steps during a seek.
class SoloPlayer extends Player {
  advance() {
    super.advance();
    this.visuals?.sampleTrail();
  }
}

function Main() {
  const [replay, setReplay] = useState(null);
  const [playerKey, setPlayerKey] = useState(0);
  const [stateRom, setStateRom] = useState(null);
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
  const [mupenAvailable, setMupenAvailable] = useState(false);
  const [exporting, setExporting] = useState(false);
  useEffect(() => {
    if (replay) canExportMupen().then(setMupenAvailable);
  }, [replay]);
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
    if (!src || src.startsWith('/m64/') || currentRun || !/\.m64$/i.test(src) || /-mupen64plus\.m64$/i.test(src)) return undefined;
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
    return /\.m64$/i.test(raw) ? raw : `${raw.replace(/\.st$/i, '').replace(/[^a-zA-Z0-9._-]+/g, '_') || 'replay'}.m64`;
  })();
  const base = m64DownloadName.replace(/\.m64$/i, '');
  const twin = currentRun?.file_mupen64plus ? `${BASE_URL}replays/${currentRun.file_mupen64plus}` : siblingTwin;
  const mupenPlusHref = twin && replay && m64Version(replay.buffer) === version ? twin : null;
  // The version the link or the file names (null: none), when it may differ
  // from `version` because its ROM isn't stored: the player says so.
  const [wanted, setWanted] = useState(null);
  const [preparing, setPreparing] = useState(null); // the version being switched to
  const initialStateRef = useRef(null);
  const start = useCallback(
    async (rep, init, asked, wantedBefore, available = stored) => {
      const required = init.snapshot?.gameVersion;
      if (required && !available.includes(required)) {
        setStateRom({ rep, init, version: required });
        return;
      }
      const choice = chooseVersion({ asked: required ?? asked, buffer: rep.buffer, source: rep.source, here: window.location.href, stored: available, last: lastVersion() });
      const v = choice.version;
      const want = choice.wanted && choice.wanted !== v ? choice.wanted : (wantedBefore ?? choice.wanted);
      setWanted(want);
      setPreparing(v);
      try {
        await activateVersion(v);
        initialStateRef.current = await resolveSnapshot(init.snapshot, bindings) ?? null;
      } finally {
        setPreparing(null);
      }
      setVersion(v);
      setInitial({ ...init, snapshot: undefined });
      setReplay(rep);
      // Viewer constructs its Player (and binds its pads) only on mount.
      setPlayerKey(key => key + 1);
      return { version: v, wanted: want };
    },
    [stored],
  );

  const stateInputRef = useRef(null);

  const loadUrl = useCallback(async (url, requestedStart = 0, title, from, asked, land0, runId, stateUrl) => {
    setError(null);
    try {
      let start0 = parseStartFrame(requestedStart);
      stateUrl = dashboardClip(url, start0, stateUrl).state;
      let stateSnap = null;
      if (stateUrl) {
        stateSnap = await fetchSnapshot(stateUrl, true);
        // Dashboard checkpoints belong to an absolute movie frame. A user
        // supplied .st is instead the origin of the input stream.
        if (stateSnap.frame == null && !stateUrl.startsWith('/api/st-for/')) start0 = 0;
      }
      let rep;
      if (url) {
        const name = title ?? decodeURIComponent(url.split('/').pop() || 'replay.m64');
        rep = await makeReplay(name, await fetchBytes(url), url);
        if (start0 > rep.pads.length) throw new Error('Start frame is outside this replay.');
      } else if (stateSnap) {
        const name = title ?? decodeURIComponent((stateUrl || 'savestate.st').split('/').pop() || 'savestate.st');
        rep = await makeReplay(name, makeNeutralReplayBuffer(Math.max(3600, start0 + 3600), asked || 'jp'), null);
      } else {
        throw new Error('No .m64 or valid portable savestate URL provided.');
      }
      const back = from ?? backTo;
      if (from) setBackTo(from);
      const snapshot = stateSnap ? { ...stateSnap, frame: start0, snapFrame: stateSnap.frame } : null;
      const got = await start(rep, { frame: start0, speed: 1, playing: !snapshot || start0 > 0, snapshot }, asked);
      if (!got) return;
      // The link keeps the version it asked for (or the file names), not a fallback.
      setQuery({
        // A published run keeps its clean `?run=<id>` deep link.
        ...(runId ? { run: runId } : url ? { m64: url } : {}),
        ...(stateUrl ? { state: stateUrl } : {}),
        start: start0 || undefined,
        land: land0 > 0 ? land0 : undefined,
        obj: new URLSearchParams(window.location.search).get('obj')?.trim(),
        title: runId ? undefined : title || undefined,
        version: runId ? undefined : (got.wanted ?? got.version),
        ...back,
      });
    } catch (e) {
      setError(`Couldn't load ${url || stateUrl}: ${e.message ?? e}`);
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
          await start(rep, { frame: pending.frame, speed: pending.speed, playing: pending.playing, exportJob: pending.exportJob, visuals: pending.visuals, snapshot: pending.snapshot }, pending.version, pending.wanted);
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
        } else if (q.get('m64') || q.get('state') || q.get('st')) {
          await loadUrl(
            q.get('m64') || null,
            q.get('start'),
            q.get('title') || undefined,
            undefined,
            q.get('version'),
            landParam != null ? Number(landParam) : undefined,
            undefined,
            q.get('state') || q.get('st') || undefined,
          );
        }
      }
      setBooting(false);
    })();
  }, [loadUrl, start]);

  const fileLoad = useRef(0);
  const loadFile = async (file) => {
    const id = ++fileLoad.current;
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      if (id !== fileLoad.current) return;
      const p = player.current;
      if (/\.(st|sm64state|state)$/i.test(file.name) || (!/\.m64$/i.test(file.name) && stateFormat(buf))) {
        p?.safe.cancelSeek();
        const snapshot = { ...await loadStateFile(buf, bindings, { deferNative: true }), frame: 0 };
        if (id !== fileLoad.current) return;
        const rom = snapshot.gameVersion ?? version ?? lastVersion() ?? stored[0];
        if (p?.readyForFiles && !p.dead && p.get_version() === rom) {
          const root = await resolveSnapshot(snapshot, bindings);
          if (id !== fileLoad.current || p.dead) return;
          p.safe.loadInitialState(playerState(root.bytes));
          initialStateRef.current = root;
          return;
        }
        const rep = replay ?? await makeReplay(file.name, makeNeutralReplayBuffer(3600, rom), null);
        setQuery({});
        await start(rep, { frame: 0, speed: 1, playing: false, snapshot }, rom);
        return;
      }
      const rep = await makeReplay(file.name, buf, null);
      if (id !== fileLoad.current) return;
      const snapshot = stateForMovie(buf, initialStateRef.current);
      p?.safe.cancelSeek();
      setQuery({});
      await start(rep, { frame: 0, speed: 1, playing: !snapshot, snapshot }, snapshot ? version : undefined);
    } catch (e) {
      if (id === fileLoad.current) setError(String(e.message ?? e));
    }
  };

  // The usual seek restores a checkpoint in place. A fallback reload for
  // the same replay and ROM also carries the independent camera pose.
  // `exportJob` reopens the export dialog there (exporting from an earlier frame).
  const rewind = useCallback(
    async (frame, speed, playing, exportJob, toVersion = version) => {
      // A switch to another version is what the user wants from now on.
      const want = toVersion === version ? wanted : null;
      await savePending({
        name: replay.name, buffer: replay.buffer, source: replay.source, frame, speed, playing, exportJob, backTo,
        version: toVersion, wanted: want,
        snapshot: toVersion === version ? initialStateRef.current : null,
        visuals: toVersion === version ? player.current?.visuals?.snapshot() : undefined,
      });
      window.location.reload();
    },
    [replay, backTo, version, wanted],
  );

  // Switching version reloads too (a fresh emulator on the other game build),
  // seeking back to the same frame. A version without a ROM asks for it first.
  const player = useRef(null);
  // Dashboard seek checkpoints accelerate a power-on movie; only a frame-zero
  // snapshot replaces its starting state.
  const movieRoot = () => initialStateRef.current?.frame === 0 ? initialStateRef.current : null;
  const downloadMovie = (mupen64Plus = false) => {
    const bytes = buildMupenM64(replay.buffer, { rom: version, startType: movieRoot() ? 1 : 2, mupen64Plus });
    downloadBytes(mupen64Plus ? `${base}-mupen64plus.m64` : m64DownloadName, bytes);
  };
  const downloadState = async () => {
    const p = player.current;
    if (!p?.engine || exporting) return;
    const frame = p.frame;
    const root = movieRoot();
    try {
      if (frame === 0 && root?.originalMupenBytes) {
        downloadBytes(`${base}.st`, root.originalMupenBytes);
        return;
      }
      const downloadPortable = () => {
        const state = p.engine.export_portable_state();
        const movie = buildMupenM64(replay.buffer, { rom: version, startType: 1, fromFrame: frame });
        downloadBytes(`${base}_f${frame}.portable.st`, state);
        downloadBytes(`${base}_f${frame}.m64`, movie);
      };
      if (!root && mupenAvailable) {
        setExporting(true);
        try {
          await downloadMupenPair(replay.buffer, version, frame);
        } catch (e) {
          // Never pair a later playback state with the originally requested inputs.
          if (p !== player.current || p.dead || p.frame !== frame || movieRoot()) throw e;
          downloadPortable();
          setError(`${e.message ?? e}. Downloaded a viewer-only SM64PORT state and matching movie instead.`);
        }
        return;
      }
      downloadPortable();
    } catch (e) {
      setError(`Could not export savestate here: ${e.message ?? e}`);
    } finally {
      setExporting(false);
    }
  };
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
      // Only the solo Viewer owns camera overrides. Sync on each emitted
      // state, including a paused seek that lands back on the same frame.
      let p;
      const onView = (view) => {
        p?.visuals?.syncZone(view?.state);
        onChange(view);
      };
      p = new SoloPlayer(rep.pads, onView, backTo?.back === 'evo' ? { headless: false } : undefined);
      // Server checkpoints always use the movie's recorded ROM.
      const movie = m64Version(rep.buffer) === version ? rep.source : null;
      const safe = p.safe = enhancePlayer(p, {
        checkpointEvery: 120,
        rawMaxSpan: 3500,
        movie,
        onStepError: (err, f) => setError(`Emulator stopped at frame ${f}: ${err?.message ?? err}`),
      });
      const landParam = new URLSearchParams(window.location.search).get('land');
      if (landParam != null) safe.setSafeLand(Number(landParam));
      const attach = p.attach.bind(p);
      p.attach = async (container) => {
        await attach(container);
        if (p.dead) return;
        p.visuals = createVisualControls(p, initial?.visuals);
        const got = p.get_version();
        if (got) await checkVersion.current(got);
        if (p.dead || (got && got !== version)) return;
        const stInit = initialStateRef.current;
        if (stInit?.bytes && p.engine) {
          try {
            const snapshot = playerState(stInit.bytes);
            const initFrame = stInit.frame || 0;
            if (!initFrame) {
              safe.loadInitialState(snapshot);
              p.readyForFiles = true;
              return;
            }
            const snapFrame =
              Number.isInteger(stInit.snapFrame) && stInit.snapFrame >= 0 && stInit.snapFrame <= initFrame
                ? stInit.snapFrame
                : initFrame;
            p.loadState(snapshot, snapFrame);
            if (snapFrame < initFrame) {
              // Start at this exact snapshot and sample each intervening step.
              // A normal seek() could select a different checkpoint or worker.
              p.seekTarget = initFrame;
              await p.runSeek();
              if (p.dead) return;
              if (p.lastStepError) throw p.lastStepError;
            }
            const rawInit = p.saveState();
            safe.setInitialState(rawInit || snapshot, initFrame);
          } catch (e) {
            initialStateRef.current = null;
            setError(`Instant savestate load failed (falling back to replay seek): ${e.message ?? e}`);
          }
        }
        p.readyForFiles = true;
        p.emit();
      };
      return (player.current = p);
    },
    [backTo?.back, version, initial?.visuals],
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
  const statePrompt = stateRom && (
    <RomDialog
      version={stateRom.version}
      onCancel={() => setStateRom(null)}
      onDone={v => {
        setStateRom(null);
        // RomGate's updated list arrives on the next render.
        start(stateRom.rep, stateRom.init, v, null, [...stored, v])
          .catch(e => setError(String(e.message ?? e)));
      }}
    />
  );
  if (statePrompt && !replay) return statePrompt;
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
        key={playerKey}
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
            {player.current?.visuals && <VisualControls controls={player.current.visuals} />}
            <button
              className="download-m64-btn secondary"
              type="button"
              disabled={exporting}
              title={movieRoot()?.originalMupenBytes && view?.frame === 0
                ? 'Download original Mupen .st. Use ⬇ .m64 for its matching savestate movie.'
                : !movieRoot() && mupenAvailable
                  ? 'Download Mupen64-rr .st and matching .m64 from this frame'
                  : 'Download portable SM64PORT .st (viewer only) and matching .m64 from this frame'}
              onClick={downloadState}
            >
              {exporting ? 'Exporting Mupen .st...' : '⬇ .st'}
            </button>
            <button
              className="download-m64-btn secondary"
              type="button"
              title="Load a savestate at frame 0 or open an .m64 movie"
              onClick={() => stateInputRef.current?.click()}
            >
              ⬆ .st / .m64
            </button>
            <input
              ref={stateInputRef}
              type="file"
              accept=".st,.sm64state,.state,.bin,.m64"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) loadFile(f);
              }}
            />
            <button
              type="button"
              className="download-m64-btn"
              onClick={() => downloadMovie()}
              data-testid="download-m64-btn"
              title={`Download Mupen64-rr v3 ${movieRoot() ? 'savestate' : 'power-on'} movie: ${m64DownloadName}`}
            >
              ⬇ .m64
            </button>
            {!movieRoot() && (mupenPlusHref ? (
              <a
                className="download-m64-btn secondary"
                href={mupenPlusHref}
                download
                data-testid="download-m64-mupen-btn"
                title="Download Mupen64Plus (+1f boot-poll) .m64"
              >
                ⬇ Mupen64Plus
              </a>
            ) : (
              <button
                type="button"
                className="download-m64-btn secondary"
                onClick={() => downloadMovie(true)}
                data-testid="download-m64-mupen-btn"
                title="Download Mupen64Plus (+1f boot-poll) .m64"
              >
                ⬇ Mupen64Plus
              </button>
            ))}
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
      {statePrompt}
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

// SDL can start with an already-running Web Audio context. Disconnect its
// output once and prevent gesture-driven resume on this tile's context only.
function silenceSdlAudio(engine) {
  const sdl = engine.game?.SDL2 ?? engine.module?.SDL ?? window.SDL;
  const ctx = sdl?.audioContext;
  if (!ctx) return;
  sdl.audio?.scriptProcessorNode?.disconnect();
  if (sdl.audio?.silenceTimer != null) clearInterval(sdl.audio.silenceTimer);
  ctx.resume = () => Promise.resolve();
  ctx.suspend().catch(() => {}); // The iframe might already be closing.
}

// A looping tile needs only its starting snapshot. Avoid a trail, background
// seek worker and framebuffer copies for every simultaneously visible game.
class TilePlayer extends Player {
  setAudio() {
    // Player.tick normally enables audio again at 1x.
    super.setAudio(false);
  }
  loadState(state, frame) {
    super.loadState(state, frame);
    // Restoring WASM memory can restore an enabled audio flag on every loop.
    this.engine.set_audio_enabled(0);
  }
  stepGame(pad) {
    try {
      super.stepGame(pad);
    } catch (err) {
      this.pause();
      this.debt = 0;
      this.seekTarget = null;
      this.onStepError?.(err);
    }
  }
  checkpoint() {}
  hopTrail() {}
  capture() {}
}

async function fetchSnapshot(url, deferNative = false) {
  const { buffer, headers } = await fetchBytesWithHeaders(url);
  const snapshot = await loadStateFile(buffer, bindings, { deferNative });
  const hdrFrame = headers?.get('X-SM64-Frame');
  const parsedFrame = hdrFrame != null && hdrFrame !== '' ? Number(hdrFrame) : NaN;
  const frame = Number.isInteger(parsedFrame) && parsedFrame >= 0 ? parsedFrame : null;
  return { ...snapshot, frame };
}

function GameTile({ query }) {
  const box = useRef(null);
  const bar = useRef(null);
  const [message, setMessage] = useState('Loading replay…');

  useEffect(() => {
    let cancelled = false;
    let current = 0;
    let pending = 0;
    let watch;
    let player;
    let paused = false;
    let desiredSpeed = null;
    let ready = false;
    let attachment = Promise.resolve();

    function validTileSpeed(v) {
      const s = Number(v);
      return [0.25, 0.5, 1, 2, 4].includes(s) ? s : null;
    }

    function onMessage(event) {
      if (event.source !== window.parent || event.origin !== location.origin) return;
      const data = event.data;
      if (data?.type === 'sm64-tile-load' && typeof data.query === 'string') {
        const next = new URLSearchParams(data.query);
        if (!next.has('watch') || next.has('slot') || next.get('embed') !== '1') return;
        window.history.replaceState(null, '', '?' + next);
        paused = false;
        desiredSpeed = validTileSpeed(next.get('speed'));
        load(next);
        return;
      }
      if (data?.type === 'sm64-tile-speed') {
        const s = validTileSpeed(data.speed);
        if (s !== null) {
          desiredSpeed = s;
          if (ready && player) player.setSpeed(s);
        }
        return;
      }
      if (data?.type !== 'sm64-tile-pause' || typeof data.paused !== 'boolean') return;
      paused = data.paused;
      if (ready) paused ? player.pause() : player.play();
    }

    function disposePlayer() {
      const canvas = player?.canvas;
      try {
        player?.dispose();
      } finally {
        player = null;
        const gl = canvas?.getContext('webgl2') || canvas?.getContext('webgl');
        if (gl && !gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }

    function shutdown() {
      if (cancelled) return;
      cancelled = true;
      window.removeEventListener('message', onMessage);
      window.removeEventListener('pagehide', shutdown);
      window.removeEventListener('beforeunload', shutdown);
      delete window.__sm64Embed;
      disposePlayer();
    }

    window.addEventListener('message', onMessage);
    window.addEventListener('pagehide', shutdown);
    window.addEventListener('beforeunload', shutdown);
    // A gallery click can precede this iframe's first React effect.
    if (window.parent !== window) window.parent.postMessage({ type: 'sm64-tile-ready' }, location.origin);

    // Let previous responses drain. Only the most recent click may install
    // pads, change the game, update the progress bar or report an error.
    function load(q) {
      const id = ++current;
      pending++;
      watch = q.get('watch');
      ready = false;
      delete window.__sm64Embed;
      if (player) {
        player.pause();
        player.onChange = null;
        player.seekTarget = null;
      }
      setMessage('Loading replay…');
      bar.current.style.transform = 'scaleX(0)';
      delete bar.current.parentElement.dataset.phase;
      const stale = () => cancelled || current !== id;
      boot(q, stale).catch(error => {
        if (!stale()) setMessage(error?.message ?? String(error));
      }).finally(() => {
        // An old download may finish after the new clip is already playing.
        // The dashboard can safely release a hidden frame once all have drained.
        pending--;
        if (!pending && !cancelled && watch && window.parent !== window) {
          window.parent.postMessage({ type: 'sm64-tile-settled', watch }, location.origin);
        }
      });
    }

    async function boot(q, stale) {
      const movie = q.get('m64');
      const start = parseStartFrame(q.get('start'));
      const { state, suffix } = dashboardClip(movie, start, q.get('state') || q.get('st'));
      const version = q.get('version') === 'us' ? 'us' : 'jp';
      const speed = Number(q.get('speed'));
      const loop = q.get('loop') === '1';
      const versions = await storedVersions();
      if (stale()) return;
      if (!versions.includes(version)) {
        setMessage(`Add the ${VERSION_LABEL[version]} ROM in the full viewer ↗ then reopen this tile.`);
        return;
      }
      if (!movie && !state) throw new Error('Choose a replay or portable state.');
      const playStart = movie ? start : 0;
      // A dashboard loop always restores the snapshot at playStart. Keep the
      // original frame numbering but download only the samples it can play.
      const inputs = suffix || movie;
      const [buffer, snapshot] = await Promise.all([
        inputs ? fetchBytes(inputs) : makeNeutralReplayBuffer(600, version),
        state ? fetchSnapshot(state) : null,
      ]);
      if (stale()) return;
      const { pads } = suffix ? packedReplay(buffer, playStart) : movieInputs(buffer);
      if (playStart >= pads.length) throw new Error('Start frame is outside this replay.');

      // One engine per tile. Clicks during initial activation share that boot,
      // even if the first clip's data has already been superseded.
      async function attach() {
        if (stale()) return;
        disposePlayer();
        await activateVersion(version);
        if (cancelled) return;
        const next = new TilePlayer(pads, null, { headless: false });
        try {
          await next.attach(box.current);
          silenceSdlAudio(next.engine);
          if (next.get_version() !== version) throw new Error('ROM changed while starting replay.');
          // For switches back to a power-on movie with no supplied snapshot.
          if (q.has('watch')) next.pristine = next.engine.save_state();
          next.resolution?.set({ id: '320x240', kind: 'fixed', w: 320, h: 240, label: '320 × 240' });
        } catch (error) {
          next.dispose();
          throw error;
        }
        player = next;
        if (cancelled) disposePlayer();
      }
      // The bindings share a current ROM in IndexedDB across JP and US tiles.
      function ensurePlayer() {
        if (stale() || player?.get_version() === version) return;
        return navigator.locks ? navigator.locks.request('sm64-tile-boot', attach) : attach();
      }
      attachment = attachment.then(ensurePlayer, ensurePlayer);
      await attachment;
      if (stale()) return;

      player.pads = pads;
      player.events = [];
      player.evThrough = 0;
      player.onStepError = null;
      player.setSpeed(desiredSpeed ?? validTileSpeed(speed) ?? 1);

      async function installSnapshot(snap) {
        const snapFrame =
          snap && Number.isInteger(snap.frame) && snap.frame >= 0 && snap.frame <= playStart && pads[snap.frame] !== undefined
            ? snap.frame
            : playStart;
        player.loadState(playerState(snap.bytes), snapFrame);
        player.resolution?.apply();
        if (snapFrame < playStart) {
          const ok = await fastForwardVisual(player, playStart, { stale });
          if (!ok || stale()) return null;
          player.engine.set_audio_enabled(0);
          return { raw: player.engine.save_state(), base: null };
        }
        return playerState(snap.bytes);
      }

      let restart = null;
      if (snapshot) {
        restart = await installSnapshot(snapshot);
        if (stale()) return;
      } else if (player.pristine) {
        player.loadState({ raw: player.pristine, base: null }, 0);
        player.resolution?.apply();
      }
      if (!snapshot && playStart) {
        // Seek only once for links without a portable state.
        await new Promise(resolve => {
          player.onChange = view => {
            if (!view.seeking) resolve();
          };
          player.seek(playStart);
        });
        if (stale()) return;
        restart = { raw: player.engine.save_state(), base: null };
      } else if (!snapshot) {
        restart = { raw: player.engine.save_state(), base: null };
      }
      // Phase endpoints count pads from the tile's start, including on loop resets.
      const total = pads.length - playStart;
      const p0 = Number(q.get('p0') || NaN);
      const p1 = Number(q.get('p1') || NaN);
      const phased = Number.isInteger(p0) && Number.isInteger(p1) && 0 <= p0 && p0 < p1 && p1 <= total;
      const track = bar.current.parentElement;
      if (phased) {
        track.style.setProperty('--p0', `${100 * p0 / total}%`);
        track.style.setProperty('--p1', `${100 * p1 / total}%`);
      }
      const updateBar = () => {
        if (stale() || !bar.current) return;
        const frame = Math.max(0, Math.min(total, player.frame - playStart));
        bar.current.style.transform = `scaleX(${(frame / total).toFixed(4)})`;
        if (!phased) return;
        // The full bar at EOF still represents the last pad. Don't flash
        // AFTER RANGE on loops that have no coast frames (p1 === total).
        const pad = Math.min(frame, total - 1);
        const phase = pad < p0 ? 'before' : pad < p1 ? 'inside' : 'after';
        if (track.dataset.phase === phase) return;
        track.dataset.phase = phase;
        if (window.parent !== window) {
          window.parent.postMessage({ type: 'sm64-tile-phase', phase, frame, total, watch }, location.origin);
        }
      };
      let safeRecovered = false;
      player.onStepError = (err) => {
        if (stale()) return;
        if (!safeRecovered && state && /^\/api\/st-for\//.test(state) && !/[?&]safe=1(?:&|$)/.test(state)) {
          safeRecovered = true;
          const safeUrl = `${state}${state.includes('?') ? '&' : '?'}safe=1`;
          setMessage('Loading replay…');
          fetchSnapshot(safeUrl)
            .then(async (safeSnap) => {
              if (stale()) return;
              const safeRestart = await installSnapshot(safeSnap);
              if (stale() || !safeRestart) return;
              restart = safeRestart;
              updateBar();
              setMessage('');
              if (!paused) player.play();
            })
            .catch((recoverErr) => {
              if (!stale()) setMessage(recoverErr?.message ?? String(recoverErr));
            });
          return;
        }
        setMessage(`Replay error at f${player.frame}: ${err?.message ?? err}`);
      };
      if (loop) {
        player.onChange = () => {
          updateBar();
          if (!player.ended) return;
          // Paint the full bar once before resetting to the first frame.
          requestAnimationFrame(() => {
            if (stale() || !restart) return;
            player.loadState(restart, playStart);
            player.resolution?.apply();
            updateBar();
            if (!paused) player.play();
          });
        };
      } else {
        player.onChange = updateBar;
      }
      updateBar();
      ready = true;
      if (!paused) player.play();
      window.__sm64Embed = { player, version };
      setMessage('');
    }

    load(new URLSearchParams(query));
    return shutdown;
  }, [query]);

  return (
    <div className="game-tile">
      <div className="game-tile-stage" ref={box} />
      <div className="game-tile-progress" aria-hidden="true"><div ref={bar} /></div>
      {message && <span role="status">{message}</span>}
    </div>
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
    // Comparison and Venturi slots keep their parent-controlled protocol.
    return q.has('slot') ? <EmbedPlayer /> : <GameTile query={routeSearch} />;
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
