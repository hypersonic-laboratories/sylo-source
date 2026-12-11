/** A look chosen in another tab reaches this one: the storage event for either store reads that store again, and nothing else does. */
import { afterEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => ({ theme: 0, look: 0 }));
vi.mock("./theme", () => ({ useThemePreference: { persist: { rehydrate: () => void (read.theme += 1), getOptions: () => ({ version: 1 }) } } }));
vi.mock("../state/look", () => ({ useLook: { persist: { rehydrate: () => void (read.look += 1), getOptions: () => ({ version: 1 }) } } }));

import { followOtherTabs, TAB_KEYS } from "./sync-tabs.web";

describe("another tab's look", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    read.theme = 0;
    read.look = 0;
  });

  it("reads the store whose key changed, ignores every other key, and stops when told", () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const tell = (key: string | null, version = 1) => {
      const e = new Event("storage") as Event & { key: string | null; newValue: string | null };
      e.key = key;
      e.newValue = JSON.stringify({ state: {}, version });
      target.dispatchEvent(e);
    };
    const stop = followOtherTabs();
    tell(TAB_KEYS.theme);
    tell(TAB_KEYS.look);
    tell(TAB_KEYS.look);
    tell("sylo\\sylo.session");
    // another bundle's version of the store: left alone, or the two tabs would migrate and write it back to each other
    tell(TAB_KEYS.theme, 2);
    tell(null);
    expect(read).toEqual({ theme: 1, look: 2 });
    stop();
    tell(TAB_KEYS.theme);
    expect(read.theme).toBe(1);
  });
});
