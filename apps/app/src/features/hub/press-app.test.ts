// Adding a Hub tool app from its page (the apps spec, rule 21): the press sends the hash of the manifest the page showed, which the person's Sylo grants from.
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("expo-router", () => ({ router: { push: () => undefined } }));
vi.mock("@/design", () => ({ announce: () => undefined, haptic: () => undefined }));
vi.mock("@/apps/record", () => ({ useAppsRecord: () => ({}) }));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("./use-soul-use", () => ({ useSoulUse: () => ({}) }));
vi.mock("./frame", () => ({ toChat: () => undefined }));

import type { AppPageEntry } from "./catalogue";
import { useHubPreview } from "./preview";
import { pressApp } from "./use-actions";

const HASH = "c".repeat(64);
const entry = {
  kind: "app",
  id: "meeting-notes",
  app: "meeting-notes",
  title: "Meeting notes",
  isolate: { manifestHash: HASH },
} as unknown as AppPageEntry;

describe("pressing Add on a Hub tool app", () => {
  test("adds it with the hash of the manifest the page showed", () => {
    const addHub = vi.fn(() => true);
    pressApp(entry, { added: () => false, addHub } as never);
    expect(addHub).toHaveBeenCalledWith("meeting-notes", HASH);
  });

  test("adds nothing for an app already added", () => {
    const addHub = vi.fn(() => true);
    pressApp(entry, { added: () => true, addHub } as never);
    expect(addHub).not.toHaveBeenCalled();
  });

  test("updates an app its Sylo holds for asking for more, with the hash of the manifest the page showed, and only then", () => {
    const refreshHub = vi.fn(() => true);
    const apps = (state: "held" | "running", manifest: string) => ({ added: () => true, hub: { "meeting-notes": { state, manifest } }, refreshHub });
    pressApp(entry, apps("held", HASH) as never);
    expect(refreshHub).toHaveBeenCalledWith("meeting-notes", HASH);
    refreshHub.mockClear();
    // this device is behind its Sylo: the page shows another manifest than the one held, so a tap cannot consent to it
    pressApp(entry, apps("held", "d".repeat(64)) as never);
    pressApp(entry, apps("running", HASH) as never);
    expect(refreshHub).not.toHaveBeenCalled();
  });
});

describe("the research preview note on the first app added", () => {
  beforeEach(() => useHubPreview.setState({ seen: false, open: false }));
  const other = { ...entry, id: "price-watch", app: "price-watch", title: "Price watch" } as unknown as AppPageEntry;
  const builtIn = { kind: "app", id: "feed", app: "feed", title: "Feed" } as unknown as AppPageEntry;

  test("the first add goes through and opens the note", () => {
    const addHub = vi.fn(() => true);
    pressApp(entry, { added: () => false, addHub } as never);
    expect(addHub).toHaveBeenCalledWith("meeting-notes", HASH);
    expect(useHubPreview.getState().open).toBe(true);
  });

  test("a later add, after the note was put away, still goes through and opens nothing", () => {
    const addHub = vi.fn(() => true);
    pressApp(entry, { added: () => false, addHub } as never);
    useHubPreview.getState().dismiss();
    pressApp(other, { added: () => false, addHub } as never);
    expect(addHub).toHaveBeenLastCalledWith("price-watch", HASH);
    expect(addHub).toHaveBeenCalledTimes(2);
    expect(useHubPreview.getState().open).toBe(false);
  });

  test("an app of the build's own, added from the Hub, opens it too", () => {
    const add = vi.fn(() => true);
    pressApp(builtIn, { added: () => false, add } as never);
    expect(add).toHaveBeenCalledWith("feed");
    expect(useHubPreview.getState().open).toBe(true);
  });

  test("an add that did not go through, an update, or an app already added opens nothing", () => {
    pressApp(entry, { added: () => false, addHub: () => false } as never);
    pressApp(builtIn, { added: () => false, add: () => false } as never);
    pressApp(entry, { added: () => true, hub: { "meeting-notes": { state: "held", manifest: HASH } }, refreshHub: () => true } as never);
    pressApp(builtIn, { added: () => true } as never);
    expect(useHubPreview.getState()).toMatchObject({ seen: false, open: false });
  });
});
