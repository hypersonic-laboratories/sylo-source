import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PhotoAccess } from "./roll";

// The sheet's hook run without a renderer: effects run at once, state is kept in a cell, and what the roll was asked is counted.
const hooks = vi.hoisted(() => ({ effects: [] as (() => (() => void) | undefined)[], calls: [] as string[] }));

vi.mock("react", () => ({
  useState: <T>(initial: T) => [initial, () => {}],
  useEffect: (effect: () => (() => void) | undefined) => void hooks.effects.push(effect),
  useCallback: <T>(fn: T) => fn,
}));

vi.mock("./pick", () => ({
  roll: {
    available: () => true,
    access: async (): Promise<PhotoAccess> => {
      hooks.calls.push("access");
      return "undetermined";
    },
    ask: async (): Promise<PhotoAccess> => {
      hooks.calls.push("ask");
      return "granted";
    },
    newest: async () => {
      hooks.calls.push("newest");
      return [];
    },
  },
}));

const { useRoll } = await import("./use-roll");

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  hooks.effects.length = 0;
  hooks.calls.length = 0;
});

describe("the sheet's roll hook", () => {
  it("only reads the permission when the sheet opens: nothing is asked of the system", async () => {
    useRoll(true);
    for (const effect of hooks.effects) effect();
    await settle();
    expect(hooks.calls).toEqual(["access"]);
  });

  it("does nothing while the sheet is closed", async () => {
    useRoll(false);
    for (const effect of hooks.effects) effect();
    await settle();
    expect(hooks.calls).toEqual([]);
  });

  it("asks the system only when allow is called", async () => {
    const { allow } = useRoll(true);
    allow();
    await settle();
    expect(hooks.calls).toEqual(["ask", "newest"]);
  });
});
