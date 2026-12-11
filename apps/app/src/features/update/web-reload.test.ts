import { STAGING_APP_ORIGIN } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";

import {
  type Busy,
  busyReason,
  CHECK_EVERY_MS,
  entryOf,
  IDLE_RELOAD_MS,
  isStale,
  isTabRoot,
  lostSightOfTurn,
  MIN_ASK_GAP_MS,
  mayAsk,
  pillShows,
  reconnected,
  reloadNow,
  SETTLE_MS,
  TURN_GRACE_MS,
} from "./web-reload";

const QUIET: Busy = { typed: false, turn: false, upload: false, voice: false, call: false, layer: false };

describe("which build a page names", () => {
  it("reads the entry, not the shared or app chunk, from the page build:web leaves (web-preload.mjs)", () => {
    const js = "/_expo/static/js/web";
    const html = `<html><head><meta name="sylo-chunks" content="${js}/__common-c5bc163b.js"><link rel="preload" as="script" href="${js}/__common-c5bc163b.js"><link rel="preload" as="script" href="${js}/app-14abf5ca.js"></head><body><script src="${js}/__expo-metro-runtime-1f8f5d3c.js" defer></script><script src="${js}/index-e2571e7b.js" defer></script></body></html>`;
    expect(entryOf(html)).toBe(`${js}/index-e2571e7b.js`);
    expect(entryOf(`${js}/__common-c5bc163b.js`)).toBeUndefined();
    expect(entryOf(`${js}/app-14abf5ca.js`)).toBeUndefined();
  });

  it("reads the entry bundle from the exported index.html", () => {
    const html = `<!DOCTYPE html><html><head><title>Sylo</title></head><body><div id="root"></div><script src="/_expo/static/js/web/index-be628bc008fe5b9d633b421c5d35e8a0.js" defer></script></body></html>`;
    expect(entryOf(html)).toBe("/_expo/static/js/web/index-be628bc008fe5b9d633b421c5d35e8a0.js");
  });

  it("reads it from a script's absolute src, as the running page gives it", () => {
    expect(entryOf(`${STAGING_APP_ORIGIN}/_expo/static/js/web/index-f3fcf71a.js`)).toBe("/_expo/static/js/web/index-f3fcf71a.js");
  });

  it("names nothing for a page that is not the build's (an error page, the dev server's bundle)", () => {
    expect(entryOf("<html><body>502 Bad Gateway</body></html>")).toBeUndefined();
    expect(entryOf("/node_modules/expo-router/entry.bundle?platform=web&dev=true")).toBeUndefined();
    expect(entryOf(undefined)).toBeUndefined();
  });
});

describe("a newer deploy", () => {
  it("is stale only when both builds are known and differ", () => {
    expect(isStale("/_expo/static/js/web/index-a.js", "/_expo/static/js/web/index-b.js")).toBe(true);
    expect(isStale("/_expo/static/js/web/index-a.js", "/_expo/static/js/web/index-a.js")).toBe(false);
    // a fetch that failed or a page we could not read never reloads
    expect(isStale("/_expo/static/js/web/index-a.js", undefined)).toBe(false);
    expect(isStale(undefined, "/_expo/static/js/web/index-b.js")).toBe(false);
  });
});

describe("when the page reloads", () => {
  it("reloads a stale page that is hidden and loses nothing", () => {
    expect(reloadNow({ stale: true, busy: QUIET, hidden: true, idleMs: SETTLE_MS })).toBe(true);
  });

  it("waits a moment after the last touch, hidden or not (a message just sent may not show in the chat yet)", () => {
    expect(reloadNow({ stale: true, busy: QUIET, hidden: true, idleMs: 400 })).toBe(false);
  });

  it("never reloads a page that is current", () => {
    expect(reloadNow({ stale: false, busy: QUIET, hidden: true, idleMs: IDLE_RELOAD_MS * 10 })).toBe(false);
  });

  it("waits while someone is using the page on screen, and reloads once it has been left alone", () => {
    expect(reloadNow({ stale: true, busy: QUIET, hidden: false, idleMs: IDLE_RELOAD_MS - 1 })).toBe(false);
    expect(reloadNow({ stale: true, busy: QUIET, hidden: false, idleMs: IDLE_RELOAD_MS })).toBe(true);
  });

  it.each(Object.keys(QUIET) as (keyof Busy)[])("never reloads while %s, hidden or not", (key) => {
    const busy = { ...QUIET, [key]: true };
    expect(reloadNow({ stale: true, busy, hidden: true, idleMs: IDLE_RELOAD_MS * 10 })).toBe(false);
    expect(busyReason(busy)).toBe(key);
  });

  it("says nothing is in the way when all is quiet", () => {
    expect(busyReason(QUIET)).toBeNull();
  });
});

describe("a turn a hidden page lost sight of", () => {
  it("waits when the page saw a turn running as it was hidden, or just before", () => {
    expect(lostSightOfTurn(10_000, 10_000)).toBe(true);
    expect(lostSightOfTurn(12_000, 10_000)).toBe(true);
    expect(lostSightOfTurn(10_000 - TURN_GRACE_MS, 10_000)).toBe(true);
  });

  it("does not when the last turn it saw ended well before it was hidden, or it never saw one", () => {
    expect(lostSightOfTurn(10_000 - TURN_GRACE_MS - 1, 10_000)).toBe(false);
    expect(lostSightOfTurn(0, 10_000)).toBe(false);
  });

  it("never for a page on screen, which sees its turns for itself", () => {
    expect(lostSightOfTurn(10_000, undefined)).toBe(false);
  });
});

describe("the pages a reload may land on", () => {
  const tabs = ["chat", "feed", "ideas", "today", "things", "drive", "mepedia"];

  it("is the root and each tab's page", () => {
    expect(isTabRoot("/", tabs)).toBe(true);
    expect(isTabRoot("/chat", tabs)).toBe(true);
    expect(isTabRoot("/chat/", tabs)).toBe(true);
    expect(isTabRoot("/mepedia", tabs)).toBe(true);
  });

  it("is never a sheet's or a screen's own route over a tab", () => {
    expect(isTabRoot("/settings", tabs)).toBe(false);
    expect(isTabRoot("/settings/devices", tabs)).toBe(false);
    expect(isTabRoot("/chat/history", tabs)).toBe(false);
    expect(isTabRoot("/task/abc", tabs)).toBe(false);
    expect(isTabRoot("/email-draft", tabs)).toBe(false);
  });
});

describe("how soon a page catches up", () => {
  it("asks every two minutes and waits a short calm moment on screen", () => {
    expect(CHECK_EVERY_MS).toBe(2 * 60_000);
    expect(IDLE_RELOAD_MS).toBe(30_000);
  });

  it("asks again on a reconnect, only from a connection that was not open", () => {
    expect(reconnected("closed", "open")).toBe(true);
    expect(reconnected("connecting", "open")).toBe(true);
    expect(reconnected("open", "open")).toBe(false);
    expect(reconnected("open", "closed")).toBe(false);
    expect(reconnected(undefined, "open")).toBe(false);
  });

  it("folds asks that come together (visible and focus) into one", () => {
    expect(mayAsk(1_000, 1_000 + MIN_ASK_GAP_MS - 1)).toBe(false);
    expect(mayAsk(1_000, 1_000 + MIN_ASK_GAP_MS)).toBe(true);
    expect(mayAsk(0, 5)).toBe(false);
  });
});

describe("the New version pill", () => {
  it("shows when a newer build is out and something keeps the page from reloading", () => {
    expect(pillShows({ stale: true, busy: { ...QUIET, typed: true } })).toBe(true);
    expect(pillShows({ stale: true, busy: { ...QUIET, layer: true } })).toBe(true);
  });

  it("never shows for a current page, nor when nothing is in the way (the page reloads by itself)", () => {
    expect(pillShows({ stale: false, busy: { ...QUIET, typed: true } })).toBe(false);
    expect(pillShows({ stale: true, busy: QUIET })).toBe(false);
  });
});
