/* The smallest NetCDF-3 ("classic") reader that will do: enough to pull
 * one gridded variable and its axes out of an ERDDAP griddap .nc answer.
 *
 * Why NetCDF at all: for the whole basin - the Gulf, the Caribbean and the
 * Atlantic coast to Maine - ERDDAP's text formats were the slow part. The
 * same sea-temperature grid (1,234 x 1,317 points) took 33-41 s as ESRI
 * ASCII and would be ~65 MB as CSV; as .nc it is 13 MB in 8 s
 * (measured 2026-12-02). Plain JavaScript, no imports, so the edge
 * function and the Node test share it.
 *
 *   readGrid(arrayBuffer, 'analysed_sst') -> { names, lat, lon, data }
 *     names  the variable's dimension names, e.g. ['time', 'latitude', 'longitude']
 *     data   flat array in file order (last dimension fastest), scale and
 *            offset applied, fill values as NaN
 *
 * Only what classic files need: big-endian, fixed-size (non-record)
 * variables, types byte/char/short/int/float/double. 64-bit offset files
 * (CDF\x02) are read too.
 */
const TYPES = { 1: ['i8', 1], 2: ['char', 1], 3: ['i16', 2], 4: ['i32', 4], 5: ['f32', 4], 6: ['f64', 8] };

export function readGrid(buf, variable) {
  const dv = new DataView(buf instanceof ArrayBuffer ? buf : buf.buffer, buf.byteOffset || 0, buf.byteLength);
  if (String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2)) !== 'CDF') throw new Error('not a NetCDF-3 file');
  const offset64 = dv.getUint8(3) === 2;
  let p = 8;
  const u32 = () => { const v = dv.getUint32(p); p += 4; return v; };
  const pad = (n) => (4 - (n % 4)) % 4;
  const name = () => { const n = u32(); let s = ''; for (let k = 0; k < n; k++) s += String.fromCharCode(dv.getUint8(p + k)); p += n + pad(n); return s; };
  const read = (type, n, at) => {
    const [t, size] = TYPES[type];
    const out = new Array(n);
    for (let k = 0; k < n; k++) {
      const o = at + k * size;
      out[k] = t === 'i8' ? dv.getInt8(o) : t === 'char' ? dv.getUint8(o)
        : t === 'i16' ? dv.getInt16(o) : t === 'i32' ? dv.getInt32(o) : t === 'f32' ? dv.getFloat32(o) : dv.getFloat64(o);
    }
    return out;
  };
  const attrList = () => {
    const tag = u32(), n = u32();
    const out = {};
    if (tag === 0) return out;
    for (let k = 0; k < n; k++) {
      const an = name(), type = u32(), len = u32();
      const v = read(type, len, p);
      out[an] = type === 2 ? String.fromCharCode(...v).replace(/\0+$/, '') : v;
      const bytes = len * TYPES[type][1];
      p += bytes + pad(bytes);
    }
    return out;
  };
  // dimensions
  let tag = u32(), n = u32();
  const dims = [];
  for (let k = 0; k < (tag ? n : 0); k++) dims.push({ name: name(), size: u32() });
  attrList();                                           // global attributes
  tag = u32(); n = u32();
  const vars = {};
  for (let k = 0; k < (tag ? n : 0); k++) {
    const vn = name();
    const nd = u32();
    const dimIds = [];
    for (let d = 0; d < nd; d++) dimIds.push(u32());
    const attrs = attrList();
    const type = u32();
    u32();                                              // vsize
    let begin;
    if (offset64) { begin = Number(dv.getBigUint64(p)); p += 8; } else begin = u32();
    vars[vn] = { dims: dimIds.map((d) => dims[d]), attrs, type, begin };
  }
  const want = (vn) => {
    const v = vars[vn];
    if (!v) throw new Error(`no variable ${vn} in file`);
    const count = v.dims.reduce((a, d) => a * d.size, 1);
    let data = read(v.type, count, v.begin);
    const scale = v.attrs.scale_factor?.[0], offset = v.attrs.add_offset?.[0];
    const fill = v.attrs._FillValue?.[0] ?? v.attrs.missing_value?.[0];
    data = data.map((x) => {
      if (fill != null && x === fill) return NaN;
      if (Number.isNaN(x)) return NaN;
      return x * (scale ?? 1) + (offset ?? 0);
    });
    return { dims: v.dims, data };
  };
  const grid = want(variable);
  const names = grid.dims.map((d) => d.name);
  const lat = want(names.find((d) => /lat/i.test(d))).data;
  const lon = want(names.find((d) => /lon/i.test(d))).data;
  return { names, lat, lon, data: grid.data };
}
