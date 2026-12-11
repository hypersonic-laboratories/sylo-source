import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { lateWorkletCaptures } from "./worklet-captures.ts";

// A worklet copies the names it uses where it is written, during render; a function it hands to the JS thread from a later `const` is
// undefined there, and scheduling undefined crashes the app natively (./worklet-captures.ts). The chat crashed after every message that
// way (sending hides the keyboard, and the keyboard's `onEnd` handed over `settledAtEnd` from above its declaration).
const APP_SRC = fileURLToPath(new URL("../../apps/app/src", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" ? [] : sources(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("lateWorkletCaptures", () => {
  it("reports a function handed over above its const", () => {
    const source = [
      "export function List() {",
      "  useKeyboardHandler({",
      "    onEnd: (e) => {",
      '      "worklet";',
      "      if (e.height > 0) scheduleOnRN(revealFocused);",
      "      else scheduleOnRN(settledAtEnd);",
      "    },",
      "  });",
      // biome-ignore lint/security/noSecrets: a line of code in a fixture, which only looks random to the check.
      "  const settledAtEnd = () => requestAnimationFrame(follow);",
      "}",
    ].join("\n");
    expect(lateWorkletCaptures(source)).toEqual([{ name: "settledAtEnd", line: 6, declaredAt: 9 }]);
  });

  it("passes names declared above, function declarations, imports and runOnJS alike", () => {
    const source = [
      'import { haptic } from "@/design";',
      "export function Row() {",
      "  const done = () => setOpen(false);",
      "  let later: () => void = () => {};",
      "  const g = Gesture.Tap().onEnd(() => {",
      '    "worklet";',
      "    scheduleOnRN(done);",
      "    scheduleOnRN(haptic, 'select');",
      // biome-ignore lint/security/noSecrets: a line of code in a fixture, which only looks random to the check.
      "    runOnJS(hoisted)();",
      "    runOnJS(later)();",
      "  });",
      "  function hoisted() {}",
      "}",
    ].join("\n");
    expect(lateWorkletCaptures(source)).toEqual([]);
  });

  it("reports runOnJS of a later let", () => {
    // biome-ignore lint/security/noSecrets: a line of code in a fixture, which only looks random to the check.
    expect(lateWorkletCaptures("runOnJS(close)();\nlet close = () => {};")).toEqual([{ name: "close", line: 1, declaredAt: 2 }]);
  });
});

describe("the app's worklets", () => {
  it("never hand the JS thread a function declared below them", () => {
    const late = sources(APP_SRC).flatMap((path) =>
      lateWorkletCaptures(readFileSync(path, "utf8")).map(
        (each) => `${path.slice(APP_SRC.length + 1)}:${each.line} ${each.name} (declared on ${each.declaredAt})`,
      ),
    );
    expect(late).toEqual([]);
  });
});
