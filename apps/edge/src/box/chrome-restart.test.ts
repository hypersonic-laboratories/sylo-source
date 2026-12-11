// The Durable Object restarts under the same extension worker, for what is not a held view (chrome-lease.test.ts has those): the window an ended task leaves in the
// person's Chrome, a view the extension keeps that the edge has no record of, and why a view ended. Nothing is owed the extension any more: it is told the whole
// desired state at each admission, so whatever a restart or a lost close left behind is closed by the next one. The extension is the stand-in of restart-world.ts.
import { describe, expect, it } from "vitest";
import { wireReason } from "./chrome-session.ts";
import { REPLACE_AFTER_MS } from "./mac-link.ts";
import { Chrome, disk, HOST, OTHER_START, Process, START, settled } from "./restart-world.ts";
import { HELD_AWAY_MS } from "./views.ts";

const device = (): WebSocket => ({}) as WebSocket;

async function offered(process: Process, socket: WebSocket) {
  const offer = await process.offer(socket);
  if (offer?.type !== "view_offer") {
    throw new Error(`no offer: ${JSON.stringify(process.frames.get(socket)?.at(-1))}`);
  }
  return offer;
}

const STALE = `c${"s".repeat(16)}`;

describe("a restart of the object while the person's Chrome has windows and views", () => {
  it("D4: a task's end strands nothing across a restart: its claim went in its turn, and the desired state closes its window and the stale hold", async () => {
    const store = disk();
    const chrome = new Chrome();
    const before = new Process(store, chrome);
    await before.connect();
    await before.working("run-1");
    await before.working("run-2");
    expect(chrome.windows.has("w2")).toBe(true);
    // a hold of the person the edge has no record of (an offer a restart lost)
    chrome.views.set(STALE, { run: "run-2", control: "person" });
    // the task ends, and the object is reset after it: the same worker is admitted by a woken one
    before.tasks.runs().ended("run-2", false, false, false, undefined);
    await settled();
    expect(store.sessions.get(HOST)?.windows).toEqual({ "run-1": { window: null } });
    before.reset();
    const after = new Process(store, chrome);
    await after.connect();
    await settled();
    expect(after.admitted.at(-1)).toMatchObject({ desired: { views: [], windows: ["w1"] } });
    expect(chrome.windows.has("w2")).toBe(false);
    expect(chrome.views.has(STALE)).toBe(false);
    // the run has no claim left, and the first task keeps its window
    expect(store.sessions.get(HOST)?.windows).toEqual({ "run-1": { window: null } });
  });

  it("D1: a view the extension keeps that a restarted edge has no record of is closed by the desired state at the admission, with no close asked", async () => {
    const store = disk();
    const chrome = new Chrome();
    chrome.views.set(STALE, { run: "run-1", control: "sylo" });
    const process = new Process(store, chrome);
    await process.connect();
    await settled();
    expect(chrome.views.has(STALE)).toBe(false);
    expect(process.ops()).not.toContain("view_close");
  });

  it("a view the person closed whose close was lost is not in the next desired state, which closes it", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working();
    const ana = device();
    const offer = await offered(process, ana);
    chrome.lose.add("view_close");
    process.views.receive(ana, { type: "view_close", view: offer.view });
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]).toBeUndefined();
    // (the desired state told after the end, while linked, closed it already)
    expect(chrome.views.has(offer.view)).toBe(false);
    expect(chrome.desireds.at(-1)?.views).toEqual([]);
  });

  it("tells why a view ended: the Chrome ending it while its run goes on is one the phone asks again for, not a lost window", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working();
    const ana = device();
    const offer = await offered(process, ana);
    await process.views.browserEnded(HOST, START, offer.view);
    await settled();
    expect(process.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_end", view: offer.view, reason: wireReason("expired") });
    expect(store.sessions.whyEnded(HOST, offer.view)).toBe("expired");
  });

  it("a held view nobody attaches to lapses after a minute from when its phone went, even across a second restart", async () => {
    const store = disk();
    const chrome = new Chrome();
    const before = new Process(store, chrome);
    await before.connect();
    await before.working();
    const phone = device();
    const offer = await offered(before, phone);
    await before.join(offer.session, true);
    await before.take(phone, offer.view);
    before.reset();
    const after = new Process(store, chrome);
    await after.connect();
    await settled();
    expect(chrome.views.get(offer.view)?.control).toBe("person");
    after.advance(HELD_AWAY_MS - 1000);
    await settled();
    expect(chrome.views.has(offer.view)).toBe(true);
    // another restart does not start the ten minutes again
    after.reset();
    const later = new Process(store, chrome);
    await later.connect();
    await settled();
    expect(chrome.views.has(offer.view)).toBe(true);
    later.advance(1000);
    await settled();
    expect(chrome.views.has(offer.view)).toBe(false);
    expect(store.sessions.whyEnded(HOST, offer.view)).toBe("expired");
  });

  it("a woken object ends the views nobody holds (their phones went with the old instance), so the next ask opens a view of its own", async () => {
    const store = disk();
    const chrome = new Chrome();
    const before = new Process(store, chrome);
    await before.connect();
    await before.working();
    const offer = await offered(before, device());
    for (let each = 0; each < 63; each++) {
      const id = `c${String(each).padStart(16, "0")}`;
      store.sessions.openView(HOST, id, { runId: `other-${each}`, holder: "sylo" });
      chrome.views.set(id, { run: `other-${each}`, control: "sylo" });
    }
    before.reset();
    const after = new Process(store, chrome);
    await after.connect();
    await settled();
    expect(store.sessions.get(HOST)?.views).toEqual({});
    expect(chrome.views.size).toBe(0);
    const again = await offered(after, device());
    expect(again.view).not.toBe(offer.view);
    expect(chrome.views.has(again.view)).toBe(true);
  });
});

describe("the views a new admission must not trust", () => {
  it("S5: a browser's connection under a web grant is never given the person's lease: it is not offered the lease's view, and the lease stays", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working();
    const phone = device();
    const offer = await offered(process, phone);
    await process.join(offer.session, true);
    await process.take(phone, offer.view);
    const web = device();
    process.companions.add(web);
    const again = await process.offer(web);
    // (the extension opens no other view of a tab the person holds: the browser is told no, never handed the person's view)
    expect(again?.type === "view_offer" ? again.view : undefined).not.toBe(offer.view);
    expect(chrome.views.get(offer.view)?.control).toBe("person");
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    expect(process.handedBack).toEqual([]);
  });

  it("S5: an extension that does not say it resumes, admitted under a new worker, has its views ended as the Chrome's exit, and nothing is asked of the new worker", async () => {
    const store = disk();
    const chrome = new Chrome();
    chrome.does.resumes = false;
    const process = new Process(store, chrome);
    await process.connect();
    await process.working();
    const ana = device();
    const offer = await offered(process, ana);
    process.drop();
    await settled();
    const asked = chrome.calls.length;
    chrome.restart(OTHER_START);
    // (the other worker is admitted in the place of the older connection once that has stood a while)
    process.advance(REPLACE_AFTER_MS + 1000);
    await process.connect();
    await settled();
    expect(process.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_end", view: offer.view, reason: wireReason("chrome_exit") });
    expect(chrome.calls.slice(asked).map((call) => call.op)).toEqual([]);
    expect(store.sessions.get(HOST)?.views).toEqual({});
    expect(store.sessions.get(HOST)?.resumes).toBeUndefined();
  });

  it("N5: a view the extension no longer lists ends expired (its run goes on), and nothing is asked of the extension", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working();
    const ana = device();
    const offer = await offered(process, ana);
    await process.join(offer.session, true);
    process.drop();
    await settled();
    // its tab closed while the link was down
    chrome.views.delete(offer.view);
    await process.connect();
    await settled();
    expect(store.sessions.whyEnded(HOST, offer.view)).toBe("expired");
    expect(process.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_end", view: offer.view, reason: wireReason("expired") });
    expect(process.ops()).not.toContain("view_close");
  });

  it("S1: the windows an admitted Chrome lists are not reconciled against the record of the Chrome the tasks work in", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working("run-1");
    expect(store.sessions.get(HOST)?.windows).toEqual({ "run-1": { window: null } });
    // another Chrome is admitted and lists no window: the tasks' Chrome is not the one it speaks for
    process.tasks.chromeListed(START, [], "chrome-b");
    await settled();
    expect(store.sessions.get(HOST)?.windows).toEqual({ "run-1": { window: null } });
    // control: the Chrome's own list does
    process.tasks.chromeListed(START, [], HOST);
    expect(store.sessions.get(HOST)?.windows).toEqual({});
  });

  it("N2: a Chrome that has as many views as the record keeps is refused another, not given one a blip of the link would release", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working();
    for (let each = 0; each < 64; each++) {
      store.sessions.openView(HOST, `c${String(each).padStart(16, "0")}`, { runId: `other-${each}`, holder: "sylo" });
    }
    const ana = device();
    const refused = await process.offer(ana);
    expect(refused).toBeUndefined();
    expect(process.frames.get(ana)?.at(-1)).toMatchObject({ type: "view_refused", code: "unavailable" });
    expect(process.ops()).not.toContain("view_open");
  });

  it("S3: an extension that resumes but lists no views is told the edge holds none, and a desired state with none, so it lets go of whatever it holds", async () => {
    const store = disk();
    const chrome = new Chrome();
    chrome.does.lists = false;
    chrome.views.set(STALE, { run: "run-1", control: "person" });
    const process = new Process(store, chrome);
    await process.connect();
    await settled();
    expect(process.admitted.at(-1)).toMatchObject({ resumed: [], desired: { views: [] } });
    expect(chrome.views.has(STALE)).toBe(false);
  });

  it("R2.2: the window of a task that ended goes from the record of the Chrome it worked in, not the one the line serves now", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working("run-1");
    await process.working("run-2");
    expect(chrome.windows.has("w2")).toBe(true);
    // another Chrome is paired and served by the line now
    const other = new Chrome();
    other.host = "chrome-b";
    other.start = OTHER_START;
    await process.connect(other);
    store.sessions.admit("chrome-b", { start: OTHER_START, calls: true, resumes: true, listed: [], windows: ["w1"], now: 1 });
    process.serving = "chrome-b";
    process.tasks.runs().ended("run-2", false, false, false, undefined);
    await settled();
    expect(store.sessions.get(HOST)?.windows).toEqual({ "run-1": { window: null } });
    expect(store.sessions.get("chrome-b")?.windows).toEqual({});
    expect(other.calls).toEqual([]);
    // the Chrome it worked in is told the windows it should have, through its own link
    expect(chrome.windows.has("w2")).toBe(false);
  });
});
