import { describe, expect, it } from "vitest";

import { DEFAULT_GRAPH_VIEW, type GraphViewCache, graphViewState, liveWord } from "./graph-view";

const none: GraphViewCache = { view: undefined, owed: false };

describe("graphViewState", () => {
  it("opens in pages and isn't ready while neither your Sylo nor the cache has said anything", () => {
    expect(graphViewState({ shown: undefined, held: undefined, cache: none, synced: false })).toEqual({ view: DEFAULT_GRAPH_VIEW, ready: false });
    expect(DEFAULT_GRAPH_VIEW).toBe("pages");
  });

  it("is ready in pages once the first sync is over and your Sylo holds nothing", () => {
    expect(graphViewState({ shown: undefined, held: undefined, cache: none, synced: true })).toEqual({ view: "pages", ready: true });
  });

  it("shows the cache, ready, before the first sync says anything", () => {
    expect(graphViewState({ shown: undefined, held: undefined, cache: { view: "facts", owed: false }, synced: false })).toEqual({ view: "facts", ready: true });
  });

  it("lets your Sylo's word win over the cache, and has the cache follow it", () => {
    expect(graphViewState({ shown: "facts", held: "facts", cache: { view: "pages", owed: false }, synced: true })).toEqual({
      view: "facts",
      ready: true,
      cache: { view: "facts", owed: false },
    });
  });

  it("shows a change at once, over what your Sylo still says, and sends nothing more while the session holds it", () => {
    const state = graphViewState({ shown: "facts", held: "pages", cache: { view: "facts", owed: true }, synced: true });
    expect(state).toEqual({ view: "facts", ready: true });
  });

  it("stops owing a change once your Sylo shows it back", () => {
    expect(graphViewState({ shown: "facts", held: "facts", cache: { view: "facts", owed: true }, synced: true })).toEqual({
      view: "facts",
      ready: true,
      cache: { view: "facts", owed: false },
    });
  });

  it("follows another device's later choice once its own change was taken", () => {
    const state = graphViewState({ shown: "pages", held: "pages", cache: { view: "facts", owed: false }, synced: true });
    expect(state).toEqual({ view: "pages", ready: true, cache: { view: "pages", owed: false } });
  });

  it("sends a change the session no longer holds (the app was closed before it was shown back), and keeps showing it meanwhile", () => {
    expect(graphViewState({ shown: "pages", held: "pages", cache: { view: "facts", owed: true }, synced: true })).toEqual({
      view: "facts",
      ready: true,
      send: "facts",
    });
    expect(graphViewState({ shown: undefined, held: undefined, cache: { view: "facts", owed: true }, synced: true })).toEqual({
      view: "facts",
      ready: true,
      send: "facts",
    });
  });

  it("keeps a change on the device while your Sylo can't take it, and sends nothing", () => {
    expect(graphViewState({ shown: "facts", held: undefined, cache: { view: "facts", owed: true }, synced: false })).toEqual({ view: "facts", ready: true });
  });

  it("forgets an owed change whose view is missing", () => {
    expect(graphViewState({ shown: "pages", held: "pages", cache: { view: undefined, owed: true }, synced: true })).toEqual({
      view: "pages",
      ready: true,
      cache: { view: "pages", owed: false },
    });
  });

  it("drops an owed change this run handed over when your Sylo, with nothing pending, shows another view (a later choice elsewhere)", () => {
    expect(graphViewState({ shown: "pages", held: "pages", cache: { view: "facts", owed: true }, synced: true, placed: true })).toEqual({
      view: "pages",
      ready: true,
      cache: { view: "pages", owed: false },
    });
  });

  it("keeps an owed change while the session still holds it pending, even in the run that made it", () => {
    expect(graphViewState({ shown: "facts", held: "pages", cache: { view: "facts", owed: true }, synced: true, placed: true })).toEqual({
      view: "facts",
      ready: true,
    });
  });
});

describe("liveWord", () => {
  it("keeps your Sylo's word on a live connection and drops it on one the person signed out of", () => {
    expect(liveWord("facts", true)).toBe("facts");
    expect(liveWord("facts", false)).toBeUndefined();
  });

  it("leaves nothing to write back to a cache that was just forgotten", () => {
    const word = liveWord("facts" as const, false);
    expect(graphViewState({ shown: word, held: word, cache: none, synced: false })).toEqual({ view: DEFAULT_GRAPH_VIEW, ready: false });
  });
});
