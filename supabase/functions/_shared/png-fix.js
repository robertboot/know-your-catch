/* Makes a palette PNG's empty pixels see-through.
 *
 * The chlorophyll stacks (scripts/ocean/chl_composite.py) were saved with
 * 255 colours and every empty pixel - cloud, land - on colour 256, which
 * did not exist. The transparency table only covered the first 255, so
 * browsers drew the empty pixels opaque: black in one file, blue in the
 * other, a sheet over the map (found 2026-12-02). The script is fixed;
 * this repairs any file made before the fix, as it is copied into the
 * bucket, so no stale copy can bring the sheet back.
 *
 * Plain JavaScript, no imports. Returns the bytes unchanged if the file is
 * not that kind of PNG.
 */
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

export function fixPaletteTransparency(png) {
  const u = png instanceof Uint8Array ? png : new Uint8Array(png);
  if (u.length < 33 || u[0] !== 0x89 || u[1] !== 0x50) return u;
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  const chunks = [];
  let p = 8;
  while (p + 8 <= u.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(u[p + 4], u[p + 5], u[p + 6], u[p + 7]);
    chunks.push({ type, data: u.subarray(p + 8, p + 8 + len) });
    p += 12 + len;
    if (type === 'IEND') break;
  }
  const ihdr = chunks.find((c) => c.type === 'IHDR');
  const plte = chunks.find((c) => c.type === 'PLTE');
  if (!ihdr || !plte || ihdr.data[9] !== 3 || ihdr.data[8] !== 8) return u;   // 8-bit palette only
  const n = plte.data.length / 3;
  if (n >= 256) return u;
  const trns = chunks.find((c) => c.type === 'tRNS');
  const alpha = new Uint8Array(256).fill(255);
  if (trns) alpha.set(trns.data.subarray(0, Math.min(256, trns.data.length)));
  for (let k = n; k < 256; k++) alpha[k] = 0;            // every colour past the palette is "empty"
  const newPlte = new Uint8Array(768);
  newPlte.set(plte.data);
  const out = [];
  const put = (type, data) => {
    const head = new Uint8Array(8);
    new DataView(head.buffer).setUint32(0, data.length);
    for (let k = 0; k < 4; k++) head[4 + k] = type.charCodeAt(k);
    const crcIn = new Uint8Array(4 + data.length); crcIn.set(head.subarray(4)); crcIn.set(data, 4);
    const tail = new Uint8Array(4); new DataView(tail.buffer).setUint32(0, crc32(crcIn));
    out.push(head, data, tail);
  };
  out.push(u.subarray(0, 8));
  for (const c of chunks) {
    if (c.type === 'tRNS') continue;
    if (c.type === 'PLTE') { put('PLTE', newPlte); put('tRNS', alpha); continue; }
    put(c.type, c.data);
  }
  const total = out.reduce((a, b) => a + b.length, 0);
  const res = new Uint8Array(total);
  let o = 0; for (const b of out) { res.set(b, o); o += b.length; }
  return res;
}
