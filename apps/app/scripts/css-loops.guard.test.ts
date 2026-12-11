import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// No CSS animation loops behind the person's back. A Reanimated CSS animation with `animationIterationCount: "infinite"` runs on the UI thread every frame for as
// long as its view is mounted, on a tab that is not in front too (tabs stay mounted). Feed's picture bones breathed whatever their state: after one visit to Feed,
// 20 view updates a frame and the UI thread near 45% busy on every other page of the Xiaomi (perf-audit, xiaomi/exp2). A file that loops one forever must
// gate it with a motion gate (`useAmbientMotion`, `useLivingMotion`: Reduce Motion, background, the screen not in front) and its own "something to wait on".
// This reads the app's source.

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "dev" ? [] : sources(path);
    }
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

/** Files that loop a CSS animation with a gate this scan cannot see, and why it holds. */
const GATED_ELSEWHERE: Record<string, string> = {
  // the caller passes its ambient gate as `running`, and the animations are paused (animationPlayState) when it is false
  "features/onboarding/autonomy/Aurora.tsx": "running prop",
  // the caret blinks only while its field has the focus (`visible`), which is a field on the screen in front with the keyboard up
  "ui/CodeField.tsx": "focused field",
};

const LOOP = /animationIterationCount:\s*["']infinite["']/;
const GATE = /\buse(Ambient|Living)Motion\(/;

/** The files that loop a CSS animation forever with no motion gate in them, as their paths under src/. */
export function ungatedLoops(files: readonly { name: string; text: string }[]): string[] {
  return files.filter((f) => LOOP.test(f.text) && !GATE.test(f.text) && !(f.name in GATED_ELSEWHERE)).map((f) => f.name);
}

describe("no CSS animation loops behind the person's back", () => {
  const files = sources(SRC).map((path) => ({ name: relative(SRC, path), text: readFileSync(path, "utf8") }));

  it("sees the files it should (a scan that finds nothing proves nothing)", () => {
    const looping = files.filter((f) => LOOP.test(f.text)).map((f) => f.name);
    for (const name of ["features/feed/FeedPictures.tsx", "features/chat/ui/parts.tsx", "fx/Stars.tsx"]) {
      expect(looping).toContain(name);
    }
  });

  it("gates every infinite CSS animation with a motion gate", () => {
    expect(ungatedLoops(files)).toEqual([]);
  });

  it("names a file that loops with only Reduce Motion read", () => {
    const loop = 'const s = reduced ? null : { animationName: X, animationIterationCount: "infinite" };';
    expect(ungatedLoops([{ name: "a.tsx", text: `const reduced = useReducedMotion();\n${loop}` }])).toEqual(["a.tsx"]);
    expect(ungatedLoops([{ name: "a.tsx", text: `const on = useAmbientMotion(waiting);\n${loop}` }])).toEqual([]);
    expect(ungatedLoops([{ name: "a.tsx", text: "const s = { animationIterationCount: 2 };" }])).toEqual([]);
  });

  it("keeps the files it excuses real", () => {
    for (const name of Object.keys(GATED_ELSEWHERE)) {
      expect(files.some((f) => f.name === name && LOOP.test(f.text))).toBe(true);
    }
  });
});
