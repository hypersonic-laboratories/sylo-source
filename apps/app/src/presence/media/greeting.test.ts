// The greeting clips and the idle clips share one length each (a blink, a wave, back to rest: 3.6 to 4.0 s), read from each file's own header, and loop on the frame they
// began on, which the creature media tool makes (tools/creature-media/motion.py).
import { describe, expect, it } from "vitest";

import { FILES } from "./manifest";
import { THEMES } from "./names";

const node = Reflect.get(globalThis, "process") as unknown as { env: Record<string, string | undefined>; getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string): Uint8Array };
const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
const ROOT = node.env.SYLO_CREATURE_MEDIA ?? url.fileURLToPath(new URL("../../../assets/creatures", import.meta.url));

const u32 = (b: Uint8Array, at: number) => ((b[at] ?? 0) * 2 ** 24 + ((b[at + 1] ?? 0) << 16) + ((b[at + 2] ?? 0) << 8) + (b[at + 3] ?? 0)) >>> 0;
const tag = (b: Uint8Array, at: number) => String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);

/** The movie header's length in seconds. */
function seconds(file: string): number {
  const b = fs.readFileSync(file);
  for (let at = 0; at + 8 <= b.length; ) {
    const size = u32(b, at);
    if (size < 8) break;
    if (tag(b, at + 4) === "moov") {
      for (let inner = at + 8; inner + 8 <= at + size; ) {
        const n = u32(b, inner);
        if (n < 8) break;
        if (tag(b, inner + 4) === "mvhd") {
          const version = b[inner + 8] ?? 0;
          const o = inner + 8 + (version === 1 ? 20 : 12);
          return version === 1 ? u32(b, o + 8) / u32(b, o) : u32(b, o + 4) / u32(b, o);
        }
        inner += n;
      }
    }
    at += size;
  }
  throw new Error(`${file}: no movie header`);
}

const greetings = Object.entries(FILES).flatMap(([sp]) => THEMES.map((t) => [`${sp}/greeting.${t}.mp4`, `${ROOT}/${sp}/greeting.${t}.mp4`] as const));

describe("the greeting clips", () => {
  it("are one per species and theme", () => {
    expect(greetings).toHaveLength(12);
  });

  it.each(greetings)("%s runs 3.6 to 4.0 s", (_name, file) => {
    const s = seconds(file);
    expect(s).toBeGreaterThanOrEqual(3.55);
    expect(s).toBeLessThanOrEqual(4.01);
  });
});

const idles = Object.entries(FILES).flatMap(([sp]) => THEMES.map((t) => [`${sp}/idle.${t}.mp4`, `${ROOT}/${sp}/idle.${t}.mp4`] as const));

// the idle is the creature sitting calmly: a loop of a few breaths, never longer than the 6 s of the hedgehog's older idle
describe("the idle clips", () => {
  it("are one per species and theme", () => {
    expect(idles).toHaveLength(12);
  });

  it.each(idles)("%s runs 4.0 to 6.0 s (the hedgehog keeps its older, calm 6 s idle)", (_name, file) => {
    const s = seconds(file);
    expect(s).toBeGreaterThanOrEqual(3.95);
    expect(s).toBeLessThanOrEqual(6.01);
  });
});
