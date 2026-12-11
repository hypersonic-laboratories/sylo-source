import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Motion is one gate (src/design/useReducedMotion.ts): the system's Reduce Motion and the person's own Look `motion` are read together there and nowhere
// else, so a choice of Full or Reduced in Settings reaches every loop on every platform. A loop that asked the system on its own (AccessibilityInfo, a
// media query) would hold still under Reduce Motion whatever the person chose, which is how the avatar and the typing dots stayed still on a Mac with Reduce
// Motion on. This reads the app's source: no file but the gate may ask the system, and the stylesheets ask the page's root attribute the gate sets.

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sources(path);
    }
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

const files = sources(SRC).map((path) => ({ name: relative(SRC, path), text: readFileSync(path, "utf8") }));
const text = (name: string) => files.find((f) => f.name === name)?.text ?? "";

const GATE = "design/useReducedMotion.ts";
/** What asks the system for Reduce Motion, or takes Reanimated's own reading of it. */
const ASKS_SYSTEM = [
  /\bisReduceMotionEnabled\b/,
  /\breduceMotionChanged\b/,
  /prefers-reduced-motion/,
  /\buseReducedMotion\b[^;]*from "react-native-reanimated"/,
];
/** The one file outside the gate that still asks: an unrouted onboarding sketch, held below to stay unrouted. */
const UNROUTED = "core/avatar/avatar.tsx";

describe("one motion gate", () => {
  it("sees the files it should (a scan that finds nothing proves nothing)", () => {
    const names = files.map((f) => f.name);
    for (const name of [
      GATE,
      UNROUTED,
      "fx/TypingWave.tsx",
      "fx/Sky.web.tsx",
      "nav/sylonav/navCss.web.ts",
      "presence/media/FilmedCreature.tsx",
      "state/look.ts",
    ]) {
      expect(names).toContain(name);
    }
    expect(text(GATE)).toContain("isReduceMotionEnabled");
  });

  it("lets no file but the gate ask the system for Reduce Motion", () => {
    const asking = files.filter((f) => f.name !== GATE && f.name !== UNROUTED && ASKS_SYSTEM.some((re) => re.test(f.text))).map((f) => f.name);
    expect(asking).toEqual([]);
  });

  it("holds the one exception to code nothing renders", () => {
    // avatar.tsx is reached only by two screens no route shows; the day one is routed, this fails and its reading moves to the gate
    const reachers = files.filter((f) => /from "[^"]*\/(sign-in-screen|onboarding-screen)"/.test(f.text) && !f.name.startsWith("core/")).map((f) => f.name);
    expect(reachers).toEqual([]);
  });

  it("reads the person's choice with the system's flag, inside the gate", () => {
    expect(text("state/look.ts")).toMatch(/motion: MotionChoice/);
    const gate = text(GATE);
    expect(gate).toMatch(/useLook\(\(l\) => l\.motion\)/);
    expect(gate).toMatch(/motionLevel\(/);
    expect(gate).toContain("dataset.reduceMotion");
  });

  it("keeps the signs that Sylo is here and working on the living gate, which the device's Reduce Motion does not hold still", () => {
    // A Mac with Reduce Motion on: the avatar, the typing dots, the ring round a card that waits on him and a task's spinner all froze on web and desktop,
    // while the phone (Reduce Motion off) moved. Each of these is a sign of life, so it asks `useLivingMotion` (or `useTypingMotion`), never the scenery gate
    for (const name of [
      "presence/media/FilmedCreature.tsx",
      "presence/SyloPresence.tsx",
      "presence/plush/PlushBot.native.tsx",
      "presence/rig/Avatar.native.tsx",
      "presence/rig/AvatarSvg.tsx",
      "fx/Beam.web.tsx",
      "fx/Beam.native.tsx",
      "fx/TypingWave.tsx",
      "fx/StepMark.tsx",
      "fx/PodPulse.web.tsx",
      "fx/PodPulse.native.tsx",
      "fx/ShimmerText.tsx",
      "features/things/ProgressBar.tsx",
      "features/background/TaskGlyph.tsx",
      "features/sylo/YourSyloScreen.tsx",
      "features/call/CallVoice.tsx",
    ]) {
      const source = text(name);
      expect(source, name).toMatch(/useLivingMotion|useTypingMotion|useLivingCalm/);
      expect(source, name).not.toContain("useAmbientMotion");
    }
    // a greeting and a call's rings are signs of life too: they take the person's choice, not the device's flag
    for (const name of ["features/sylo/YourSyloScreen.tsx", "features/call/CallVoice.tsx"]) {
      expect(text(name), name).not.toMatch(/\buseReducedMotion\(/);
    }
    // and the ring's stylesheet does not stop the spin on the root attribute (the device's flag): its own `paused` class is the person's Reduced
    expect(text("fx/Beam.web.tsx")).not.toContain("data-reduce-motion");
  });

  it("gives the web's stylesheets the gate's answer, not a media query of their own", () => {
    for (const name of [
      "fx/Sky.web.tsx",
      "features/sylo/SyloPanel.web.tsx",
      "features/sidechats/SideDrawer.web.tsx",
      "nav/sylonav/navCss.web.ts",
      "nav/sylonav/GlyphMotion.web.tsx",
      "nav/sylonav/ShortcutsDialog.web.tsx",
    ]) {
      expect(text(name), name).toContain(":root[data-reduce-motion]");
      expect(text(name), name).not.toContain("prefers-reduced-motion");
      // and the gate is loaded before the stylesheet exists, so the root attribute is set when its rules first apply
      expect(text(name), name).toMatch(/design\/useReducedMotion"|from "@\/design"/);
    }
  });
});
