// Settings > Pod: the place row's words in each mode, the rows each mode shows, and the "On this Mac" (or "On this PC") group's visibility.
import { describe, expect, it } from "vitest";
import { type HomeSettings, readHomeSettings } from "../../../core/desktop/home-commands.ts";
import { homePage, sampleHomeRow } from "./model.ts";
import { hereRows, moveIn, POD_WORDS, podMode, podPlace } from "./pod.ts";

const NOW = new Date(2026, 10, 5, 15, 0).getTime();
const SETTINGS: HomeSettings = { storedOn: { volume: "Macintosh HD", folder: "~/Application Support/Sylo" }, keepAwake: true, canKeepAwake: true };
const HOME = { place: "home", done: [] } as const;

describe("podMode", () => {
  it("is the cloud unless this computer's own take-in or this device's chain says a computer holds the Sylo", () => {
    expect(podMode({})).toBe("cloud");
    expect(podMode({ where: { place: "none", done: [] }, view: { where: "cloud", state: "offline" } })).toBe("cloud");
    expect(podMode({ where: { place: "moving", step: "moving", done: [] } })).toBe("cloud");
    expect(podMode({ where: HOME })).toBe("here");
    expect(podMode({ view: { where: "home", state: "asleep" } })).toBe("computer");
  });

  it("is this computer wherever this device's own chain names it, whatever its take-in says or doesn't", () => {
    expect(podMode({ chain: "here", view: { where: "home", state: "online" } })).toBe("here");
    expect(podMode({ chain: "here", where: { place: "none", done: [] } })).toBe("here");
    expect(podMode({ chain: "elsewhere" })).toBe("computer");
    expect(podMode({ chain: "cloud", view: { where: "cloud", state: "offline" } })).toBe("cloud");
  });

  it("follows the sample seeds the page is rendered from", () => {
    const of = (params: { home?: string; where?: string }) => {
      const sample = sampleHomeRow(params);
      return sample === undefined ? "cloud" : podMode({ ...(sample.where ? { where: sample.where } : {}), ...(sample.view ? { view: sample.view } : {}) });
    };
    expect(of({})).toBe("cloud");
    // a Mac's own window says `home` for itself: the page reads it from its take-in, the seed's view is the Mac's chain
    expect(of({ home: "online" })).toBe("computer");
  });
});

describe("podPlace", () => {
  it("says the cloud, this Mac or this PC, and another computer in the design's words", () => {
    expect(podPlace("cloud", "your computer")).toEqual({
      icon: "cloud",
      title: "In the cloud",
      line: "Always on. Stored encrypted, opened only when you allow.",
    });
    expect(podPlace("here", "this Mac")).toEqual({
      icon: "computer",
      title: "On this Mac",
      line: "Stored on this Mac. Your Sylo answers while it is on and online.",
    });
    expect(podPlace("here", "this PC")).toEqual({
      icon: "computer",
      title: "On this PC",
      line: "Stored on this PC. Your Sylo answers while it is on and online.",
    });
    expect(podPlace("computer", "Studio")).toEqual({
      icon: "computer",
      title: "On Studio",
      line: "Stored on Studio. Your Sylo answers while Studio is on and online.",
    });
  });

  it("never says what the design bans", () => {
    const words = [POD_WORDS.cloud, POD_WORDS.here("this PC"), POD_WORDS.computer("Studio")].flatMap((p) => [p.title, p.line]);
    for (const value of Object.values(POD_WORDS)) {
      if (typeof value === "string") words.push(value);
    }
    words.push(POD_WORDS.group("this PC"), POD_WORDS.keepAwake("this PC"), POD_WORDS.moveHere("this PC"));
    for (const word of words) {
      expect(word).not.toMatch(/self-host|server|\bhost|\bagent|assistant|\bbot\b|—/i);
    }
  });
});

describe("the page's rows in each mode", () => {
  const rows = (mode: "cloud" | "here" | "computer") => {
    const view = mode === "here" ? undefined : mode === "computer" ? ({ where: "home", state: "online" } as const) : undefined;
    return homePage({
      ...(mode === "here" ? { where: HOME } : {}),
      ...(view ? { view } : {}),
      computer: mode === "here" ? "this Mac" : "Studio",
      now: NOW,
    });
  };

  it("offers the move to the cloud from the computer that hosts, without the computer from elsewhere, and none in the cloud", () => {
    expect(rows("here").action).toBe("leave");
    expect(rows("computer")).toMatchObject({ action: "drop", button: "Move to the cloud without Studio" });
    expect(rows("cloud").action).toBe("none");
  });

  it("offers a move in only for a Sylo in the cloud, where the build offers computers and nothing is moving in", () => {
    expect(moveIn({ mode: "cloud", mine: true, offered: true })).toBe("here");
    expect(moveIn({ mode: "cloud", mine: false, offered: true })).toBe("computer");
    expect(moveIn({ mode: "cloud", mine: true, offered: false })).toBeUndefined();
    expect(moveIn({ mode: "here", mine: true, offered: true })).toBeUndefined();
    expect(moveIn({ mode: "computer", mine: false, offered: true })).toBeUndefined();
    expect(moveIn({ mode: "cloud", mine: true, offered: true, where: { place: "moving", step: "moving", done: [] } })).toBeUndefined();
    expect(POD_WORDS.moveHere("this PC")).toBe("Move to this PC");
    expect(POD_WORDS.moveLine).toBe("Keep your Sylo on a computer you own");
  });
});

describe("the On this Mac group", () => {
  const MAC = { computer: "this Mac" } as const;
  const PC = { computer: "this PC" } as const;

  it("is not shown without the computer's settings (another computer, the cloud, a phone)", () => {
    expect(hereRows({ settings: undefined, model: "Qwen3 30B", ...MAC })).toEqual([]);
    expect(hereRows({ settings: undefined, model: "Qwen3 30B", ...PC })).toEqual([]);
  });

  it("lists the local model, where it is stored and the awake switch, and no backups, as a computer keeps none", () => {
    expect(hereRows({ settings: SETTINGS, model: "Qwen3 30B", ...MAC })).toEqual([
      { kind: "local", title: "Local model", detail: "Qwen3 30B" },
      { kind: "stored", title: "Stored on", detail: "Macintosh HD" },
      { kind: "awake", title: "Keep this Mac awake", line: "While it is plugged in", value: true },
    ]);
  });

  it("is On this PC on a PC", () => {
    expect(POD_WORDS.group("this PC")).toBe("On this PC");
    const rows = hereRows({ settings: { ...SETTINGS, storedOn: { volume: "C:", folder: "~/AppData/Local/Sylo" } }, model: undefined, ...PC });
    expect(rows).toEqual([
      { kind: "local", title: "Local model", detail: "Not set" },
      { kind: "stored", title: "Stored on", detail: "C:" },
      { kind: "awake", title: "Keep this PC awake", line: "While it is plugged in", value: true },
    ]);
  });

  it("says where a PC keeps it, from the folder Windows writes, which a Mac's reader refused", () => {
    const answer = readHomeSettings({
      ok: true,
      storedOn: { volume: "C:", folder: "~\\AppData\\Local\\im.sylo.desktop\\home" },
      keepAwake: false,
      canKeepAwake: true,
    });
    const settings = answer.ok ? answer : undefined;
    expect(hereRows({ settings, model: "Qwen3 30B", ...PC })).toEqual([
      { kind: "local", title: "Local model", detail: "Qwen3 30B" },
      { kind: "stored", title: "Stored on", detail: "C:" },
      { kind: "awake", title: "Keep this PC awake", line: "While it is plugged in", value: false },
    ]);
  });

  it("says Not set without a local model", () => {
    const rows = hereRows({ settings: { keepAwake: false, canKeepAwake: true }, model: undefined, ...MAC });
    expect(rows[0]).toEqual({ kind: "local", title: "Local model", detail: "Not set" });
    expect(rows[1]).toEqual({ kind: "stored", title: "Stored on" });
    expect(rows[2]).toMatchObject({ kind: "awake", value: false });
  });

  it("leaves the switch out where this computer can't hold itself awake", () => {
    const rows = hereRows({ settings: { ...SETTINGS, canKeepAwake: false }, model: undefined, ...MAC });
    expect(rows.map((row) => row.kind)).toEqual(["local", "stored"]);
  });
});
