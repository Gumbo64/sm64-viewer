// Keep large replays in their four-byte wire format. The player only reads
// pads.length and pads[frame], so even a late jump needs no array of objects.
export const PACKED_FRAMES = 1_000_000;
const MAX_START_FRAME = 200_000_000;

export function parseStartFrame(value) {
  const frame = Number(value ?? 0);
  if (!Number.isSafeInteger(frame) || frame < 0 || frame > MAX_START_FRAME) {
    throw new Error('Invalid start frame.');
  }
  return frame;
}

export function dashboardToken(movie) {
  return /^\/m64\/([^/?#]+)$/.exec(movie)?.[1];
}

// Only the local dashboard provides these endpoints. A copied frame link
// may have a different start from the original generated snapshot.
export function dashboardClip(movie, frame, state) {
  const token = dashboardToken(movie);
  const generated = '/api/st-for/' + token + '?';
  if (!token || (state && !state.startsWith(generated))) return { state };
  return {
    state: frame && (state || frame >= PACKED_FRAMES) ? generated + 'frame=' + frame : null,
    suffix: frame >= PACKED_FRAMES ? '/api/pads-for/' + token + '?frame=' + frame : null,
  };
}

// A raw suffix starts at an absolute frame and has no M64 header. Its first
// four bytes are controller data even if they happen to spell "M64\x1a".
export function packedReplay(buffer, firstFrame = null) {
  const file = new DataView(buffer);
  const header = firstFrame == null && file.byteLength >= 0x400 && file.getUint32(0) === 0x4d36341a;
  const offset = header ? 0x400 : 0;
  const available = Math.floor((file.byteLength - offset) / 4);
  const count = header ? Math.min(available, file.getUint32(0x18, true)) : available;
  const first = firstFrame ?? 0;
  const data = new DataView(buffer, offset, count * 4);
  const pads = new Proxy({
    length: first + count,
    timelineColumns: width => columnsFor(data, width),
  }, {
    get(target, key) {
      if (typeof key !== 'string' || key in target) return target[key];
      const i = Number(key) - first;
      if (!Number.isInteger(i) || i < 0 || i >= count) return undefined;
      const pos = 4 * i;
      return { button: data.getUint16(pos), stick_x: data.getInt8(pos + 2), stick_y: data.getInt8(pos + 3) };
    },
  });
  return { pads, header };
}

// Same maxima and A/B/Z densities as the bindings' timeline, scanning bytes
// directly instead of allocating a pad and calling Math.hypot for every input.
function columnsFor(data, width) {
  const total = data.byteLength / 4;
  const columns = [];
  for (let x = 0; x < width; x++) {
    const from = Math.floor((x / width) * total);
    const to = Math.max(from + 1, Math.floor(((x + 1) / width) * total));
    let peak = 0, a = 0, b = 0, z = 0;
    for (let i = from * 4; i < to * 4 && i < data.byteLength; i += 4) {
      const buttons = data.getUint8(i);
      const sx = data.getInt8(i + 2), sy = data.getInt8(i + 3);
      peak = Math.max(peak, sx * sx + sy * sy);
      a += buttons >> 7;
      b += (buttons >> 6) & 1;
      z += (buttons >> 5) & 1;
    }
    const n = to - from;
    columns.push({ stick: Math.sqrt(peak) / 128, lanes: [a / n, b / n, z / n] });
  }
  return columns;
}
