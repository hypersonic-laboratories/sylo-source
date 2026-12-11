// The sealed Emergency Kit opens from a press as well as a drag: a tap or a click, Enter or Space on the focused button (the web ignores
// accessibilityActions, so the activate action alone left a click and the keyboard with nothing to do), and VoiceOver's activate. All of
// them run the one `open()`. The app's tests have no renderer, so this reads what Envelope.tsx wires, and runs the key table.
import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";
import { opensEnvelope } from "./envelope-open";

const source = readFileSync(new URL("./Envelope.tsx", import.meta.url), "utf8")
  .split("\n")
  .filter((line: string) => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .join("\n");

describe("what opens a sealed envelope from the keyboard", () => {
  it("is Enter and Space, as for any button, and no other key", () => {
    for (const key of ["Enter", " ", "Spacebar"]) expect(opensEnvelope(key), key).toBe(true);
    for (const key of ["Tab", "Escape", "a", "ArrowLeft", "Shift", ""]) expect(opensEnvelope(key), key).toBe(false);
  });
});

describe("the envelope's one open()", () => {
  it("is the whole peel, defined once, and nothing else starts it", () => {
    expect(source.match(/const open = \(\) => \{/g)).toHaveLength(1);
    // the peel to the end is written in `open` alone: the release's own spring and the activate action no longer carry a copy
    expect(source.match(/withTiming\(end, \{ duration: ms\(duration\.slow\)/g)).toHaveLength(1);
  });

  it("is run by VoiceOver's activate action", () => {
    expect(source).toMatch(/accessibilityActions=\{\[\{ name: "activate" \}\]\}/);
    expect(source).toMatch(/actionName === "activate"\) open\(\)/);
  });

  it("is run by a tap or a click, composed after the pan so a drag never also taps", () => {
    expect(source).toMatch(/useTapGesture\(\{[^}]*onActivate: \(\) => \{\s*"worklet";\s*scheduleOnRN\(open\);/);
    expect(source).toMatch(/useExclusiveGestures\(pan, tap\)/);
    expect(source).toMatch(/<GestureDetector gesture=\{gesture\}>/);
  });

  it("is run by Enter and Space on the focused button, on the web", () => {
    expect(source).toMatch(/Platform\.OS === "web"/);
    expect(source).toMatch(/tabIndex: 0/);
    expect(source).toMatch(
      /onKeyDown: \(e: \{ key: string; preventDefault: \(\) => void \}\) => \{\s*if \(!opensEnvelope\(e\.key\)\) return;\s*e\.preventDefault\(\);\s*open\(\);/,
    );
  });
});
