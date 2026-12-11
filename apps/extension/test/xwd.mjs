// Reading what a window really painted, from the X server, with no browser in the way (2026-10-29). The same file as apps/sylo-extension/e2e/xwd.mjs in the sylo repo.
//
// `Page.captureScreenshot` says what the PAGE looks like at its emulated size; it cannot say what a person looking at the (small) window sees. `xwd -root`
// can: it is the X screen itself. Only meaningful on a worker that runs Chrome headed under xvfb.

import { spawn } from "node:child_process";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";

const crcT = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c;
});
const crc = (b) => {
  let c = -1;
  for (const x of b) {
    c = crcT[(c ^ x) & 255] ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
};
const chunk = (t, d) => {
  const l = Buffer.alloc(4);
  l.writeUInt32BE(d.length);
  const td = Buffer.concat([Buffer.from(t), d]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([l, td, c]);
};
function png(w, h, rgb) {
  // rgb: Buffer w*h*3
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function xwdToPng(buf) {
  const f = (i) => buf.readUInt32BE(i * 4);
  const headerSize = f(0),
    w = f(4),
    h = f(5),
    bpp = f(11),
    bpl = f(12),
    ncolors = f(19);
  const off = headerSize + ncolors * 12;
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = off + y * bpl + x * (bpp / 8);
      const o = (y * w + x) * 3;
      rgb[o] = buf[p + 2];
      rgb[o + 1] = buf[p + 1];
      rgb[o + 2] = buf[p];
    }
  }
  return { w, h, png: png(w, h, rgb), rgb };
}

/** One picture of the whole X screen: `{ width, height, rgb, png }`. */
export async function grabScreen(tmpFile) {
  const code = await new Promise((resolve) => {
    const child = spawn("xwd", ["-root", "-silent", "-out", tmpFile], { stdio: "ignore" });
    child.on("close", resolve);
    child.on("error", () => resolve(null));
  });
  if (code !== 0) {
    throw new Error("xwd failed: a headed run needs xvfb and x11-apps on the worker");
  }
  const x = xwdToPng(await readFile(tmpFile));
  await unlink(tmpFile).catch(() => {});
  return { width: x.w, height: x.h, rgb: x.rgb, png: x.png };
}

export async function savePng(path, shot) {
  await writeFile(path, shot.png);
}

/** The bounding box of the pixels that are exactly `color` ([r, g, b]), or null. */
export function boxOf(shot, [r, g, b], { within = null, minPixels = 40 } = {}) {
  const { width, height, rgb } = shot;
  const x0 = within ? Math.max(0, within.left) : 0;
  const y0 = within ? Math.max(0, within.top) : 0;
  const x1 = within ? Math.min(width, within.left + within.width) : width;
  const y1 = within ? Math.min(height, within.top + within.height) : height;
  const box = { left: Infinity, top: Infinity, right: 0, bottom: 0, pixels: 0 };
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const o = (y * width + x) * 3;
      if (rgb[o] === r && rgb[o + 1] === g && rgb[o + 2] === b) {
        box.pixels++;
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x + 1);
        box.top = Math.min(box.top, y);
        box.bottom = Math.max(box.bottom, y + 1);
      }
    }
  }
  return box.pixels >= minPixels ? box : null;
}

export const MARKERS = { tl: [255, 0, 0], tr: [0, 255, 0], bl: [0, 0, 255], br: [255, 0, 255] };

/** The rectangle a page occupies in the screen, from its four corner markers
 *  (each a block of pure colour in a corner of the page), searched only inside
 *  `within`. `whole` is true when all four are painted. */
export function pageRect(shot, within) {
  const found = Object.fromEntries(Object.entries(MARKERS).map(([k, c]) => [k, boxOf(shot, c, { within })]));
  const all = Object.values(found).every(Boolean);
  if (!all) {
    return { whole: false, found: Object.fromEntries(Object.entries(found).map(([k, v]) => [k, !!v])) };
  }
  return {
    whole: true,
    left: found.tl.left,
    top: found.tl.top,
    right: Math.max(found.tr.right, found.br.right),
    bottom: Math.max(found.bl.bottom, found.br.bottom),
    width: Math.max(found.tr.right, found.br.right) - found.tl.left,
    height: Math.max(found.bl.bottom, found.br.bottom) - found.tl.top,
  };
}
