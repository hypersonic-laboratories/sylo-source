import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";
import { composerStep } from "./composer-size";

describe("the composer's height as the list hears it", () => {
  it("is nothing at the height it had, or at 0 (a hidden tab)", () => {
    expect(composerStep(120, 120)).toBeNull();
    expect(composerStep(120, 0)).toBeNull();
    expect(composerStep(0, 0)).toBeNull();
  });

  it("says when it grew, and not for a rounding", () => {
    expect(composerStep(0, 64)).toEqual({ height: 64, grew: true });
    expect(composerStep(64, 90)).toEqual({ height: 90, grew: true });
    expect(composerStep(90, 64)).toEqual({ height: 64, grew: false });
    expect(composerStep(64, 64.5)).toEqual({ height: 64.5, grew: false });
  });
});

// A dock above the composer that laid itself out again and again (two heights, about eight times a second) rendered the whole chat list each time through
// the composer's height kept as state: about 90 ms of the JavaScript thread per layout on an Android phone, taps and tab switches waiting behind it.
describe("the chat list does not render for a layout of its composer", () => {
  const code = readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8")
    .split("\n")
    .filter((line: string) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");

  it("keeps no state set from the composer's layout", () => {
    expect(code).not.toMatch(/\[\s*composer\w*\s*,\s*setComposer\w*\s*\]\s*=\s*useState/);
    expect(code).not.toMatch(/setComposer\w*\(/);
    expect(code).toMatch(/onLayout=\{onComposerLayout\}/);
  });

  it("hears the composer's layout through composerStep", () => {
    const handler = code.slice(code.indexOf("const onComposerLayout"), code.indexOf("const onComposerLayout") + 400);
    expect(handler).toMatch(/composerStep\(/);
    expect(handler).not.toMatch(/\bset[A-Z]\w*\(/);
  });
});
