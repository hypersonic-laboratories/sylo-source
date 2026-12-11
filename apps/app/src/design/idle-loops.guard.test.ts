/**
 * Nothing animates at rest unless it is visibly moving. A frame clock that is created awake runs on the UI thread every frame from the moment its
 * component mounts, drawing or not (a screen that is off, a thing that is not loading), so every `useFrameCallback` in the app is created asleep
 * (`autostart` false) and woken through `setActive` by a gate (the ambient or living motion hooks, the screen's focus, `loading`). A looping
 * Reanimated or Animated value (`withRepeat`, `Animated.loop`) is allowed only where it is named here, with why.
 *
 * Held as source: no renderer here can show Android's Choreographer, and the cost of a loop that forgot its gate is a phone that draws all day.
 * Measured on a phone (read only): Chat at rest drew 16 frames a second and 16% of them janky; the culprits were a face video and a Settings glyph,
 * both now quiet (presence/media/surface.idle.test.ts, fx/PodPulse.idle.test.ts).
 */
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the few calls this makes, typed here (as nav/tab-switch-cost.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL, encoding: "utf8"): string;
  readdirSync(path: URL, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
};

const SRC = new URL("../", import.meta.url);

function sources(dir: URL, out: { rel: string; text: string }[] = [], rel = ""): { rel: string; text: string }[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (e.name !== "node_modules") sources(new URL(`${e.name}/`, dir), out, `${rel}${e.name}/`);
    } else if (/\.tsx?$/.test(e.name) && !/\.(test|guard\.test|fixtures)\.tsx?$/.test(e.name)) {
      out.push({ rel: `${rel}${e.name}`, text: fs.readFileSync(new URL(e.name, dir), "utf8") });
    }
  }
  return out;
}

/** Comments may name what is absent: code only. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** The text of each `name(...)` call's arguments, by balanced brackets. */
function calls(text: string, name: string): string[] {
  const out: string[] = [];
  for (let at = text.indexOf(`${name}(`); at !== -1; at = text.indexOf(`${name}(`, at + 1)) {
    if (/[\w$.]/.test(text[at - 1] ?? "") && !text.slice(0, at).endsWith("= ")) continue;
    let depth = 0;
    let i = at + name.length;
    for (; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) break;
    }
    out.push(text.slice(at + name.length + 1, i));
  }
  return out;
}

const all = sources(SRC).filter((f) => !f.rel.startsWith("apps/code/"));

describe("nothing loops at rest", () => {
  it("creates every frame clock asleep and wakes it through setActive", () => {
    const sites = all.flatMap((f) => calls(code(f.text), "useFrameCallback").map((args) => ({ rel: f.rel, args, text: code(f.text) })));
    // the scan finds the clocks that exist (a refactor that renames the hook must update this test, not pass it empty)
    expect(sites.length).toBeGreaterThanOrEqual(12);
    const awake = sites.filter((s) => !/,\s*false\s*$/.test(s.args.trim())).map((s) => s.rel);
    expect(awake).toEqual([]);
    const ungated = sites.filter((s) => !s.text.includes("setActive(")).map((s) => s.rel);
    expect(ungated).toEqual([]);
  });

  it("names every looping animated value, and each reads the motion gate", () => {
    const loops = all.filter((f) => /\bwithRepeat\(|\bAnimated\.loop\(/.test(code(f.text)));
    expect(loops.map((f) => f.rel).sort()).toEqual([
      "dev/LensBench.tsx",
      "dev/lab/PrimitivesLab.tsx",
      // a call's rings, while the call screen is in front
      "features/call/CallVoice.tsx",
      // a picture on its way breathes where it will be
      "features/chat/attachments/Lightbox.tsx",
      // the recording meter
      "features/settings/VoiceWave.tsx",
      // a running task with no number slides a band along its line
      "features/things/ProgressBar.tsx",
    ]);
    // the developer's benches and the lab run only when someone opens them; everything a person meets asks a motion hook (focus, foreground, Reduce Motion)
    const person = loops.filter((f) => !f.rel.startsWith("dev/"));
    const ungated = person.filter((f) => !/useLivingMotion|useAmbientMotion|useTypingMotion|useReducedMotion/.test(code(f.text))).map((f) => f.rel);
    expect(ungated).toEqual([]);
  });
});
