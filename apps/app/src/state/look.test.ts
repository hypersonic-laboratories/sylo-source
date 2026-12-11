// The seasonal outfits are gone: a store saved while they existed keeps what the person chose and never carries their switch, and it stays version 1 so a
// bundle rolled back to an older one still reads it. Run through the real persisted store (only its storage is faked).
import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => new Map<string, string>());
vi.mock("./storage", async () => {
  const { createJSONStorage } = await import("zustand/middleware");
  return {
    zustandStorage: createJSONStorage(() => ({
      getItem: (k: string) => disk.get(k) ?? null,
      setItem: (k: string, v: string) => void disk.set(k, v),
      removeItem: (k: string) => void disk.delete(k),
    })),
  };
});

import { useLook } from "./look";

const saved = (state: Record<string, unknown>, version = 1) => disk.set("sylo.look", JSON.stringify({ state, version }));

describe("a look store from before the outfits went", () => {
  beforeEach(() => {
    disk.clear();
    useLook.setState({ reduceTransparency: false, keyboardShortcuts: true, chatTheme: "blue", avatarSize: null });
  });

  it("keeps the person's choices and drops the outfits' switch", async () => {
    saved({ seasonalOutfits: true, chatTheme: "pink", avatarSize: "large", reduceTransparency: true, keyboardShortcuts: false });
    await useLook.persist.rehydrate();
    const s = useLook.getState();
    expect(s).toMatchObject({ chatTheme: "pink", avatarSize: "large", reduceTransparency: true, keyboardShortcuts: false });
    expect("seasonalOutfits" in s).toBe(false);
  });

  it("is written back as version 1 without the switch", async () => {
    saved({ seasonalOutfits: true, chatTheme: "pink" });
    await useLook.persist.rehydrate();
    useLook.getState().set({ chatTheme: "blue" });
    const written = JSON.parse(disk.get("sylo.look") ?? "{}");
    expect(written.version).toBe(1);
    expect(written.state.chatTheme).toBe("blue");
    expect("seasonalOutfits" in written.state).toBe(false);
  });

  it("copes with nothing stored", async () => {
    await useLook.persist.rehydrate();
    expect(useLook.getState()).toMatchObject({ reduceTransparency: false, keyboardShortcuts: true, chatTheme: "blue", avatarSize: null });
  });
});
