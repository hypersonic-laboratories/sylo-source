import { describe, expect, test } from "vitest";

import { arriveInControl, takesOnArrival } from "./arrival";

describe("takes the browser when a screen arrives in control", () => {
  test("a live task your Sylo says the person holds, with no view of theirs holding it, is taken again by the one press", () => {
    expect(takesOnArrival({ closed: false, held: true }, { live: true, holdsOrWants: false })).toBe(true);
  });

  test("a live task nobody holds is taken", () => {
    expect(takesOnArrival({ closed: false, held: false }, { live: true, holdsOrWants: false })).toBe(true);
  });

  test("not when this view holds it or has asked for it already (the card took it before the screen came up)", () => {
    expect(takesOnArrival({ closed: false, held: true }, { live: true, holdsOrWants: true })).toBe(false);
    expect(takesOnArrival({ closed: false, held: false }, { live: true, holdsOrWants: true })).toBe(false);
  });

  test("never a closed browser", () => {
    expect(takesOnArrival({ closed: true, held: false }, { live: true, holdsOrWants: false })).toBe(false);
  });

  test("a sample browser has no view: its own hold says", () => {
    expect(takesOnArrival({ closed: false, held: false }, { live: false, holdsOrWants: false })).toBe(true);
    expect(takesOnArrival({ closed: false, held: true }, { live: false, holdsOrWants: false })).toBe(false);
  });
});

describe("arriving with control=1 is one press", () => {
  const live = { live: true, holdsOrWants: false };
  const run = (control: string | string[] | undefined, browser: { closed: boolean; held: boolean } | undefined, view = live): string[] => {
    const did: string[] = [];
    arriveInControl(control, browser, view, { take: (switching) => did.push(switching ? "switch" : "take"), strip: () => did.push("strip") });
    return did;
  };

  test("takes the browser and takes control=1 off the address", () => {
    expect(run("1", { closed: false, held: false })).toEqual(["strip", "take"]);
    expect(run("1", { closed: false, held: true })).toEqual(["strip", "take"]);
  });

  test("control=switch takes the browser the same way, and says it switches: the other task in the person's hands goes back first", () => {
    expect(run("switch", { closed: false, held: false })).toEqual(["strip", "switch"]);
    expect(run("switch", { closed: false, held: true }, { live: true, holdsOrWants: true })).toEqual(["strip"]);
  });

  test("takes it off the address even when it takes nothing (this view asked already, a closed browser, a task this chat has no row of)", () => {
    expect(run("1", { closed: false, held: true }, { live: true, holdsOrWants: true })).toEqual(["strip"]);
    expect(run("1", { closed: true, held: false })).toEqual(["strip"]);
    expect(run("1", undefined)).toEqual(["strip"]);
  });

  test("an address without it, or that came back to this screen with it gone, takes nothing: a Back or Forward never takes the browser from another device", () => {
    expect(run(undefined, { closed: false, held: true })).toEqual([]);
    expect(run("0", { closed: false, held: true })).toEqual([]);
    expect(run(["1", "1"], { closed: false, held: true })).toEqual([]);
  });
});
