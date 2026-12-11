import { describe, expect, it } from "vitest";
import { CHROME_CONFIG_BOUNDS, COPY_KEYS, readChromeConfig } from "./chrome-config.ts";

describe("readChromeConfig", () => {
  it("keeps what is in bounds, and nothing else", () => {
    const config = {
      tabs: { max: 5, opensPerMinute: 10, idleCloseMs: 120_000 },
      group: { title: "Sylo", color: "blue" },
      debugger: { idleDetachMs: 6000, wakeStepMs: 5000, loadHoldMs: 30_000, commandTimeoutMs: 10_000 },
      view: { quality: 60, maxEdge: 1024, frameGapMs: 100 },
      copy: { tagline: "Let your Sylo control your browser." },
    };
    expect(readChromeConfig(config)).toEqual(config);
  });

  it("is empty for anything that is not an object", () => {
    for (const raw of [undefined, null, 7, "x", [], [{ tabs: { max: 5 } }]]) {
      expect(readChromeConfig(raw)).toEqual({});
    }
  });

  it("drops a number outside its bounds rather than clamping it, at both ends", () => {
    for (const [group, bounds] of Object.entries({
      tabs: CHROME_CONFIG_BOUNDS.tabs,
      debugger: CHROME_CONFIG_BOUNDS.debugger,
      view: CHROME_CONFIG_BOUNDS.view,
    })) {
      for (const [name, [low, high]] of Object.entries(bounds)) {
        expect(readChromeConfig({ [group]: { [name]: low } })).toEqual({ [group]: { [name]: low } });
        expect(readChromeConfig({ [group]: { [name]: high } })).toEqual({ [group]: { [name]: high } });
        expect(readChromeConfig({ [group]: { [name]: (low as number) - 1 } })).toEqual({});
        expect(readChromeConfig({ [group]: { [name]: (high as number) + 1 } })).toEqual({});
        expect(readChromeConfig({ [group]: { [name]: Number.NaN } })).toEqual({});
        expect(readChromeConfig({ [group]: { [name]: `${low}` } })).toEqual({});
      }
    }
  });

  it("holds text to the product's rules: no em dash, and none of the words agent, assistant or bot", () => {
    for (const tagline of ["a \u2014 b", "an agent", "Assistant", "bot", "bots"]) {
      expect(readChromeConfig({ copy: { tagline } })).toEqual({});
    }
    expect(readChromeConfig({ copy: { tagline: "Botany" } })).toEqual({ copy: { tagline: "Botany" } });
  });

  it("drops members it does not know", () => {
    expect(readChromeConfig({ eval: "1", tabs: { max: 5, extra: 1 }, copy: { "pairing.title": "x", tagline: "hi" } })).toEqual({
      tabs: { max: 5 },
      copy: { tagline: "hi" },
    });
  });

  it("holds a line to its length, and refuses control characters and line separators", () => {
    expect(readChromeConfig({ group: { title: `Sylo${"x".repeat(20)}` } })).toEqual({ group: { title: `Sylo${"x".repeat(20)}` } });
    expect(readChromeConfig({ group: { title: `Sylo${"x".repeat(21)}` } })).toEqual({});
    expect(readChromeConfig({ group: { title: "Gmail" } })).toEqual({});
    expect(readChromeConfig({ group: { title: "Sylo\u2014x" } })).toEqual({});
    expect(readChromeConfig({ group: { title: "" } })).toEqual({});
    expect(readChromeConfig({ group: { title: "a\nb" } })).toEqual({});
    expect(readChromeConfig({ group: { title: "a\u2028b" } })).toEqual({});
    expect(readChromeConfig({ group: { title: "a\u0000b" } })).toEqual({});
    expect(readChromeConfig({ group: { title: " a" } })).toEqual({});
    expect(readChromeConfig({ group: { color: "pink" } })).toEqual({ group: { color: "pink" } });
    expect(readChromeConfig({ group: { color: "teal" } })).toEqual({});
  });

  it("has a closed set of popup lines, none of them for a pairing's approval, the connection's standing, or the Disconnect and Undo buttons", () => {
    expect(COPY_KEYS.filter((key) => /pairing|approve|code|standing|button/.test(key))).toEqual([]);
  });
});
