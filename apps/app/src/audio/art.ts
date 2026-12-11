/** Side of the generated cover: the card draws it near full width on a lock screen, where a 64 px tile read as a plain wash. */
export const COVER_SIZE = 320;

/** Most bytes one stored deflate block can hold. */
export const STORED_BLOCK_MAX = 65_535;

const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function chunk(type: string, data: Uint8Array): number[] {
  const body = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i++) {
    body[i] = type.charCodeAt(i);
  }
  body.set(data, 4);
  return [...be32(data.length), ...body, ...be32(crc32(body))];
}

/** HSL (hue in degrees, saturation and lightness 0 to 1) as 8-bit red, green and blue. */
function rgbOf(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(((n + h / 30) % 12) - 3, Math.min(9 - ((n + h / 30) % 12), 1)))));
  return [f(0), f(8), f(4)];
}

/** The hue (0 to 359) a title draws, the same hash the screens' tile uses, so the lock screen's cover matches the list's. */
export function artHue(title: string): number {
  let hash = 0;
  for (const ch of title) {
    hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  }
  return hash;
}

/** The file (and the web's cache key) of a hue's cover: only the hue is in it, never a title or a prompt. */
export const artName = (hue: number): string => `art-v2-${Math.trunc(hue) % 360}.png`;

// The note, in a unit square: a tilted head, a stem and a flag.
const HEAD = { x: 0.43, y: 0.67, rx: 0.13, ry: 0.092, tilt: -0.35 };
const STEM = { left: 0.525, right: 0.575, top: 0.25, bottom: 0.67 };
const FLAG: readonly (readonly [number, number])[] = [
  [0.575, 0.25],
  [0.72, 0.36],
  [0.74, 0.5],
  [0.66, 0.44],
  [0.575, 0.42],
];

function inPolygon(x: number, y: number, poly: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i] as readonly [number, number];
    const [xj, yj] = poly[j] as readonly [number, number];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function inNote(x: number, y: number): boolean {
  const dx = x - HEAD.x;
  const dy = y - HEAD.y;
  const u = dx * Math.cos(HEAD.tilt) + dy * Math.sin(HEAD.tilt);
  const v = -dx * Math.sin(HEAD.tilt) + dy * Math.cos(HEAD.tilt);
  if ((u / HEAD.rx) ** 2 + (v / HEAD.ry) ** 2 <= 1) {
    return true;
  }
  if (x >= STEM.left && x <= STEM.right && y >= STEM.top && y <= STEM.bottom) {
    return true;
  }
  return inPolygon(x, y, FLAG);
}

/** The share of a pixel the note covers, from a 2 x 2 sample. */
function coverage(px: number, py: number): number {
  let hit = 0;
  for (const oy of [0.25, 0.75]) {
    for (const ox of [0.25, 0.75]) {
      if (inNote((px + ox) / COVER_SIZE, (py + oy) / COVER_SIZE)) {
        hit += 1;
      }
    }
  }
  return hit / 4;
}

/**
 * The cover a song with no picture gets, as a PNG (the platforms' media sessions decode a bitmap, never an SVG): the screens' tile, a two-colour gradient
 * from the hue, with its white note. The pixels are stored uncompressed in deflate blocks of at most 65,535 bytes, which keeps the encoder to the checksums.
 */
export function coverPng(hue: number): Uint8Array {
  const from = rgbOf(hue, 0.55, 0.7);
  const to = rgbOf((hue + 40) % 360, 0.6, 0.58);
  const raw = new Uint8Array(COVER_SIZE * (1 + COVER_SIZE * 3));
  let at = 0;
  for (let y = 0; y < COVER_SIZE; y++) {
    raw[at++] = 0;
    for (let x = 0; x < COVER_SIZE; x++) {
      const t = (x + y) / (2 * (COVER_SIZE - 1));
      const ink = coverage(x, y) * 0.92;
      for (let c = 0; c < 3; c++) {
        const ground = (from[c] as number) * (1 - t) + (to[c] as number) * t;
        raw[at++] = Math.round(ground * (1 - ink) + 255 * ink);
      }
    }
  }
  let a = 1;
  let b = 0;
  for (const byte of raw) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const blocks: number[] = [0x78, 0x01];
  for (let start = 0; start < raw.length; start += STORED_BLOCK_MAX) {
    const n = Math.min(STORED_BLOCK_MAX, raw.length - start);
    blocks.push(start + n >= raw.length ? 1 : 0, n & 255, n >>> 8, ~n & 255, (~n >>> 8) & 255);
    for (let i = start; i < start + n; i++) {
      blocks.push(raw[i] as number);
    }
  }
  blocks.push(...be32(((b << 16) | a) >>> 0));
  const header = new Uint8Array([...be32(COVER_SIZE), ...be32(COVER_SIZE), 8, 2, 0, 0, 0]);
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk("IHDR", header),
    ...chunk("IDAT", new Uint8Array(blocks)),
    ...chunk("IEND", new Uint8Array()),
  ]);
}
