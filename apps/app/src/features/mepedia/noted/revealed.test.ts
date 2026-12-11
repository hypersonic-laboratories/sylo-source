import { describe, expect, it } from "vitest";

import { createReveals, hideWhenAway } from "./revealed";

describe("sensitive facts shown for a visit", () => {
  it("shows a fact once, to every reader of the set: the row and the sheet over it", () => {
    const reveals = createReveals();
    const row = reveals.read();
    expect(row.has("7")).toBe(false);
    reveals.reveal("7");
    expect(reveals.read().has("7")).toBe(true);
    expect(reveals.read().has("8")).toBe(false);
  });

  it("tells every listener, and gives a new set only when something changed", () => {
    const reveals = createReveals();
    let told = 0;
    const off = reveals.subscribe(() => {
      told += 1;
    });
    reveals.reveal("7");
    reveals.reveal("7");
    expect(told).toBe(1);
    const before = reveals.read();
    reveals.hideAll();
    expect(told).toBe(2);
    expect(reveals.read()).not.toBe(before);
    reveals.hideAll();
    expect(told).toBe(2);
    off();
    reveals.reveal("9");
    expect(told).toBe(2);
  });

  it("hides every fact when the app leaves the foreground", () => {
    const reveals = createReveals();
    const handlers: ((state: string) => void)[] = [];
    let removed = false;
    const stop = hideWhenAway(reveals, {
      addEventListener: (_, handler) => {
        handlers.push(handler);
        return {
          remove: () => {
            removed = true;
          },
        };
      },
    });
    reveals.reveal("7");
    reveals.reveal("8");
    handlers[0]?.("active");
    expect(reveals.read().size).toBe(2);
    handlers[0]?.("background");
    expect(reveals.read().size).toBe(0);
    stop();
    expect(removed).toBe(true);
  });

  it("hides them again once the last screen that shows them is gone, and not while one is left", () => {
    const reveals = createReveals();
    const first = reveals.use();
    const second = reveals.use();
    reveals.reveal("7");
    first();
    expect(reveals.read().has("7")).toBe(true);
    second();
    expect(reveals.read().has("7")).toBe(false);
  });
});
