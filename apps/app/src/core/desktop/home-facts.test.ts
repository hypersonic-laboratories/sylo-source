// What the desktop app says of this computer for holding your Sylo, read strictly from its scheme's `home/facts`.
import { describe, expect, it } from "vitest";
import { askHostFacts, readHostFacts, systemOf } from "./home-facts.ts";
import type { Door } from "./native-door.ts";

describe("home/facts", () => {
  it("reads a Mac's facts, and anything else as no Mac", () => {
    expect(readHostFacts({ mac: true, macos: 15, hardware: true, channel: false })).toEqual({ mac: true, macos: 15, hardware: true, channel: false });
    expect(readHostFacts({ mac: false })).toEqual({ mac: false, macos: 0, hardware: false, channel: false });
  });

  it("reads a PC's facts beside mac false, and a window that says neither as no computer at all", () => {
    expect(readHostFacts({ mac: false, windows: 26200, hardware: true, channel: true })).toEqual({
      mac: false,
      macos: 0,
      windows: 26200,
      hardware: true,
      channel: true,
    });
    expect(readHostFacts({ mac: false, windows: 19045, hardware: false, channel: false })).toEqual({
      mac: false,
      macos: 0,
      windows: 19045,
      hardware: false,
      channel: false,
    });
    expect(readHostFacts({ mac: false })?.windows).toBeUndefined();
  });

  it("names the system the words name: a Mac, a PC, and nothing for Linux or no answer", () => {
    expect(systemOf(readHostFacts({ mac: true, macos: 15, hardware: true, channel: true }))).toBe("mac");
    expect(systemOf(readHostFacts({ mac: false, windows: 26200, hardware: false, channel: false }))).toBe("pc");
    expect(systemOf(readHostFacts({ mac: false }))).toBeUndefined();
    expect(systemOf(undefined)).toBeUndefined();
  });

  it("is no answer when it doesn't read", () => {
    for (const value of [
      undefined,
      null,
      [],
      {},
      { mac: "yes" },
      { mac: true },
      { mac: true, macos: -1, hardware: true, channel: true },
      { mac: true, macos: 14.5, hardware: true, channel: true },
      { mac: false, windows: "26200", hardware: true, channel: true },
      { mac: false, windows: -1, hardware: true, channel: true },
      { mac: false, windows: 26200.5, hardware: true, channel: true },
      { mac: false, windows: null, hardware: true, channel: true },
      { mac: false, windows: 26200 },
      { mac: false, windows: 26200, hardware: "yes", channel: true },
      { mac: false, windows: 26200, hardware: true, channel: 1 },
    ]) {
      expect(readHostFacts(value)).toBeUndefined();
    }
  });

  it("asks the app's own scheme once, and takes a refusal or a broken answer as none", () => {
    const asked: string[] = [];
    const door: Door = (path) => {
      asked.push(path);
      return { status: 200, text: JSON.stringify({ mac: true, macos: 14, hardware: true, channel: true }) };
    };
    expect(askHostFacts(door)).toEqual({ mac: true, macos: 14, hardware: true, channel: true });
    expect(asked).toEqual(["home/facts"]);
    expect(askHostFacts(undefined)).toBeUndefined();
    expect(askHostFacts(() => ({ status: 404, text: "" }))).toBeUndefined();
    expect(askHostFacts(() => ({ status: 200, text: "not json" }))).toBeUndefined();
    expect(
      askHostFacts(() => {
        throw new Error("refused");
      }),
    ).toBeUndefined();
  });
});
