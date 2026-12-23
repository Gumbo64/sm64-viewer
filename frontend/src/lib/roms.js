// The user's ROMs, one per game version ('us', 'jp'), kept in this browser.
//
// sm64-binds-frontend holds a single "current" ROM (and the game build made
// from it); the viewer keeps each version's ROM in its own IndexedDB store
// and, before a replay starts, makes the package's current ROM the version
// the replay plays on (activateVersion).
import { installSubtleDigestFallback } from './sha1Fallback.js';
installSubtleDigestFallback();

import { ROM_SHA1, ROM_VERSIONS, detectRomVersion, getROM, getRomVersion, storeROM, updateWASMs } from 'sm64-binds-frontend';
import { retryDownload } from './fetchBytes.js';

export { ROM_SHA1 };
export const VERSIONS = ROM_VERSIONS;
export const VERSION_LABEL = { us: 'US', jp: 'JP' };
export const VERSION_NAME = { us: 'Super Mario 64 (US)', jp: 'Super Mario 64 (Japan, 1.0)' };

const DB = 'sm64-viewer-roms';
const STORE = 'roms';
const LAST_KEY = 'sm64-viewer:version';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  });
}

const bytesOf = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b instanceof ArrayBuffer ? b : b.buffer ?? b));

/** 'us' | 'jp' | null for ROM bytes (by SHA-1; see sm64-binds-frontend). */
export async function romVersion(bytes) {
  return (await detectRomVersion(bytesOf(bytes))) ?? null;
}

/** The stored ROM of `version` (an ArrayBuffer), or null. */
export async function getRom(version) {
  try {
    return (await tx('readonly', (s) => s.get(version))) ?? null;
  } catch {
    return null;
  }
}

/** Checks `buffer` and stores it under its version; returns the version. */
export async function addRom(buffer) {
  const version = await romVersion(buffer);
  if (!version) {
    throw new Error(
      `That isn't a Super Mario 64 ROM the viewer can run. It takes the US ROM (SHA-1 ${ROM_SHA1.us}) ` +
        `or the Japanese 1.0 ROM (SHA-1 ${ROM_SHA1.jp}), as a .z64 file.`,
    );
  }
  await tx('readwrite', (s) => s.put(buffer, version));
  return version;
}

/** The versions whose ROM is stored, in VERSIONS order. */
export async function storedVersions() {
  let keys = [];
  try {
    keys = await tx('readonly', (s) => s.getAllKeys());
  } catch {
    // No store: nothing kept.
  }
  if (keys.length === 0) keys = await migrate();
  return VERSIONS.filter((v) => keys.includes(v));
}

// Before JP support the only copy of the (US) ROM was the package's own
// "ROM" entry: adopt it, under whatever version it is.
async function migrate() {
  try {
    const rom = await getROM();
    const v = await romVersion(rom);
    if (!v) return [];
    await tx('readwrite', (s) => s.put(rom, v));
    return [v];
  } catch {
    return [];
  }
}

/**
 * Makes `version` the game the package runs (its current ROM and the game
 * build made from it), as RomGate's updateWASMs did on every load before.
 */
export async function activateVersion(version) {
  const rom = await getRom(version);
  if (!rom) throw new Error(`No ${VERSION_LABEL[version] ?? version} ROM is stored.`);
  let current = null;
  try {
    current = await getRomVersion();
  } catch {
    // The package has no ROM yet.
  }
  // Both binding calls fetch the hashed WASM payload and read its body.
  const running = await retryDownload(() => current === version ? updateWASMs() : storeROM(rom));
  if (running !== version) throw new Error(`The game build is ${running}, not ${version}.`);
  setLastVersion(version);
}

/** The version the last replay played on (the default for raw input files). */
export function lastVersion() {
  try {
    const v = localStorage.getItem(LAST_KEY);
    return VERSIONS.includes(v) ? v : null;
  } catch {
    return null;
  }
}

function setLastVersion(v) {
  try {
    localStorage.setItem(LAST_KEY, v);
  } catch {
    // Just not remembered.
  }
}
