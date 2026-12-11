import { describe, expect, it } from "vitest";

import { columnAt, columnAtRest, landingAt, landings, liftable, type RailColumn, sameLanding, startOf, topsOf } from "./rail-drag";
import { CELL, GAP, RULE, RULE_AIR } from "./rail-fit";

const column: RailColumn = { docked: ["chat", "tasks", "feed", "ideas"], below: ["library", "notes"], fixed: ["hub"] };
const PITCH = CELL + GAP;
const RULE_PITCH = RULE + 2 * RULE_AIR + GAP;
/** The centre of the place `n` places down the docked apps (0 is Main chat's). */
const dockedCentre = (n: number) => n * PITCH + CELL / 2;
/** The centre of the place `n` places down the apps below the divider, in a column of `docked` docked apps. */
const belowCentre = (docked: number, n: number) => docked * PITCH + RULE_PITCH + n * PITCH + CELL / 2;

describe("what can be lifted", () => {
  it("is every app the record places, never Main chat, the Hub or the app opened last", () => {
    expect(liftable(column, "chat")).toBe(false);
    expect(liftable(column, "hub")).toBe(false);
    for (const id of ["tasks", "feed", "ideas", "library", "notes"]) expect(liftable(column, id), id).toBe(true);
    expect(startOf(column, "feed")).toEqual({ group: "tabbar", at: 2 });
    expect(startOf(column, "notes")).toEqual({ group: "sidebar", at: 1 });
    expect(startOf(column, "chat")).toBeNull();
  });
});

describe("where a drop lands", () => {
  it("stays where it was with no move", () => {
    expect(landingAt(column, "feed", dockedCentre(2))).toEqual({ group: "tabbar", at: 2 });
    expect(landingAt(column, "notes", belowCentre(4, 1))).toEqual({ group: "sidebar", at: 1 });
  });

  it("moves one place for a drag past half a place, not before", () => {
    expect(landingAt(column, "feed", dockedCentre(2) + PITCH * 0.4)).toEqual({ group: "tabbar", at: 2 });
    expect(landingAt(column, "feed", dockedCentre(2) + PITCH * 0.6)).toEqual({ group: "tabbar", at: 3 });
    expect(landingAt(column, "feed", dockedCentre(2) - PITCH * 0.6)).toEqual({ group: "tabbar", at: 1 });
  });

  it("never lands above Main chat, however high it is carried", () => {
    expect(landingAt(column, "ideas", -500)).toEqual({ group: "tabbar", at: 1 });
    expect(landingAt(column, "notes", 0)).toEqual({ group: "tabbar", at: 1 });
  });

  it("crosses the divider both ways", () => {
    // a docked app carried under the divider joins the apps below it, first
    expect(landingAt(column, "tasks", belowCentre(3, 0))).toEqual({ group: "sidebar", at: 0 });
    // one from below carried over the divider docks, last
    expect(landingAt(column, "library", dockedCentre(4))).toEqual({ group: "tabbar", at: 4 });
  });

  it("never lands after the apps the person does not place, however low it is carried", () => {
    expect(landingAt(column, "tasks", 5000)).toEqual({ group: "sidebar", at: 2 });
  });

  it("can drop a docked app under a divider with nothing below it", () => {
    const bare: RailColumn = { docked: ["chat", "tasks", "feed"], below: [], fixed: [] };
    expect(landings(bare, "feed")).toEqual([
      { group: "tabbar", at: 1 },
      { group: "tabbar", at: 2 },
      { group: "sidebar", at: 0 },
    ]);
    expect(landingAt(bare, "feed", belowCentre(2, 0))).toEqual({ group: "sidebar", at: 0 });
  });

  it("is the same column the rail draws while it hovers there", () => {
    const at = columnAt(column, "library", { group: "tabbar", at: 1 });
    expect(at.map((s) => (s.kind === "app" ? s.id : "─"))).toEqual(["chat", "library", "tasks", "feed", "ideas", "─", "notes", "hub"]);
    const tops = topsOf(at);
    expect(tops.get("library")).toBe(PITCH);
    expect(tops.get("rule")).toBe(5 * PITCH + RULE_AIR);
    expect(tops.get("notes")).toBe(5 * PITCH + RULE_PITCH);
  });
});

describe("the column at rest", () => {
  it("draws its divider only while something is below it, or a drag is on", () => {
    const bare: RailColumn = { docked: ["chat", "tasks"], below: [], fixed: [] };
    expect(columnAtRest(bare, false).some((s) => s.kind === "rule")).toBe(false);
    expect(columnAtRest(bare, true).some((s) => s.kind === "rule")).toBe(true);
    expect(columnAtRest(column, false).some((s) => s.kind === "rule")).toBe(true);
  });

  it("compares landings by place", () => {
    expect(sameLanding({ group: "tabbar", at: 1 }, { group: "tabbar", at: 1 })).toBe(true);
    expect(sameLanding({ group: "tabbar", at: 1 }, { group: "sidebar", at: 1 })).toBe(false);
    expect(sameLanding(null, null)).toBe(true);
  });
});
