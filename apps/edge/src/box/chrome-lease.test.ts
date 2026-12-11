// One lease per held view: the person's hold of their own Chrome is a lease in the edge's session record, and the phone's two connections and the
// Chrome's link only attach to it and detach from it, in any order. The lease ends when the person closes or hands back, the task ends, the Chrome says the tab is
// gone, or nobody has been attached for the session's ten minutes. The Chrome is told the full desired state (views with their holder, live windows) at every
// admission and after every end, so a close that was lost once is corrected by the next message. The extension is the stand-in of restart-world.ts.
import { describe, expect, it } from "vitest";
import { Chrome, disk, HOST, OTHER_START, Process, settled } from "./restart-world.ts";
import { HELD_AWAY_MS, SESSION_AWAY_MS } from "./views.ts";

const device = (): WebSocket => ({}) as WebSocket;

async function offered(process: Process, socket: WebSocket, runId = "run-1") {
  const offer = await process.offer(socket, runId);
  if (offer?.type !== "view_offer") {
    throw new Error(`no offer: ${JSON.stringify(process.frames.get(socket)?.at(-1))}`);
  }
  return offer;
}

/** A task in the person's Chrome, watched from a phone that joined its view and took the browser. */
async function holding() {
  const store = disk();
  const chrome = new Chrome();
  const process = new Process(store, chrome);
  await process.connect();
  await process.working();
  const phone = device();
  const offer = await offered(process, phone);
  const viewer = await process.join(offer.session);
  await process.take(phone, offer.view);
  expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
  return { store, chrome, process, phone, offer, viewer };
}

const ended = (process: Process, socket: WebSocket) => (process.frames.get(socket) ?? []).filter((frame) => frame.type === "view_end");

describe("the lease of a held view across the loss of the phone and of the Chrome, in any order", () => {
  it("Chrome away first, then the phone's chat socket closes: the record keeps holder person, and the next view_open from a new socket is offered the same view id", async () => {
    const { store, process, phone, offer } = await holding();
    process.drop();
    await settled();
    process.views.closed(phone);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    expect(ended(process, phone)).toEqual([]);
    const again = await offered(process, device());
    expect(again.view).toBe(offer.view);
    expect(again.session).not.toBe(offer.session);
    expect(process.held.has("run-1")).toBe(true);
  });

  it("Chrome away, then the /view socket closes: no end", async () => {
    const { store, process, phone, offer, viewer } = await holding();
    process.drop();
    await settled();
    viewer.close();
    await settled();
    expect(ended(process, phone)).toEqual([]);
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    expect(process.logs.some(([event, fields]) => event === "box.view" && (fields.step === "ended" || fields.step === "orphans_closed"))).toBe(false);
  });

  it("Phone away, then Chrome away, then the object restarts: the same view is offered again with the person holding", async () => {
    const { store, chrome, process, phone, offer, viewer } = await holding();
    viewer.close();
    process.views.closed(phone);
    await settled();
    process.drop();
    await settled();
    process.reset();
    const after = new Process(store, chrome);
    // (the Chrome is not back yet: the phone is offered the lease, not refused as offline)
    const again = await offered(after, device());
    expect(again.view).toBe(offer.view);
    await after.connect();
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    expect(chrome.views.get(offer.view)?.control).toBe("person");
    expect(chrome.desireds.at(-1)?.views).toEqual([expect.objectContaining({ id: offer.view, holder: "person" })]);
  });

  it("a Chrome-first-then-phone close order on a held view keeps the lease, and the Chrome that comes back is told it still holds", async () => {
    const { store, chrome, process, phone, offer, viewer } = await holding();
    process.drop();
    await settled();
    viewer.close();
    process.views.closed(phone);
    await settled();
    await process.connect();
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    expect(chrome.views.get(offer.view)?.control).toBe("person");
    expect(process.ops()).not.toContain("view_close");
    expect(process.ops()).not.toContain("view_control sylo");
    expect(chrome.desireds.at(-1)?.views).toEqual([expect.objectContaining({ id: offer.view, holder: "person" })]);
    expect(process.handedBack).toEqual([]);
  });

  it("Chrome away and the phone re-attaches: it is offered the view, not refused chrome_offline, and told the link is away once joined", async () => {
    const { process, phone, offer, viewer } = await holding();
    viewer.close();
    process.views.closed(phone);
    await settled();
    process.drop();
    await settled();
    const back = device();
    const again = await offered(process, back);
    expect(again.view).toBe(offer.view);
    expect((process.frames.get(back) ?? []).some((frame) => frame.type === "view_refused")).toBe(false);
    const joined = await process.join(again.session);
    expect(joined.notes.map((note) => JSON.parse(note) as { link?: string }).filter((note) => note.link !== undefined)).toEqual([
      expect.objectContaining({ link: "away" }),
    ]);
  });

  it("the phone is away for a minute while the Chrome's link stands: the lease lapses, the task is handed back as lapsed once, the phone is told, and the Chrome is told the view is gone", async () => {
    const { store, chrome, process, phone, offer, viewer } = await holding();
    viewer.close();
    process.views.closed(phone);
    await settled();
    process.advance(HELD_AWAY_MS - 1000);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    process.advance(2000);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]).toBeUndefined();
    expect(process.handedBack).toEqual([expect.objectContaining({ runId: "run-1", gave: true, how: "lapsed" })]);
    expect(process.handedBack[0]?.text).toMatch(/screen closed/);
    expect(chrome.views.has(offer.view)).toBe(false);
    expect(chrome.desireds.at(-1)?.views).toEqual([]);
    process.advance(SESSION_AWAY_MS);
    await settled();
    expect(process.handedBack).toHaveLength(1);
  });

  it("the phone is away while the task's hand-over stands (a sign-in, and the person is fetching a code): the lease waits the session's ten minutes, not a minute", async () => {
    const { store, process, phone, offer, viewer } = await holding();
    process.handOver("run-1");
    viewer.close();
    process.views.closed(phone);
    await settled();
    process.advance(HELD_AWAY_MS + 5000);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    expect(process.handedBack).toEqual([]);
    // they come back from the other app: the same view, the same hold
    const back = await offered(process, device());
    expect(back.view).toBe(offer.view);
    await process.join(back.session);
    process.advance(HELD_AWAY_MS * 3);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    expect(process.handedBack).toEqual([]);
  });

  it("the phone is away and nobody comes back to a hand-over: the lease still ends, at the session's ten minutes, and the task is told as lapsed", async () => {
    const { store, process, phone, offer, viewer } = await holding();
    process.handOver("run-1");
    viewer.close();
    process.views.closed(phone);
    await settled();
    process.advance(SESSION_AWAY_MS + 1000);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]).toBeUndefined();
    expect(process.handedBack).toEqual([expect.objectContaining({ runId: "run-1", gave: true, how: "lapsed" })]);
  });

  it("the phone is away and so is the Chrome's link: neither is the person's fault alone, so the lease waits the session's ten minutes", async () => {
    const { store, process, phone, offer, viewer } = await holding();
    viewer.close();
    process.views.closed(phone);
    process.drop();
    await settled();
    process.advance(HELD_AWAY_MS + 5000);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    expect(process.handedBack).toEqual([]);
    process.advance(SESSION_AWAY_MS);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]).toBeUndefined();
  });

  it("a phone that comes back inside the minute keeps the browser, and is not handed back later", async () => {
    const { store, process, phone, offer, viewer } = await holding();
    viewer.close();
    process.views.closed(phone);
    await settled();
    process.advance(HELD_AWAY_MS - 5000);
    await settled();
    const back = await offered(process, device());
    await process.join(back.session);
    process.advance(HELD_AWAY_MS * 3);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    expect(process.handedBack).toEqual([]);
    void viewer;
  });

  it("tells the Chrome that no phone is attached while it is gone, so it sends no pictures, and that one is again as it comes back", async () => {
    const { chrome, process, phone, offer, viewer } = await holding();
    expect(chrome.desireds.at(-1)?.views).toEqual([expect.objectContaining({ id: offer.view, holder: "person" })]);
    expect(chrome.desireds.at(-1)?.views[0]).not.toHaveProperty("attached");
    viewer.close();
    process.views.closed(phone);
    await settled();
    expect(chrome.desireds.at(-1)?.views).toEqual([expect.objectContaining({ id: offer.view, attached: false })]);
    const back = await offered(process, device());
    await process.join(back.session);
    expect(chrome.desireds.at(-1)?.views[0]).not.toHaveProperty("attached");
  });

  it("the Chrome is away for ten minutes while the phone watches: the lease lapses the same way, once, and the phone is told it expired", async () => {
    const { store, process, phone, offer } = await holding();
    process.drop();
    await settled();
    process.advance(SESSION_AWAY_MS + 1000);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]).toBeUndefined();
    expect(ended(process, phone)).toEqual([expect.objectContaining({ view: offer.view, reason: "expired" })]);
    expect(process.handedBack).toEqual([expect.objectContaining({ runId: "run-1", gave: true })]);
  });
});

describe("the Chrome coming back to a lease", () => {
  it("under the same worker: the viewer is told away then back, nothing ends, and no timer ends the lease later", async () => {
    const { store, process, phone, offer, viewer } = await holding();
    process.drop();
    await settled();
    await process.connect();
    expect(viewer.notes.map((note) => (JSON.parse(note) as { link?: string }).link).filter((link) => link !== undefined)).toEqual(["away", "back"]);
    expect(store.sessions.get(HOST)?.views[offer.view]).toEqual(expect.not.objectContaining({ chromeAway: expect.anything() }));
    process.advance(SESSION_AWAY_MS + 1000);
    await settled();
    expect(ended(process, phone)).toEqual([]);
    expect(process.handedBack).toEqual([]);
  });

  it("under a new worker: the lease ends as the Chrome's exit, the phone is told, and the task is handed back once", async () => {
    const { store, chrome, process, phone, offer, viewer } = await holding();
    viewer.close();
    process.views.closed(phone);
    await settled();
    process.drop();
    await settled();
    chrome.restart(OTHER_START);
    await process.connect();
    expect(store.sessions.get(HOST)?.views).toEqual({});
    expect(process.handedBack).toEqual([expect.objectContaining({ runId: "run-1", gave: true })]);
    expect(store.sessions.whyEnded(HOST, offer.view)).toBe("chrome_exit");
    expect(process.logs.some(([event, fields]) => event === "box.view" && fields.step === "ended" && fields.reason === "chrome_exit")).toBe(true);
  });

  it("an extension that no longer lists the view ends it as its tab gone, and hands the task back once", async () => {
    const { store, chrome, process, offer } = await holding();
    process.drop();
    await settled();
    chrome.views.delete(offer.view);
    await process.connect();
    expect(store.sessions.get(HOST)?.views).toEqual({});
    expect(process.handedBack).toEqual([expect.objectContaining({ runId: "run-1", gave: true })]);
  });
});

describe("the desired state the Chrome is told", () => {
  it("is sent at admission and after a task ends while linked: the ended task's window and view are not in it", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    expect(chrome.desireds).toHaveLength(1);
    await process.working("run-1");
    await process.working("run-2");
    expect(chrome.windows.has("w2")).toBe(true);
    const phone = device();
    const offer = await offered(process, phone, "run-2");
    const told = chrome.desireds.length;
    process.tasks.runs().ended("run-2", false, false, false, undefined);
    await settled();
    expect(chrome.desireds.length).toBeGreaterThan(told);
    expect(chrome.desireds.at(-1)).toMatchObject({ views: [], windows: ["w1"] });
    expect(chrome.windows.has("w2")).toBe(false);
    expect(chrome.views.has(offer.view)).toBe(false);
  });

  it("Stop of a first-window task while the link is down: the next admission's desired windows exclude w1", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working("run-1");
    process.drop();
    await settled();
    process.tasks.runs().ended("run-1", false, false, false, undefined);
    await settled();
    await process.connect();
    expect(process.admitted.at(-1)).toMatchObject({ desired: { views: [], windows: [] } });
    expect(chrome.windows.size).toBe(0);
  });

  it("the same, after an object restart in between", async () => {
    const store = disk();
    const chrome = new Chrome();
    const before = new Process(store, chrome);
    await before.connect();
    await before.working("run-1");
    await before.working("run-2");
    before.drop();
    await settled();
    before.tasks.runs().ended("run-1", false, false, false, undefined);
    before.tasks.runs().ended("run-2", false, false, false, undefined);
    await settled();
    before.reset();
    const after = new Process(store, chrome);
    await after.connect();
    expect(after.admitted.at(-1)).toMatchObject({ desired: { views: [], windows: [] } });
    expect(chrome.windows.size).toBe(0);
    expect(store.sessions.get(HOST)?.windows).toEqual({});
  });
});

describe("the page of a task's window moving on in the person's Chrome", () => {
  it("hands back a task the person holds, as the page moving on, with no hand back from them, and the Chrome is not told they gave it", async () => {
    const { store, process, offer } = await holding();
    // (the task asked for the hand-over before the person took it)
    process.handOver("run-1");
    process.advance(5000);
    process.pageMoved("w1");
    await settled();
    expect(process.handedBack).toEqual([expect.objectContaining({ runId: "run-1", gave: true, how: "moved" })]);
    expect(process.handedBack[0]?.text).toMatch(/page they were on changed/);
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("sylo");
  });

  it("leaves a task the person took on their own with them: a page moving on is no end of a hold they began", async () => {
    const { store, process, offer } = await holding();
    process.advance(5000);
    process.pageMoved("w1");
    await settled();
    process.advance(5000);
    process.pageMoved("w1");
    await settled();
    expect(process.handedBack).toEqual([]);
    expect(process.moved).toEqual([]);
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
  });

  it("answers a task only asking for them, with nothing held", async () => {
    const process = new Process(disk(), new Chrome());
    await process.connect();
    await process.working();
    process.handOver("run-1");
    process.advance(5000);
    process.pageMoved("w1");
    await settled();
    expect(process.moved).toEqual(["run-1"]);
    expect(process.handedBack).toEqual([]);
  });

  it("does not answer for a page that settled before it was handed over, a window nobody works in, or a task never handed anything", async () => {
    const process = new Process(disk(), new Chrome());
    await process.connect();
    await process.working();
    process.pageMoved("w1");
    await settled();
    process.handOver("run-1");
    process.advance(2000);
    process.pageMoved("w1", 9000);
    process.pageMoved("w9");
    await settled();
    expect(process.moved).toEqual([]);
    process.advance(5000);
    process.pageMoved("w1");
    await settled();
    expect(process.moved).toEqual(["run-1"]);
  });
});
