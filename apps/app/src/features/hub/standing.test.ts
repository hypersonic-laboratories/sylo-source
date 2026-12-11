// How an added Hub tool app stands for the page that shows it (client protocol, rule 837; apps spec, rule 21).
import { describe, expect, test } from "vitest";
import { sparksWords, standingNote, standingOf, standingTone, statusOf } from "./standing";
import { HUB_LINES } from "./words";

const HASH = "c".repeat(64);
const entry = { app: "meeting-notes", isolate: { manifestHash: HASH } };
const hub = (state: "running" | "held" | "failing" | "off" | "paused", manifest = HASH) => ({ "meeting-notes": { state, manifest } });

describe("the standing of an added Hub tool app", () => {
  test("is update when it is held and the page shows the manifest the Sylo reads", () => {
    expect(standingOf(entry, hub("held"))).toBe("update");
  });
  test("is behind when it is held and the page shows another manifest: this device cannot consent to what it has not shown", () => {
    expect(standingOf(entry, hub("held", "d".repeat(64)))).toBe("behind");
  });
  test("is ok when it runs, fails or is off, when nothing is said, and for an app with no sandbox", () => {
    for (const state of ["running", "failing", "off", "paused"] as const) {
      expect(standingOf(entry, hub(state))).toBe("ok");
    }
    expect(standingOf(entry, undefined)).toBe("ok");
    expect(standingOf(entry, {})).toBe("ok");
    expect(standingOf({ app: "remote" }, hub("held"))).toBe("ok");
  });
});

describe("what the page says of an added Hub tool app", () => {
  test("is the standing and the Sparks the person's Sylo told, for an app that runs in a sandbox only", () => {
    const told = { "meeting-notes": { state: "running" as const, manifest: HASH, sparks: { today: 2, week: 9 } } };
    expect(statusOf(entry, told)).toEqual(told["meeting-notes"]);
    expect(statusOf({ app: "remote" }, { remote: { state: "running", manifest: HASH } })).toBeUndefined();
    expect(statusOf(entry, undefined)).toBeUndefined();
    expect(statusOf(entry, {})).toBeUndefined();
  });

  test("names each standing in plain words, and Sparks in the words Plan & Sparks uses", () => {
    expect(HUB_LINES.standing).toEqual({
      running: "Running",
      held: "Paused",
      failing: "Having trouble",
      off: "Not running here",
      paused: "Paused until tomorrow: it made more AI calls today than an app should.",
    });
    expect(sparksWords(0)).toBe("0\u00a0Sparks");
    expect(sparksWords(980_000)).toBe("980K\u00a0Sparks");
    expect(sparksWords(2_500_000)).toBe("2.5M\u00a0Sparks");
  });

  test("calls the week on an app's usage page the Sparks week, never a rolling seven days: the figure starts over at the person's own renewal (sparks-usage spec)", () => {
    expect(HUB_LINES.usageToday).toBe("Used today");
    expect(HUB_LINES.usageWeek).toBe("This week");
    expect(Object.values(HUB_LINES).filter((line) => typeof line === "string" && /7 days/i.test(line))).toEqual([]);
  });

  test("has a line under it only where the person has something to do or know: held, failing, off", () => {
    expect(standingNote("running", "ok")).toBeUndefined();
    expect(standingNote("held", "update")).toBe("held");
    expect(standingNote("held", "behind")).toBe("behind");
    expect(standingNote("failing", "ok")).toBe("failing");
    expect(standingNote("off", "ok")).toBe("off");
    // paused says it all in its own standing line
    expect(standingNote("paused", "ok")).toBeUndefined();
  });

  test("never tells the person to update the app in the state where the page offers no Update (this device is behind their Sylo)", () => {
    expect(HUB_LINES.paused).toBe("Paused");
    expect(HUB_LINES.standingNote.behind).toBe("A newer version is waiting on your Sylo. Update Sylo on this device to see what it asks for.");
    expect(HUB_LINES.standingNote.behind).not.toContain("this app");
  });
});

describe("the tone of how an app stands", () => {
  test("is green only while it runs normally: a spent day is the caution tone, here and on the usage page", () => {
    expect(standingTone("paused")).toBe("warning");
    for (const state of ["running", "held", "failing", "off"] as const) {
      expect(standingTone(state)).toBe("success");
    }
  });
});
