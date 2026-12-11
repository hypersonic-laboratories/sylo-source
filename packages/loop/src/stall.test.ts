import { describe, expect, test } from "vitest";
import * as stall from "./stall.ts";
import { STALL_END_AT, STALL_WINDOW, type StallCall, stallLaps } from "./stall.ts";

const call = (command: string, result = "same", extra: Partial<StallCall> = {}): StallCall => ({ command, isError: false, result, changed: false, ...extra });
const change = (command: string, result = "ok"): StallCall => call(command, result, { changed: true });
const repeat = (block: readonly StallCall[], times: number): StallCall[] => Array.from({ length: times }, () => block).flat();

describe("stallLaps", () => {
  test("a run ends at the twelfth lap and is told nothing before it", () => {
    expect(STALL_END_AT).toBe(12);
    expect(Object.keys(stall).sort()).toEqual(["STALL_END_AT", "STALL_WINDOW", "stallLaps"]);
    const peek = call("sylo task peek 7");
    for (const laps of [3, 5, 11]) {
      expect(stallLaps(repeat([peek], laps))).toBeUndefined();
    }
    expect(stallLaps(repeat([peek], 12))).toEqual({ laps: 12, period: 1 });
    expect(stallLaps(repeat([peek], 13))).toEqual({ laps: 13, period: 1 });
  });

  test("counts a cycle of changing commands whose results repeat, and a change inside it never resets it", () => {
    const cycle = [change("sylo mail edit 1"), change("sylo mail cancel 1"), change("sylo mail reopen 1")];
    expect(stallLaps(repeat(cycle, 12))).toEqual({ laps: 12, period: 3 });
    expect(stallLaps(repeat(cycle, 11))).toBeUndefined();
  });

  test("finds a cycle of two, after other calls", () => {
    const before = [call("sylo a", "x"), call("sylo b", "y")];
    expect(stallLaps([...before, ...repeat([call("sylo p"), call("sylo q")], 12)])).toEqual({ laps: 12, period: 2 });
  });

  test("never counts ten paginated pages or a list that grows", () => {
    const pages = Array.from({ length: 10 }, (_, page) => call(`sylo mail list --page ${page + 1}`, "same"));
    expect(stallLaps(pages)).toBeUndefined();
    const growing = Array.from({ length: 10 }, (_, at) => call("sylo task list", `rows ${at}`));
    expect(stallLaps(growing)).toBeUndefined();
  });

  test("tells a failure from a success with the same words", () => {
    const failing = call("sylo x", "same", { isError: true });
    expect(stallLaps([call("sylo x"), failing, call("sylo x")])).toBeUndefined();
  });

  test("starts over at a new successful change that is not repeated", () => {
    const peek = call("sylo task peek 7");
    expect(stallLaps([...repeat([peek], 4), change("sylo doc write new")])).toBeUndefined();
    expect(stallLaps([...repeat([peek], 4), change("sylo doc write new"), ...repeat([peek], 12)])).toEqual({ laps: 12, period: 1 });
  });

  test("a failed change is not a reset", () => {
    const peek = call("sylo task peek 7");
    expect(stallLaps([...repeat([peek], 11), call("sylo doc write new", "no", { changed: true, isError: true })])).toBeUndefined();
    expect(stallLaps([...repeat([peek], 11), peek])).toEqual({ laps: 12, period: 1 });
  });

  test("a call `skip` names breaks the sequence rather than vanishing from it", () => {
    const list = call("sylo mail list");
    const skip = (command: string): boolean => command.startsWith("sylo browser");
    expect(stallLaps([list, call("sylo browser open a"), list, call("sylo browser open b"), list], { skip })).toBeUndefined();
    expect(stallLaps([list, list, call("sylo browser open a"), list], { skip })).toBeUndefined();
    expect(stallLaps([call("sylo browser open a"), ...repeat([list], 12)], { skip })).toEqual({ laps: 12, period: 1 });
  });

  test("never counts the calls `skip` names, and reads only the latest window", () => {
    const page = call("sylo browser open a");
    const peek = call("sylo task peek 7");
    expect(stallLaps(repeat([page], 6), { skip: (command) => command.startsWith("sylo browser") })).toBeUndefined();
    expect(stallLaps([page, ...repeat([peek], 3), page], { skip: (command) => command.startsWith("sylo browser") })).toBeUndefined();
    const old = Array.from({ length: STALL_WINDOW }, (_, at) => call("sylo old", `r${at}`));
    expect(stallLaps([...repeat([peek], 5), ...old])).toBeUndefined();
  });
});
