// The filmed set is whole and small: every species that has any media has every state, the guard still, the wave, the greeting and every transition,
// in both themes and cut out (clear); every file listed is on disk and every file on disk is listed; and each file is within its size budget.
// SYLO_CREATURE_MEDIA points the test at a set kept outside the repository (tools/creature-media/manifest.mjs --root), as it does Metro.
import { describe, expect, it } from "vitest";

import { FILES } from "./manifest";
import { GREETING, HATCH, LOOPS, ONE_SHOTS, STILL_ONLY, THEMES, TRANSITIONS } from "./names";

// the app's tests have no Node types: the few calls this one makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { env: Record<string, string | undefined>; getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  existsSync(path: string): boolean;
  readFileSync(path: string, encoding?: "utf8"): Uint8Array & string;
  readdirSync(path: string): string[];
  statSync(path: string): { isDirectory(): boolean; size: number };
};
const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
const { existsSync, readdirSync, statSync } = fs;
const join = (...parts: string[]) => parts.join("/");

const ROOT = node.env.SYLO_CREATURE_MEDIA ?? url.fileURLToPath(new URL("../../../assets/creatures", import.meta.url));

const KB = 1024;
/** Bytes each kind of file may take: the whole set across six creatures has to stay near 18 MB. */
// the greeting is 4 s encoded to loop exactly (constant quality, so the last frame is the first): the hedgehog's spines cost it a little more
// the hatch (cut out only) is a 3.7 s burst and spin, played once ever: it takes a loop's budget
const BUDGET = { loop: 90 * KB, once: 50 * KB, greeting: 60 * KB, hatch: 90 * KB, still: 25 * KB };
/** A clear file holds two pictures (colour over transparency, ./ClearClip.native.tsx) and replaces a light and a dark one: twice the budget. */
const CLEAR = 2;

function budgetFor(file: string): number {
  const times = file.includes(".clear.") ? CLEAR : 1;
  if (file.endsWith(".webp")) return BUDGET.still * times;
  const clip = file.split(".")[0] ?? "";
  if (clip === GREETING) return BUDGET.greeting * times;
  if (clip === HATCH) return BUDGET.hatch * times;
  return ((LOOPS as readonly string[]).includes(clip) ? BUDGET.loop : BUDGET.once) * times;
}

/** What a species with any media must have, per theme. */
function required(): string[] {
  const need: string[] = [];
  for (const theme of [...THEMES, "clear"]) {
    for (const loop of LOOPS) need.push(`${loop}.${theme}.mp4`, `${loop}.${theme}.webp`);
    for (const still of STILL_ONLY) need.push(`${still}.${theme}.webp`);
    need.push(`wave.${theme}.mp4`, `${GREETING}.${theme}.mp4`);
    for (const t of TRANSITIONS) need.push(`${t}.${theme}.mp4`);
  }
  return need;
}

const species = Object.entries(FILES);

describe("the filmed creatures' manifest", () => {
  it("lists every file on disk, and only those", () => {
    const onDisk: Record<string, string[]> = {};
    if (existsSync(ROOT)) {
      for (const sp of readdirSync(ROOT)) {
        if (!statSync(join(ROOT, sp)).isDirectory()) continue;
        const files = readdirSync(join(ROOT, sp))
          .filter((f) => /\.(mp4|webp)$/.test(f))
          .sort();
        if (files.length > 0) onDisk[sp] = files;
      }
    }
    expect(Object.fromEntries(species.map(([sp, files]) => [sp, [...(files ?? [])]]))).toEqual(onDisk);
  });

  it.each(species)("has every clip and still %s needs", (_sp, files) => {
    const have = new Set(files);
    expect(required().filter((f) => !have.has(f))).toEqual([]);
  });

  it.each(species)("names only clips the app knows, for %s", (_sp, files) => {
    const known = new Set<string>([...LOOPS, ...STILL_ONLY, ...ONE_SHOTS, ...TRANSITIONS]);
    const unknown = (files ?? []).map((f) => f.split(".")[0] ?? "").filter((clip) => !known.has(clip));
    expect(unknown).toEqual([]);
  });

  it.each(species)("keeps %s within the size budget", (sp, files) => {
    const over = (files ?? [])
      .map((f) => ({ f, bytes: statSync(join(ROOT, sp, f)).size, budget: budgetFor(f) }))
      .filter((x) => x.bytes > x.budget)
      .map((x) => `${x.f}: ${Math.ceil(x.bytes / KB)} KB > ${x.budget / KB} KB`);
    expect(over).toEqual([]);
  });
});

describe("the greeting", () => {
  it("is one clip per theme, and one cut out, for each of the six default creatures", () => {
    expect(species.map(([sp]) => sp).sort()).toEqual(["bear", "bunny", "fox", "hedgehog", "owl", "penguin"]);
    for (const [, files] of species) {
      expect((files ?? []).filter((f) => f.startsWith(`${GREETING}.`) && f.endsWith(".mp4")).sort()).toEqual([
        `${GREETING}.clear.mp4`,
        `${GREETING}.dark.mp4`,
        `${GREETING}.light.mp4`,
      ]);
    }
  });

  it("has no still: it is a one-shot, so it takes the greeting budget", () => {
    expect(budgetFor(`${GREETING}.light.mp4`)).toBe(BUDGET.greeting);
  });
});

describe("the WebM twins (tools/creature-media/webm.py), which the Linux desktop app plays because its web view has no H.264 decoder", () => {
  const mp4s = species.flatMap(([sp, files]) => (files ?? []).filter((f) => f.endsWith(".mp4")).map((f) => [sp, f] as const));
  const twins = fs.readFileSync(url.fileURLToPath(new URL("./twins.ts", import.meta.url)), "utf8");

  it("gives every mp4 a twin beside it, listed in twins.ts", () => {
    expect(mp4s.length).toBeGreaterThan(0);
    const without = mp4s.filter(([sp, f]) => !existsSync(join(ROOT, sp, f.replace(/\.mp4$/, ".webm")))).map(([sp, f]) => `${sp}/${f}`);
    expect(without).toEqual([]);
    for (const [sp, f] of mp4s) expect(twins).toContain(`require("@/assets/creatures/${sp}/${f.replace(/\.mp4$/, ".webm")}")`);
  });

  it.each(mp4s)("%s %s has a VP9 WebM twin of one track within twice the mp4's budget", (sp, f) => {
    const file = join(ROOT, sp, f.replace(/\.mp4$/, ".webm"));
    const bytes = fs.readFileSync(file) as Uint8Array;
    // EBML magic, DocType "webm" and the VP9 codec id
    expect([...bytes.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    const head = String.fromCharCode(...bytes.subarray(0, 4096));
    expect(head).toContain("webm");
    expect(head).toContain("V_VP9");
    expect(bytes.length).toBeLessThanOrEqual(2 * budgetFor(f));
  });
});
