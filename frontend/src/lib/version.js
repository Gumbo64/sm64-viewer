// Which game version (US or JP) a replay plays on by default.
//
// - A Mupen64 .m64 header names the ROM it was recorded on: its country code
//   (0xE8, the ROM header's country byte: 'E' 0x45 for the US, 'J' 0x4A for
//   Japan) and, failing that, the ROM's CRC1 (0xE4). The CRC1 comes in both
//   byte orders: TASVideos movies (Mupen) have the ROM header's bytes as they
//   are (US 63 5A 2B FF), sm64-AI-binds' writer has 0x635A2BFF little-endian
//   (FF 2B 5A 63).
// - Runs this site serves (the listed replays, trees, cells and routes) were
//   made on the US ROM unless their .m64 header names
//   another (the JP WIP runs name the JP ROM).
// - Anything else (a raw 4-byte-per-frame file, or an .m64 without a ROM in
//   its header) plays on the version used last.
// The user can always pick the other version in the player.

const COUNTRY = { 0x45: 'us', 0x4a: 'jp' };
const CRC1 = { '635a2bff': 'us', ff2b5a63: 'us', '4eaa3d0e': 'jp', '0e3daa4e': 'jp' };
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
 * The version to play a replay on: `{ version, wanted }`. `asked`: an
 * explicit choice (the URL's ?version=, or a version swap); `stored`: the
 * versions with a ROM; `last`: the version used last. `wanted` is the version
 * the link or the file itself names (asked, else the .m64 header), or null;
 * when its ROM is missing, `version` falls back to a stored one and the
 * player says so.
 */
export function chooseVersion({ asked, buffer, source, here, stored, last }) {
  const wanted = isVersion(asked) ? asked : m64Version(buffer);
  const preferred = wanted ?? (isSiteUrl(source, here) ? 'us' : isVersion(last) ? last : 'us');
  const version = stored.includes(preferred) ? preferred : stored.includes('us') ? 'us' : (stored[0] ?? preferred);
  return { version, wanted };
}
