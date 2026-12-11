/**
 * The pictures of the scripted host's transcript (the `pictures` scenario), for renders and tests: what `code_session_picture` answers for a picture a line names. Three
 * small pictures stand for the real ones; a few lines answer as the Mac does when a picture cannot be had, so every state of a tile can be looked at.
 *
 *   line 21, 32, 41   a typed turn's two pictures, the Pod's relay, and a tool result's: they load
 *   line 50           one gone (`not_found`), one that never loads (`failed`), one too big (`too_large`), and one that loads
 *   line 51           loads on the second try: the first ask fails, a tap on the tile asks again
 *   line 63, 66       the two SendUserFile calls of the `gallery` scenario: seven pictures with a caption, two with none
 */
import { encodeBase64url } from "@sylo/protocol/base64url";
import { REMOTE_FILE_PART_BYTES } from "@sylo/protocol/client/remote-files";

import type { FilePart } from "./source";

const fromBase64 = (data: string): Uint8Array => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

/** A sunset gradient, a green checker and orange stripes, as PNG files. */
const SUNSET =
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAACgCAIAAAC9uXYyAAADlklEQVR42u3C5VYbBgCG4e/GunZdu65d165r17WFIAnuCcGDEwgESJAQggWXzt3d3d3d3fdr9/Gd9zmP/lu9QNrUv/kC0qb+yReQNvX3SiFpU3+tFJI29edygLSpP5YCpE39vlRE2tRvi0WkTf26UEza1C8LxaRN/ZwrIW3qp1wJaVM/zpeSNvVDtpS0qe+zQdKmvpsLkjb1bSZE2tQ3mRBpU1/PlpE29dVsGWlTX86Ukzb1xXQ5aVOfT1eQNvXZVAVpU5+mK0mb+iRdSdrUx6kq0qY+SlWRNvXhZDVpUx9MVJM29f5EDWlT743XkDb1brKWtKl3krWkTb09Vkfa1FtjdaRNvTlaT9rUG4l60qZeTzSQNvXaSANpU68ON5I29cpwI2lTL8ebSJt6Kd5E2tSLQ2HSpl4YDJM29fxghLSp5wYipE09299M2tQz/c2kTT3dFyVt6qm+KGlTT/a2kDb1RE8LaVOP97SSNvVYdytpU4/G2kibeiTWRtrUw13tpE091NVO2tSDnR2kTT3Q0UHa1P0dnaRN3dfeSdrUvW1dpE3d09ZF2tTdrTHSpu5qjZE2dWdLN2lTd0S7SZu6PdpD2tRtzT2kTd0a6SVt6pZIL2lTN4f7SJu6KdxH2tSNTf2kTd3Q2E/a1PWNA6RNXWwYIG1qr36QtKnd+kHSpnbqhkib2q4bIm1qqzZO2tRmTZy0qY2aYdKm1quHSZtaqxohbWq1aoS0qXxlgrSplcoEaVPLFaOkTS2Vj5I2tVg+RtrUQtkYaVO5UJK0qflQkrSpbHCctKm54DhpU5nSCdKmZksmSJuaKZkkbWq6eJK0qamiFGlT6aIUaVOpQJq0qclAmrSpicIp0qbGC6ZIm0oWTJM2NXZhmrSp0fMzpE0lzs+QNjVybpa0qeFzs6RNxa/LkDY1dDZD2tTg2TnSpgaunSNtqv9MlrSpvjNZ0qZ6T8+TNtVzep60qe5rcqRNxU7lSJvqOrVA2lTn1QukTXWcXCRtqv3kImlTbSeWSJtqPbFE2lTLVcukTUWPL5M21Xx8hbSpyJUrpE2Fj+VJm2o6lidtqvHoKmlTDUdXSZuqv2KNtKm6I2ukTdUeWSdtqubyddKmqg9vkDZVdXiDtKnKQ5ukTVUc2iRtqvyyLdKmyg5ukTYVOrhN2lTw0m3SpkoP7JA2VXJgh7Sp4v27pE0V7d8lbSpwyR5pU4X79kibKth3kbT5Pw73zVGW1UgTAAAAAElFTkSuQmCC";
const CHECKER =
  "iVBORw0KGgoAAAANSUhEUgAAAKAAAACgCAIAAAAErfB6AAABjElEQVR42u3bMQ0AIAxFwQpDE3Lwx8KMBDR0ItBLmN/wby0x90q9Nnrq6d/th4EAAwAMALA+YH3A+oD1AQM2EGAAgAEA1gesD1gfcFlgg/7dBwwYAGAAgPUB6wPWB6wPGLCBAAMADACwPmB9wPqA6wIb1EUHAMAAAOsD1gesD1gfMGADAQYAGABgfcD6gPUBAzaQ/8EGddEBALA+YH3A+oD1AQMGABgAYH3A+oD1AesDBmwgwAD8DwbmokMfsD5gfcCADQQYAGAAgPUB6wPWB6wPGLCBAAMArO9/sL6LDn3A+oABGwgwAMAAAOsD1gesDxiwgQADAAwAsD5gff+D9V106AMGbCDAAAADAKwPWB+wPmDABgIMADAAwPqA9QHr+x+s76IDMADAAADrA9YHrA9YHzBgAwEGABgAYH3A+oD1AfsfbFAXHQAAAwCsD1gfsD5gfcCADQQYAGB9wPqA9QHrAwZsIP+DDeqiAwBgfcD6gPUBAzYQYACAAQDWB6wPWB+wPmDABgIM4IH+ATKQSZsNhxIzAAAAAElFTkSuQmCC";
const STRIPES =
  "iVBORw0KGgoAAAANSUhEUgAAASwAAAB4CAIAAADHd1h3AAAClklEQVR42u3dMQ0DQQADQcMJ4sB5Ls8gdaowiPTVFjeS6ylMYPe9r0f7vF+Pxufz/28e5PNbfx7k81t/HuTzW38e5PNbfx7k81t/HuTzW38e5PNbfx7k81t/HuTzW38e5PNbfx7k81t/HuTzW38e5PNbfx7k81t/HuTzW38e5PNbfx7k81t/HuTzW38e5PNbfx7k81t/HuTzW38e5PNbfx7k81t/HuTzW38e5PNbfx7k81t/HuTzW38e5PNbfx7k81t/HuTzW38e5PNbfx7k81tfn5DPj319Qj4/9vUJ+fzY1yfk82Nfn5DPj319Qj4/9vUJ+fzY1yfk82Nfn5DPj319Qj4/9vUJ+fzY1yfk82Nfn5DPj319Qj5fn5DPP9vXJ+TzY1+fkM+PfX1CPj/29Qn5/NjXJ+TzY1+fkM+PfX1CPj/29Qn5/NjXJ+TzY1+fkM+PfX1CPj/29Qn5/NjXJ+TzY1+fkM+PfX1CPl+fkM8/29cn5PNjX5+Qz499fUI+P/b1Cfn82Ncn5PNjX5+Qz499fUI+P/b1Cfn82Ncn5PNjX5+Qz499fUI+P/b1Cfn82Ncn5PNjX5+Qz499fUI+X5+Qzz/b1yfk82Nfn5DPj319Qj4/9vUJ+fzY1yfk82Nfn5DPj319Qj4/9vUJ+fzY1yfk82Nfn5DPj319Qj4/9vUJ+fzY1yfk82Nfn5DPj319Qj5fn5DPP9vXJ+TzY1+fkM+PfX1CPj/29Qn5/NjXJ+TzY1+fkM+PfX1CPj/29Qn5/NjXJ+TzY1+fkM+PfX1CPj/29Qn5/NjXJ+TzY1+fkM+PfX1CPl+fkM8/29cn5PNjX5+Qz499fUI+P/b1Cfn82Ncn5PNjX5+Qz499fUI+P/b1Cfn82P8Btu3GwRN9oBEAAAAASUVORK5CYII=";

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 255] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/**
 * A contact sheet as a PNG of about 1.8 MB (1000 x 600, stored uncompressed): the size of a real one, a hundred and twenty-seven parts on the wire, so a render shows a picture
 * that takes as long as the ones a session really hands over. Cells of colour with a gradient across each, and thin gutters between them.
 */
export function contactSheet(width = 1000, height = 600): Uint8Array {
  const row = width * 3 + 1;
  const raw = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * row + 1 + x * 3;
      const gutter = x % 250 < 6 || y % 200 < 6;
      const cell = Math.floor(x / 250) + 4 * Math.floor(y / 200);
      const hue = (cell * 47) % 360;
      const lift = ((x % 250) / 250) * 90;
      raw[at] = gutter ? 24 : (Math.abs(Math.sin((hue * Math.PI) / 180)) * 160 + lift) & 255;
      raw[at + 1] = gutter ? 24 : (Math.abs(Math.sin(((hue + 120) * Math.PI) / 180)) * 160 + lift / 2) & 255;
      raw[at + 2] = gutter ? 24 : (Math.abs(Math.sin(((hue + 240) * Math.PI) / 180)) * 160 + ((y % 200) / 200) * 60) & 255;
    }
  }
  // zlib with stored blocks of at most 65535 bytes
  const z: number[] = [0x78, 0x01];
  for (let at = 0; at < raw.length; at += 65535) {
    const block = raw.subarray(at, Math.min(raw.length, at + 65535));
    const last = at + 65535 >= raw.length ? 1 : 0;
    z.push(last, block.length & 255, block.length >>> 8, ~block.length & 255, (~block.length >>> 8) & 255);
    for (const b of block) z.push(b);
  }
  let a = 1;
  let b = 0;
  for (const v of raw) {
    a = (a + v) % 65521;
    b = (b + a) % 65521;
  }
  z.push(...be32(((b << 16) | a) >>> 0));
  const chunk = (type: string, data: Uint8Array | number[]): number[] => {
    const body = Uint8Array.from([...Array.from(type, (c) => c.charCodeAt(0)), ...data]);
    return [...be32(data.length), ...body, ...be32(crc32(body))];
  };
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk("IHDR", [...be32(width), ...be32(height), 8, 2, 0, 0, 0]),
    ...chunk("IDAT", z),
    ...chunk("IEND", []),
  ]);
}

/** Which bytes a picture of the scripted transcript is, by `<line>:<n>`. */
const BYTES: Readonly<Record<string, string>> = {
  "21:1": SUNSET,
  "21:2": CHECKER,
  "32:1": STRIPES,
  "41:1": SUNSET,
  "50:4": CHECKER,
  "51:1": STRIPES,
  // what a SendUserFile call handed over (the `gallery` scenario): seven pictures in one call, two in the next
  "63:1": SUNSET,
  "63:2": CHECKER,
  "63:3": STRIPES,
  "63:4": SUNSET,
  "63:5": CHECKER,
  "63:6": STRIPES,
  "63:7": SUNSET,
  "66:1": CHECKER,
  "66:2": STRIPES,
};

/** The answers of the scripted host to `picture`: a host of its own, so a second asked-for picture that fails once remembers it did. */
/** Line 50's fifth picture: a contact sheet of real size that loads, part by part, like the rest. */
const BIG_KEY = "50:5";
let big: Uint8Array | undefined;

export function createPictureHost(): (line: number, n: number, part: number) => FilePart {
  const asked = new Set<string>();
  return (line, n, part) => {
    const key = `${line}:${n}`;
    if (key === "50:1") return { ok: false, code: "not_found" };
    if (key === "50:2") return { ok: false, code: "failed" };
    if (key === "50:3") return { ok: false, code: "too_large" };
    // the first ask fails, so the tile says so and a tap tries again
    if (key === "51:1" && !asked.has(key)) {
      asked.add(key);
      return { ok: false, code: "failed" };
    }
    // the big contact sheet is made once, when first asked for
    const data = BYTES[key];
    if (data === undefined && key !== BIG_KEY) return { ok: false, code: "not_found" };
    const bytes = key === BIG_KEY ? (big ??= contactSheet()) : fromBase64(data as string);
    const parts = Math.max(1, Math.ceil(bytes.length / REMOTE_FILE_PART_BYTES));
    if (part < 1 || part > parts) return { ok: false, code: "failed", detail: "part" };
    return {
      ok: true,
      name: `picture-${n}.png`,
      size: bytes.length,
      part,
      parts,
      data: encodeBase64url(bytes.subarray((part - 1) * REMOTE_FILE_PART_BYTES, part * REMOTE_FILE_PART_BYTES)),
    };
  };
}
