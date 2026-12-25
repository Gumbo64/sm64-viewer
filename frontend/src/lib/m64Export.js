const HEADER = 0x400;

/** Write a single-controller Mupen64-rr v3 movie. Pad bytes stay in wire order. */
export function buildMupenM64(buffer, { rom = 'us', startType = 2, fromFrame = 0, mupen64Plus = false } = {}) {
  if (!Number.isSafeInteger(fromFrame) || fromFrame < 0) throw new RangeError('Invalid start frame');
  if (rom !== 'us' && rom !== 'jp') throw new RangeError('Unknown ROM');
  if (fromFrame > 0) startType = 1;
  if (startType !== 1 && startType !== 2) throw new RangeError('Invalid movie start type');

  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const movie = bytes.length >= HEADER && source.getUint32(0) === 0x4d36341a;
  const offset = movie ? HEADER : 0;
  // Like parseReplay, exclude padding and never read past a truncated file.
  const available = Math.floor((bytes.length - offset) / 4);
  const count = movie ? Math.min(available, source.getUint32(0x18, true)) : available;
  const pads = bytes.subarray(offset + 4 * Math.min(fromFrame, count), offset + 4 * count);
  const boot = mupen64Plus && startType === 2 ? 1 : 0;
  const samples = pads.length / 4 + boot;
  const out = new Uint8Array(HEADER + 4 * samples);
  const header = new DataView(out.buffer);
  header.setUint32(0, 0x4d36341a);
  header.setUint32(4, 3, true);
  header.setUint32(0x0c, samples * 2, true);
  out[0x14] = 60;
  out[0x15] = 1;
  header.setUint32(0x18, samples, true);
  header.setUint16(0x1c, startType, true);
  header.setUint32(0x20, 1, true);
  out.set(new TextEncoder().encode('SUPER MARIO 64'), 0xc4);
  // Mupen64-rr / TasCompBot store ROM header 0x10..0x13 CRC1 bytes in big-endian order.
  header.setUint32(0xe4, rom === 'us' ? 0x635a2bff : 0x4eaa3d0e, false);
  out[0xe8] = rom === 'us' ? 0x45 : 0x4a;
  out.set(pads, HEADER + 4 * boot);
  return out;
}
