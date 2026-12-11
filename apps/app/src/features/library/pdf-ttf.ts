/**
 * A TrueType font read just far enough to put some of its glyphs in a PDF: which glyph a character has, how wide it is, and a new font file that holds
 * only the glyphs a document used. The files this reads are the app's own (assets/fonts/pdf-*.ttf: simple glyphs only, 1000 units to the em, a format 4
 * character map), cut by scripts/subset-pdf-fonts.py; a font with composite glyphs, or one that is not TrueType, is refused rather than half read.
 *
 *   const font = readTtf(bytes);
 *   font.gid(0x4e2d);        // the glyph for 中, or 0 when the font has none
 *   font.advance(gid);       // 1000 for a full-width ideograph
 *   font.subset([gidA, gidB]) // a font file whose glyph 1 is gidA and glyph 2 is gidB (glyph 0 is the font's own "missing" box)
 */

export type Ttf = {
  readonly unitsPerEm: number;
  readonly numGlyphs: number;
  readonly ascent: number;
  readonly descent: number;
  readonly capHeight: number;
  readonly bbox: readonly [number, number, number, number];
  /** The glyph this character has, or 0. */
  gid(codePoint: number): number;
  /** Advance width in 1/1000 em. */
  advance(gid: number): number;
  /** A font file holding the given glyphs, numbered 1..n in this order (0 is the original's glyph 0). */
  subset(gids: readonly number[]): Uint8Array;
};

const u16 = (v: DataView, at: number) => v.getUint16(at);
const s16 = (v: DataView, at: number) => v.getInt16(at);
const u32 = (v: DataView, at: number) => v.getUint32(at);

function checksum(bytes: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    sum = (sum + (((bytes[i] ?? 0) << 24) | ((bytes[i + 1] ?? 0) << 16) | ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0))) >>> 0;
  }
  return sum;
}

export function readTtf(bytes: Uint8Array): Ttf {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = u32(v, 0);
  if (tag !== 0x00010000 && tag !== 0x74727565) throw new Error("not a TrueType font");
  const tables = new Map<string, { at: number; len: number }>();
  for (let i = 0; i < u16(v, 4); i++) {
    const rec = 12 + i * 16;
    tables.set(String.fromCharCode(...bytes.subarray(rec, rec + 4)), { at: u32(v, rec + 8), len: u32(v, rec + 12) });
  }
  const table = (name: string) => {
    const t = tables.get(name);
    if (!t) throw new Error(`font has no ${name} table`);
    return t;
  };
  const head = table("head").at;
  const unitsPerEm = u16(v, head + 18);
  if (unitsPerEm !== 1000) throw new Error("the PDF fonts are cut at 1000 units to the em");
  const longLoca = s16(v, head + 50) === 1;
  const numGlyphs = u16(v, table("maxp").at + 4);
  const hhea = table("hhea").at;
  const numMetrics = u16(v, hhea + 34);
  const hmtx = table("hmtx").at;
  const loca = table("loca").at;
  const glyf = table("glyf").at;
  const os2 = tables.get("OS/2");

  const glyphAt = (gid: number): [number, number] => {
    const a = longLoca ? u32(v, loca + gid * 4) : u16(v, loca + gid * 2) * 2;
    const b = longLoca ? u32(v, loca + gid * 4 + 4) : u16(v, loca + gid * 2 + 2) * 2;
    return [glyf + a, b - a];
  };
  const simple = (gid: number) => {
    const [at, len] = glyphAt(gid);
    return len === 0 || s16(v, at) >= 0;
  };

  // the character map: a format 4 subtable (Unicode BMP), read into one lookup
  const cmapAt = table("cmap").at;
  let map: Map<number, number> | undefined;
  const cmap = () => {
    if (map) return map;
    map = new Map();
    for (let i = 0; i < u16(v, cmapAt + 2); i++) {
      const platform = u16(v, cmapAt + 4 + i * 8);
      const sub = cmapAt + u32(v, cmapAt + 4 + i * 8 + 4);
      if (platform !== 3 && platform !== 0) continue;
      if (u16(v, sub) !== 4) continue;
      const segs = u16(v, sub + 6) / 2;
      const ends = sub + 14;
      const starts = ends + segs * 2 + 2;
      const deltas = starts + segs * 2;
      const ranges = deltas + segs * 2;
      for (let s = 0; s < segs; s++) {
        const end = u16(v, ends + s * 2);
        const start = u16(v, starts + s * 2);
        const delta = s16(v, deltas + s * 2);
        const offset = u16(v, ranges + s * 2);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          const g = offset === 0 ? (c + delta) & 0xffff : u16(v, ranges + s * 2 + offset + (c - start) * 2);
          if (g !== 0) map.set(c, offset === 0 ? g : (g + delta) & 0xffff);
        }
      }
      break;
    }
    return map;
  };

  const advance = (gid: number) => u16(v, hmtx + Math.min(gid, numMetrics - 1) * 4);
  const bearing = (gid: number) => (gid < numMetrics ? s16(v, hmtx + gid * 4 + 2) : s16(v, hmtx + numMetrics * 4 + (gid - numMetrics) * 2));
  const bbox: [number, number, number, number] = [s16(v, head + 36), s16(v, head + 38), s16(v, head + 40), s16(v, head + 42)];

  return {
    unitsPerEm,
    numGlyphs,
    ascent: s16(v, hhea + 4),
    descent: s16(v, hhea + 6),
    capHeight: os2 && os2.len >= 90 ? s16(v, os2.at + 88) : 700,
    bbox,
    gid(codePoint) {
      const g = cmap().get(codePoint) ?? 0;
      return g > 0 && g < numGlyphs && simple(g) ? g : 0;
    },
    advance,
    subset(gids) {
      const order = [0, ...gids];
      const slices = order.map((g) => {
        const [at, len] = glyphAt(g);
        return bytes.subarray(at, at + len);
      });
      const offsets: number[] = [];
      let size = 0;
      for (const s of slices) {
        offsets.push(size);
        size += (s.length + 3) & ~3;
      }
      offsets.push(size);
      const glyfOut = new Uint8Array(size);
      slices.forEach((s, i) => glyfOut.set(s, offsets[i] ?? 0));
      const locaOut = new Uint8Array(offsets.length * 4);
      const lv = new DataView(locaOut.buffer);
      offsets.forEach((o, i) => lv.setUint32(i * 4, o));
      const hmtxOut = new Uint8Array(order.length * 4);
      const hv = new DataView(hmtxOut.buffer);
      order.forEach((g, i) => {
        hv.setUint16(i * 4, advance(g));
        hv.setInt16(i * 4 + 2, bearing(g));
      });
      const headOut = bytes.slice(head, head + 54);
      const hd = new DataView(headOut.buffer);
      hd.setUint32(8, 0); // checkSumAdjustment, set below
      hd.setInt16(50, 1); // long loca
      const hheaOut = bytes.slice(hhea, hhea + 36);
      new DataView(hheaOut.buffer).setUint16(34, order.length);
      const maxpOut = bytes.slice(table("maxp").at, table("maxp").at + table("maxp").len);
      new DataView(maxpOut.buffer).setUint16(4, order.length);
      // a minimal character map (one empty segment), name and post as they were: the viewers that read them find them, and none needs more
      const cmapOut = new Uint8Array(36);
      const cv = new DataView(cmapOut.buffer);
      [0, 1, 3, 1].forEach((w, i) => cv.setUint16(i * 2, w));
      cv.setUint32(8, 12);
      [4, 24, 0, 2, 2, 0, 0, 0xffff, 0, 0xffff, 1, 0].forEach((w, i) => cv.setUint16(12 + i * 2, w));
      const files: [string, Uint8Array][] = [
        ["OS/2", os2 ? bytes.slice(os2.at, os2.at + os2.len) : new Uint8Array(0)],
        ["cmap", cmapOut],
        ["glyf", glyfOut],
        ["head", headOut],
        ["hhea", hheaOut],
        ["hmtx", hmtxOut],
        ["loca", locaOut],
        ["maxp", maxpOut],
        ["name", bytes.slice(table("name").at, table("name").at + table("name").len)],
        ["post", bytes.slice(table("post").at, table("post").at + table("post").len)],
      ].filter(([, b]) => (b as Uint8Array).length > 0) as [string, Uint8Array][];
      const dirLen = 12 + files.length * 16;
      let total = dirLen;
      const placed = files.map(([name, data]) => {
        const at = total;
        total += (data.length + 3) & ~3;
        return { name, data, at };
      });
      const out = new Uint8Array(total);
      const ov = new DataView(out.buffer);
      ov.setUint32(0, 0x00010000);
      ov.setUint16(4, files.length);
      const entry = 2 ** Math.floor(Math.log2(files.length));
      ov.setUint16(6, entry * 16);
      ov.setUint16(8, Math.floor(Math.log2(files.length)));
      ov.setUint16(10, files.length * 16 - entry * 16);
      placed.forEach(({ name, data, at }, i) => {
        const rec = 12 + i * 16;
        for (let k = 0; k < 4; k++) out[rec + k] = name.charCodeAt(k);
        ov.setUint32(rec + 4, checksum(data));
        ov.setUint32(rec + 8, at);
        ov.setUint32(rec + 12, data.length);
        out.set(data, at);
      });
      const headAt = placed.find((p) => p.name === "head")?.at ?? 0;
      ov.setUint32(headAt + 8, (0xb1b0afba - checksum(out)) >>> 0);
      return out;
    },
  };
}
