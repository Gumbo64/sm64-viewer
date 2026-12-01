// Which game version (US or JP) a replay plays on by default.
//
// - A Mupen64 .m64 header names the ROM it was recorded on: its country code
//   (0xE8, the ROM header's country byte: 'E' 0x45 for the US, 'J' 0x4A for
//   Japan) and, failing that, the ROM's CRC1 (0xE4).
// - Runs this site serves (the listed replays, trees, cells and routes) were
//   made on the US ROM.
// - Anything else (a raw 4-byte-per-frame file, or an .m64 without a ROM in
//   its header) plays on the version used last.
// The user can always pick the other version in the player.

const COUNTRY = { 0x45: 'us', 0x4a: 'jp' };
const CRC1 = { '635a2bff': 'us', '4eaa3d0e': 'jp' };
const M64_MAGIC = [0x4d, 0x36, 0x34, 0x1a];

export const isVersion = (v) => v === 'us' || v === 'jp';

/** 'us' | 'jp' | null: the ROM a Mupen64 .m64 says it was recorded on. */
export function m64Version(buffer) {
  const b = new Uint8Array(buffer);
  if (b.length < 0x400 || !M64_MAGIC.every((x, i) => b[i] === x)) return null;
  const country = COUNTRY[b[0xe8]];
  if (country) return country;
  const crc = Array.from(b.subarray(0xe4, 0xe8), (x) => x.toString(16).padStart(2, '0')).join('');
  return CRC1[crc] ?? null;
}

/** Whether `source` (a replay's URL, or null for a dropped file) is on this site. */
export function isSiteUrl(source, here) {
  if (!source || !here) return false;
  try {
    return new URL(source, here).origin === new URL(here).origin;
  } catch {
    return false;
  }
}

/**
 * The version to play a replay on. `asked`: an explicit choice (the URL's
 * ?version=, or a version swap); `stored`: the versions with a ROM; `last`:
 * the version used last. Falls back to a stored version when the preferred
 * one has no ROM.
 */
export function chooseVersion({ asked, buffer, source, here, stored, last }) {
  const preferred = isVersion(asked)
    ? asked
    : (m64Version(buffer) ?? (isSiteUrl(source, here) ? 'us' : isVersion(last) ? last : 'us'));
  if (stored.includes(preferred)) return preferred;
  return stored.includes('us') ? 'us' : (stored[0] ?? preferred);
}
