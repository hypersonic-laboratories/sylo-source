import { describe, expect, it } from "vitest";

import { readHomeStatus } from "../../core/desktop/home-commands.ts";
import { AUTO_UPDATE, autoUpdateAfter, autoUpdateOf } from "./auto-update.ts";

describe("Update automatically", () => {
  it("shows only on the Mac that hosts, as that Mac says it is", () => {
    expect(autoUpdateOf({ ok: true, update: { auto: false } })).toBe(false);
    expect(autoUpdateOf({ ok: true, update: { auto: true } })).toBe(true);
    expect(autoUpdateOf({ ok: true })).toBeUndefined();
    expect(autoUpdateOf({ ok: false })).toBeUndefined();
    expect(autoUpdateOf(undefined)).toBeUndefined();
  });

  it("shows on a PC that hosts as well, whose status carries its updates", () => {
    const pc = readHomeStatus({ ok: true, state: "home", done: ["space", "keys", "moving", "checking"], runtime: {}, update: { auto: true } });
    expect(autoUpdateOf(pc)).toBe(true);
    expect(autoUpdateOf(readHomeStatus({ ok: true, state: "home", done: [], update: { auto: false } }))).toBe(false);
    // a PC or Mac that hosts nothing sends no update member, and the switch stays hidden
    expect(autoUpdateOf(readHomeStatus({ ok: true, state: "none", done: [], runtime: {} }))).toBeUndefined();
  });

  it("takes the person's turn once the Mac answers, and keeps the old value with a line when it refuses", () => {
    expect(autoUpdateAfter(true, false, { ok: true })).toEqual({ on: false, failed: false });
    expect(autoUpdateAfter(true, false, { ok: false, code: "not_home" })).toEqual({ on: true, failed: true });
    expect(autoUpdateAfter(false, true, { ok: false, code: "unavailable" })).toEqual({ on: false, failed: true });
  });

  it("says it in a few words", () => {
    expect(AUTO_UPDATE.line.length).toBeLessThan(48);
  });
});
