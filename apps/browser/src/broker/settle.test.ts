// When a page has settled and what an action did to it (the browser-box spec, rule 40 and rule 32's outcome, change `eyes-and-hands`), from the probe's
// answers and the network's events alone.
import { describe, expect, it } from "vitest";
import {
  ACTION_CAP_MS,
  compared,
  FRESH_REQUEST_MS,
  LOAD_CAP_MS,
  outcomeOf,
  type Probe,
  QUIET_MS,
  Requests,
  readProbe,
  settleStep,
  TREE_DOC,
} from "./settle.ts";

const probe = (over: Partial<Probe> = {}): Probe => ({ idle: 1000, ready: "complete", url: "https://shop.example.com/", count: 3, doc: 0.5, ...over });
const step = (over: Partial<Parameters<typeof settleStep>[0]> = {}): ReturnType<typeof settleStep> =>
  settleStep({ probe: probe(), busy: false, navigating: false, now: 1000, started: 900, since: 900, cap: ACTION_CAP_MS, stopAt: 100_000, ...over });

describe("a settle's look", () => {
  it("settles once the DOM has been quiet since the action, the network is quiet and the document parsed", () => {
    expect(step({ now: 900 + QUIET_MS })).toBe("settled");
    // Quiet counts from the action, whatever the page did before it.
    expect(step({ now: 900 + QUIET_MS - 1 })).toBe("wait");
    // A look takes the page's own quiet.
    expect(step({ since: 0, now: 901 })).toBe("settled");
    expect(step({ probe: probe({ idle: QUIET_MS - 1 }), since: 0 })).toBe("wait");
  });

  it("waits on a fresh request, a navigation and a document still parsing, and on none past the cap", () => {
    expect(step({ busy: true })).toBe("wait");
    expect(step({ busy: true, now: 900 + ACTION_CAP_MS })).toBe("capped");
    // A navigation or a document still loading may take the longer cap.
    expect(step({ navigating: true, now: 900 + ACTION_CAP_MS })).toBe("wait");
    expect(step({ probe: probe({ ready: "loading" }), now: 900 + ACTION_CAP_MS })).toBe("wait");
    expect(step({ probe: undefined, now: 900 + LOAD_CAP_MS })).toBe("capped");
    // Never past the room the call keeps for its answer.
    expect(step({ busy: true, stopAt: 950, now: 950 })).toBe("capped");
  });
});

describe("the requests a page has out", () => {
  const sent = (requests: Requests, id: string, at: number, type = "XHR", frameId = "F"): boolean =>
    requests.event("Network.requestWillBeSent", { requestId: id, type, frameId }, "F", at);

  it("holds the page for a fresh request, never for one out longer than a long poll is, nor for a socket", () => {
    const requests = new Requests();
    sent(requests, "poll", 0);
    expect(requests.busy(10)).toBe(true);
    expect(requests.busy(FRESH_REQUEST_MS + 1)).toBe(false);
    sent(requests, "socket", 5000, "WebSocket");
    expect(requests.busy(5000 + QUIET_MS)).toBe(false);
    sent(requests, "data", 6000);
    requests.event("Network.loadingFinished", { requestId: "data" }, "F", 6100);
    expect(requests.busy(6100 + QUIET_MS - 1)).toBe(true);
    expect(requests.busy(6100 + QUIET_MS)).toBe(false);
  });

  it("counts the main frame's document as a navigation in flight until its response is in, whatever its age", () => {
    const requests = new Requests();
    sent(requests, "nav", 0, "Document");
    sent(requests, "inner", 0, "Document", "child");
    expect(requests.navigating(FRESH_REQUEST_MS * 2)).toBe(true);
    expect(requests.busy(FRESH_REQUEST_MS * 2)).toBe(true);
    requests.event("Network.responseReceived", { requestId: "nav" }, "F", FRESH_REQUEST_MS * 2);
    expect(requests.navigating(FRESH_REQUEST_MS * 2)).toBe(false);
    expect(requests.event("Page.frameNavigated", {}, "F", 0)).toBe(false);
  });
});

describe("an action's outcome", () => {
  const seen = (over: Partial<Probe> = {}, tab = "t1") => ({ tab, probe: probe(over) });

  it("is a navigation for another tab, document or address, a change for more changes counted, and none otherwise", () => {
    expect(outcomeOf(seen(), seen({}, "t2"), false)).toBe("navigated");
    expect(outcomeOf(seen(), seen({ doc: 0.7 }), false)).toBe("navigated");
    expect(outcomeOf(seen(), seen({ url: "https://shop.example.com/#cart" }), false)).toBe("navigated");
    expect(outcomeOf(seen(), seen({ count: 4 }), false)).toBe("changed");
    expect(outcomeOf(seen(), seen(), false)).toBe("none");
    expect(outcomeOf(seen(), seen(), true)).toBe("loading");
    expect(outcomeOf(undefined, seen(), false)).toBeUndefined();
  });

  it("reads only the probe's own answer", () => {
    expect(readProbe([1, "complete", "https://shop.example.com/", 2, 0.1])).toEqual({
      idle: 1,
      ready: "complete",
      url: "https://shop.example.com/",
      count: 2,
      doc: 0.1,
    });
    expect(readProbe(["complete"])).toBeUndefined();
    expect(readProbe(null)).toBeUndefined();
  });
});

describe("a navigation asked for before its request goes out", () => {
  it("is in flight from the ask until its document's request, or until the ask is dropped or a while has passed", () => {
    const requests = new Requests();
    expect(requests.event("Page.frameRequestedNavigation", { frameId: "F" }, "F", 0)).toBe(true);
    expect(requests.navigating(10)).toBe(true);
    requests.event("Network.requestWillBeSent", { requestId: "nav", type: "Document", frameId: "F" }, "F", 20);
    requests.event("Network.responseReceived", { requestId: "nav" }, "F", 30);
    expect(requests.navigating(40)).toBe(false);
    // biome-ignore lint/security/noSecrets: a DevTools event name, no secret.
    requests.event("Page.frameScheduledNavigation", { frameId: "F" }, "F", 100);
    requests.event("Page.frameClearedScheduledNavigation", { frameId: "F" }, "F", 110);
    expect(requests.navigating(120)).toBe(false);
    requests.event("Page.frameRequestedNavigation", { frameId: "F" }, "F", 200);
    expect(requests.navigating(200 + FRESH_REQUEST_MS)).toBe(false);
    // A child frame's navigation is the frame's own.
    expect(requests.event("Page.frameRequestedNavigation", { frameId: "child" }, "F", 2000)).toBe(false);
    expect(requests.navigating(2010)).toBe(false);
  });
});

describe("two looks of different kinds", () => {
  const probed = (over: Partial<Probe> = {}, tab = "t1") => ({ tab, probe: probe(over) });
  const tree = (over: Partial<Probe> = {}, tab = "t1") => ({ tab, probe: probe({ doc: TREE_DOC, count: 0, ...over }) });

  it("compare only what both have: never a navigation from the probe's document against the tree's, nor a change from their counts", () => {
    expect(compared(probed(), tree())).toBeUndefined();
    expect(compared(tree(), probed({ count: 9 }))).toBeUndefined();
    expect(outcomeOf(probed(), tree(), false)).toBeUndefined();
    // Another tab or address is a navigation whatever the looks were.
    expect(compared(probed(), tree({ url: "https://shop.example.com/cart" }))).toBe("navigated");
    expect(compared(tree(), probed({}, "t2"))).toBe("navigated");
    // Two looks from the tree compare their own counts, and name no document.
    expect(compared(tree(), tree())).toBe("none");
    expect(compared(tree(), tree({ count: 1 }))).toBe("changed");
  });
});
