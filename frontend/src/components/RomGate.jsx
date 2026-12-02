import { useCallback, useEffect, useMemo, useState } from 'react';
import { ROM_SHA1, VERSION_NAME, addRom, storedVersions } from '../lib/roms';
import { RomContext, useRoms } from '../lib/romContext';
import DropZone from './DropZone';

/** Reads a dropped ROM file and stores it under its version (US or JP). */
async function readRom(file) {
  return addRom(await file.arrayBuffer());
}

/**
 * Asks for a ROM once (US or Japanese; each is kept in IndexedDB), then
 * renders children. Both versions can be stored; RomDialog adds the other.
 */
export default function RomGate({ children }) {
  const [stored, setStored] = useState(null); // null while checking
  const [error, setError] = useState(null);

  useEffect(() => {
    storedVersions().then(setStored, () => setStored([]));
  }, []);

  const add = useCallback(async (file) => {
    const version = await readRom(file);
    setStored(await storedVersions());
    return version;
  }, []);
  const value = useMemo(() => ({ stored: stored ?? [], add }), [stored, add]);

  if (stored === null) {
    return (
      <div className="center-screen">
        <div className="spinner" />
        <p className="muted">Loading…</p>
      </div>
    );
  }
  if (stored.length > 0) return <RomContext.Provider value={value}>{children}</RomContext.Provider>;
  return (
    <div className="center-screen">
      <div className="card">
        <h1>Super Mario 64 replay viewer</h1>
        <p>
          The game runs in your browser from your own ROM. Choose a <b>Super Mario 64 .z64</b> file (8 MB),
          the <b>US</b> or the <b>Japanese</b> version; it's kept in this browser so you only do this once.
          You can add the other version later and switch a replay between them.
        </p>
        <DropZone
          accept=".z64"
          onFile={(f) => {
            setError(null);
            add(f).catch((e) => setError(e.message ?? String(e)));
          }}
          label="Drop the ROM here or click to choose"
        />
        {error && <p className="error">{error}</p>}
        <ExpectedHashes />
      </div>
    </div>
  );
}

function ExpectedHashes({ only }) {
  return (
    <p className="muted small rom-hashes">
      {(only ? [only] : ['us', 'jp']).map((v) => (
        <span key={v}>
          {VERSION_NAME[v]}: SHA-1 <span className="mono">{ROM_SHA1[v]}</span>
        </span>
      ))}
    </p>
  );
}

/** A dialog asking for the ROM of `version`; `onDone(version)` once stored. */
export function RomDialog({ version, onDone, onCancel }) {
  const { add } = useRoms();
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="rom-dialog-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="card rom-dialog" role="dialog" aria-label={`Add the ${VERSION_NAME[version]} ROM`}>
        <h2>Add the {VERSION_NAME[version]} ROM</h2>
        <p className="small">It's kept in this browser, beside the ROM you already have.</p>
        <DropZone
          accept=".z64"
          onFile={async (f) => {
            setError(null);
            setBusy(true);
            try {
              const got = await add(f);
              if (got !== version) setError(`That's the ${VERSION_NAME[got]} ROM (now stored too), not the ${VERSION_NAME[version]} one.`);
              else onDone(version);
            } catch (e) {
              setError(e.message ?? String(e));
            } finally {
              setBusy(false);
            }
          }}
          label="Drop the ROM here or click to choose"
        />
        {error && <p className="error small">{error}</p>}
        <ExpectedHashes only={version} />
        <div className="row">
          <span className="spacer" />
          <button className="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
