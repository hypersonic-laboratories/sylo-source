import { describe, expect, it } from "vitest";

import { dismissGlobeTip, globeTipDismissed, showGlobeTip, type TipStore, WELCOME, welcomeView } from "./welcome";

const base = { alone: true, loading: false, anyNote: false, unread: undefined, canImport: true };

describe("Mepedia's welcome", () => {
  it("says hello over an empty Mepedia that was read, with Import where the build can import", () => {
    expect(welcomeView(base)).toEqual({ kind: "hello", canImport: true });
    expect(welcomeView({ ...base, canImport: false })).toEqual({ kind: "hello", canImport: false });
  });

  it("hints how pages form where facts are held but none names anyone yet", () => {
    expect(welcomeView({ ...base, anyNote: true })).toEqual({ kind: "forming" });
  });

  it("says nothing while the first read is on its way, over pages, or where the facts weren't read", () => {
    expect(welcomeView({ ...base, loading: true })).toBeUndefined();
    expect(welcomeView({ ...base, alone: false })).toBeUndefined();
    expect(welcomeView({ ...base, unread: "Not connected" })).toBeUndefined();
  });

  it("keeps its words short: a headline and one line", () => {
    expect(WELCOME.title.split(" ").length).toBeLessThanOrEqual(6);
    expect(WELCOME.line.length).toBeLessThanOrEqual(60);
  });
});

describe("the tip over the globe", () => {
  const memory = (): TipStore & { data: Map<string, boolean> } => {
    const data = new Map<string, boolean>();
    return { data, getBoolean: (k) => data.get(k), set: (k, v) => void data.set(k, v) };
  };
  const broken: TipStore = {
    getBoolean: () => {
      throw new Error("blocked");
    },
    set: () => {
      throw new Error("blocked");
    },
  };

  it("is shown until dismissed, then never again on this device", () => {
    const store = memory();
    expect(globeTipDismissed(store)).toBe(false);
    dismissGlobeTip(store);
    expect(globeTipDismissed(store)).toBe(true);
  });

  it("survives storage that throws: not dismissed, and dismissing doesn't throw", () => {
    expect(globeTipDismissed(broken)).toBe(false);
    expect(() => dismissGlobeTip(broken)).not.toThrow();
  });

  it("shows only over a globe with pages, once read, and not after dismissal", () => {
    expect(showGlobeTip({ dismissed: false, loading: false, alone: false })).toBe(true);
    expect(showGlobeTip({ dismissed: false, loading: true, alone: false })).toBe(false);
    expect(showGlobeTip({ dismissed: false, loading: false, alone: true })).toBe(false);
    expect(showGlobeTip({ dismissed: true, loading: false, alone: false })).toBe(false);
  });
});
