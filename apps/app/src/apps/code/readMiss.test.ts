// When a read that came to nothing for now is said to the person: after three in a row, or once the first is thirty seconds old.
import { MISS_NOTE_AFTER_MS, MISSES_BEFORE_NOTE } from "@sylo/protocol/client/remote-budget";
import { describe, expect, it } from "vitest";

import { isNotSent, noteMiss, READ_NOT_SENT, reopensOnReturn, saysMiss } from "./readMiss";

describe("a read that came to nothing for now", () => {
  it("is not said at the first or second miss in a row, and is at the third", () => {
    let run = noteMiss(undefined, 1000);
    expect(run).toEqual({ count: 1, since: 1000 });
    expect(saysMiss(run, 1000)).toBe(false);
    run = noteMiss(run, 4000);
    expect(saysMiss(run, 4000)).toBe(false);
    run = noteMiss(run, 7000);
    expect(run.count).toBe(MISSES_BEFORE_NOTE);
    expect(saysMiss(run, 7000)).toBe(true);
  });
  it("is said once the first miss is thirty seconds old, whatever the count", () => {
    const run = noteMiss(undefined, 0);
    expect(saysMiss(run, MISS_NOTE_AFTER_MS - 1)).toBe(false);
    expect(saysMiss(noteMiss(run, MISS_NOTE_AFTER_MS), MISS_NOTE_AFTER_MS)).toBe(true);
  });
});

describe("a read that never left the device", () => {
  it("is told by its own code, and a miss of the computer is not", () => {
    expect(isNotSent(READ_NOT_SENT)).toBe(true);
    expect(isNotSent("no_answer")).toBe(false);
    expect(isNotSent("offline")).toBe(false);
  });
});

describe("a thread refused because its computer was away", () => {
  it("is opened again when the computer comes back, and for no other refusal or change", () => {
    expect(reopensOnReturn(true, "offline")).toBe(true);
    expect(reopensOnReturn(false, "offline")).toBe(false);
    expect(reopensOnReturn(true, undefined)).toBe(false);
    expect(reopensOnReturn(true, "not_found")).toBe(false);
  });

  it("is wired into the thread view, which opens it as Try again does", () => {
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
    const src = fs.readFileSync(new URL("./thread/ThreadView.tsx", import.meta.url), "utf8");
    expect(src).toContain("if (reopensOnReturn(back, refusedWith)) tryAgain();");
  });
});
