// Every clip decodes on Android's decoders, hardware and the emulator's: H.264 Baseline, Main or High at level 4.0 or lower, 4:2:0, 8 bit, the
// size the app draws it at, one video track and no audio. The test reads each file's own headers (the avcC box, the SPS in it, the track
// header), so a clip from a new tool or setting that a phone refuses fails here, not as a black disc on a device.
import { describe, expect, it } from "vitest";

import { FILES } from "./manifest";

const node = Reflect.get(globalThis, "process") as unknown as { env: Record<string, string | undefined>; getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string): Uint8Array };
const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
const ROOT = node.env.SYLO_CREATURE_MEDIA ?? url.fileURLToPath(new URL("../../../assets/creatures", import.meta.url));

const SIZE = 540;
const PROFILES = new Set([66, 77, 100]); // Baseline, Main, High
const MAX_LEVEL = 40; // level 4.0
const MAX_REFS = 16;

type Head = { profile: number; level: number; chroma: number; bitDepth: number; refs: number; width: number; height: number; tracks: number };

const u32 = (b: Uint8Array, at: number) => ((b[at] ?? 0) * 2 ** 24 + ((b[at + 1] ?? 0) << 16) + ((b[at + 2] ?? 0) << 8) + (b[at + 3] ?? 0)) >>> 0;
const tag = (b: Uint8Array, at: number) => String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);

/** The boxes in [start, end) as [type, bodyStart, end]. */
function boxes(b: Uint8Array, start: number, end: number): [string, number, number][] {
  const out: [string, number, number][] = [];
  let at = start;
  while (at + 8 <= end) {
    const size = u32(b, at);
    if (size < 8) break;
    out.push([tag(b, at + 4), at + 8, Math.min(at + size, end)]);
    at += size;
  }
  return out;
}

function find(b: Uint8Array, start: number, end: number, path: string[]): [number, number] | null {
  const [head, ...rest] = path;
  for (const [type, body, stop] of boxes(b, start, end)) {
    if (type !== head) continue;
    if (rest.length === 0) return [body, stop];
    const inner = find(b, body, stop, rest);
    if (inner) return inner;
  }
  return null;
}

/** A bit reader with Exp-Golomb, for the SPS (emulation-prevention bytes removed first). */
function reader(rbsp: number[]) {
  let pos = 0;
  const bit = () => ((rbsp[pos >> 3] ?? 0) >> (7 - (pos++ & 7))) & 1;
  const bits = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + bit();
    return v;
  };
  const ue = () => {
    let zeros = 0;
    while (bit() === 0 && zeros < 32) zeros++;
    return 2 ** zeros - 1 + bits(zeros);
  };
  const se = () => {
    const k = ue();
    return k % 2 ? (k + 1) / 2 : -k / 2;
  };
  return { bit, bits, ue, se };
}

function head(file: string): Head {
  const b = fs.readFileSync(file);
  const moov = find(b, 0, b.length, ["moov"]);
  if (!moov) throw new Error(`${file}: no moov`);
  const tracks = boxes(b, moov[0], moov[1]).filter(([t]) => t === "trak").length;
  const tkhd = find(b, moov[0], moov[1], ["trak", "tkhd"]);
  const avcC = find(b, moov[0], moov[1], ["trak", "mdia", "minf", "stbl", "stsd"]);
  if (!tkhd || !avcC) throw new Error(`${file}: no track header or sample description`);
  const version = b[tkhd[0]] ?? 0;
  const at = tkhd[0] + (version === 1 ? 88 : 76); // width and height, 16.16 fixed point, at the end of the header
  // stsd: 8 bytes (version/flags, entry count), then the avc1 entry (78 bytes of visual sample entry) and its child boxes
  const entryStart = avcC[0] + 8 + 8;
  const avcBox = boxes(b, entryStart + 78, avcC[1]).find(([t]) => t === "avcC");
  if (!avcBox) throw new Error(`${file}: no avcC`);
  const c = avcBox[1];
  const spsLen = ((b[c + 6] ?? 0) << 8) | (b[c + 7] ?? 0);
  const nal = Array.from(b.subarray(c + 8 + 1, c + 8 + spsLen)); // skips the NAL header byte
  const rbsp: number[] = [];
  for (let i = 0; i < nal.length; i++) {
    if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) continue;
    rbsp.push(nal[i] ?? 0);
  }
  const r = reader(rbsp);
  const profile = r.bits(8);
  r.bits(8);
  const level = r.bits(8);
  r.ue();
  let chroma = 1;
  let bitDepth = 8;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    chroma = r.ue();
    if (chroma === 3) r.bit();
    bitDepth = r.ue() + 8;
    r.ue();
    r.bit();
    if (r.bit()) throw new Error(`${file}: scaling matrices are not read by this test`);
  }
  r.ue(); // log2_max_frame_num_minus4
  const pocType = r.ue();
  if (pocType === 0) r.ue();
  else if (pocType === 1) {
    r.bit();
    r.se();
    r.se();
    const n = r.ue();
    for (let i = 0; i < n; i++) r.se();
  }
  return { profile, level, chroma, bitDepth, refs: r.ue(), width: u32(b, at) >>> 16, height: u32(b, at + 4) >>> 16, tracks };
}

const clips = Object.entries(FILES).flatMap(([sp, files]) =>
  (files ?? []).filter((f) => f.endsWith(".mp4")).map((f) => [`${sp}/${f}`, `${ROOT}/${sp}/${f}`] as const),
);

describe("the clips' encoding", () => {
  it("covers every clip in the manifest", () => {
    expect(clips.length).toBeGreaterThan(0);
  });

  it("reads a clip's own headers", () => {
    // a pill clip (a clear one is stacked: twice as tall)
    const [, file] = clips.find(([name]) => !name.includes(".clear.")) ?? ["", ""];
    expect(head(file)).toMatchObject({ profile: 77, chroma: 1, bitDepth: 8, width: SIZE, height: SIZE, tracks: 1 });
  });

  it.each(clips)("%s is Android-safe H.264", (name, file) => {
    const h = head(file);
    expect(PROFILES.has(h.profile)).toBe(true);
    expect(h.level).toBeLessThanOrEqual(MAX_LEVEL);
    expect(h.chroma).toBe(1);
    expect(h.bitDepth).toBe(8);
    expect(h.refs).toBeLessThanOrEqual(MAX_REFS);
    // a clear clip stacks its colour over its transparency: twice as tall
    expect([h.width, h.height]).toEqual([SIZE, name.includes(".clear.") ? 2 * SIZE : SIZE]);
    expect(h.tracks).toBe(1);
  });
});
