// The Drive's view, grid or list, kept with the person's preferences: the device's copy shows first, your Sylo's word wins once it has spoken, a change made here
// is shown and sent until your Sylo shows it back, and the key the Library's own view always used carries a choice made before.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("@/core/chat/use-chat", () => ({ usePrefsView: () => ({ shown: undefined, held: undefined }) }));

const { driveViewState, useDriveViewCache, VIEW_KEY } = await import("./drive-view");
const { kv } = await import("@/state/storage");

const none = { view: undefined, owed: false } as const;

describe("which view to show", () => {
  it("is the grid for a person who never chose, and ready once the first sync says nothing", () => {
    expect(driveViewState({ shown: undefined, held: undefined, cache: none, synced: false })).toEqual({ view: "grid", ready: false });
    expect(driveViewState({ shown: undefined, held: undefined, cache: none, synced: true })).toMatchObject({ view: "grid", ready: true });
  });

  it("shows the device's copy before your Sylo has said anything, then follows your Sylo", () => {
    expect(driveViewState({ shown: undefined, held: undefined, cache: { view: "list", owed: false }, synced: false })).toMatchObject({
      view: "list",
      ready: true,
    });
    const spoken = driveViewState({ shown: "grid", held: "grid", cache: { view: "list", owed: false }, synced: true });
    expect(spoken.view).toBe("grid");
    // and the copy follows
    expect(spoken.cache).toEqual({ view: "grid", owed: false });
  });

  it("keeps a change made here, and sends it again when the session no longer holds it", () => {
    const owing = { view: "list", owed: true } as const;
    expect(driveViewState({ shown: "list", held: "grid", cache: owing, synced: true })).toMatchObject({ view: "list" });
    expect(driveViewState({ shown: "list", held: "grid", cache: owing, synced: true }).send).toBeUndefined();
    // the session lost it (the app was closed first): the record shows grid and nothing is pending
    expect(driveViewState({ shown: "grid", held: "grid", cache: owing, synced: true })).toMatchObject({ view: "list", send: "list" });
    // never before the first sync
    expect(driveViewState({ shown: undefined, held: undefined, cache: owing, synced: false }).send).toBeUndefined();
  });

  it("is settled when your Sylo shows the change back", () => {
    const done = driveViewState({ shown: "list", held: "list", cache: { view: "list", owed: true }, synced: true });
    expect(done.view).toBe("list");
    expect(done.cache).toEqual({ view: "list", owed: false });
    expect(done.send).toBeUndefined();
  });

  it("takes a later choice on another device over one this run already had taken", () => {
    const state = driveViewState({ shown: "grid", held: "grid", cache: { view: "list", owed: true }, synced: true, placed: true });
    expect(state.view).toBe("grid");
    expect(state.cache).toEqual({ view: "grid", owed: false });
  });
});

describe("the device's copy", () => {
  it("is in the key the Library's view always used, as the word alone", () => {
    expect(VIEW_KEY).toBe("sylo.library.view");
    useDriveViewCache.getState().set({ view: "list", owed: true });
    expect(kv.getString(VIEW_KEY)).toBe("list");
    expect(useDriveViewCache.getState()).toMatchObject({ view: "list", owed: true });
    useDriveViewCache.getState().set({ view: "list", owed: false });
    expect(useDriveViewCache.getState().owed).toBe(false);
  });
});
