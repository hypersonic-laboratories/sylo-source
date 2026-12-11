// A task in the person's Chrome changes window in one place only: its page is opened again (`BrowserTasks.#openAgain`). The views of the run follow it there: a view the
// person holds goes with the run, hold and all, and every other view ends `expired`, which the phone asks again for. The phone that asks again for a lease made on another
// window gets the same view, pointed at the run's window, never `window_gone`. The extension is the stand-in of restart-world.ts.
import { describe, expect, it } from "vitest";
import { Chrome, disk, HOST, OTHER_START, Process, settled } from "./restart-world.ts";

const device = (): WebSocket => ({}) as WebSocket;

async function offered(process: Process, socket: WebSocket, runId = "run-1") {
  const offer = await process.offer(socket, runId);
  if (offer?.type !== "view_offer") {
    throw new Error(`no offer: ${JSON.stringify(process.frames.get(socket)?.at(-1))}`);
  }
  return offer;
}

const ended = (process: Process, socket: WebSocket) => (process.frames.get(socket) ?? []).filter((frame) => frame.type === "view_end");

/** A task in the person's Chrome, watched from a phone that joined its view; the person has taken the browser when `held`. */
async function watching(held: boolean) {
  const store = disk();
  const chrome = new Chrome();
  chrome.perWindow = true;
  const process = new Process(store, chrome);
  await process.connect();
  // (two tasks open pages in their Chrome, so the second works in a window of its own, which is what its view shows)
  await process.working("run-0");
  const browser = await process.working("run-1", { sees: true });
  const phone = device();
  const offer = await offered(process, phone);
  const viewer = await process.join(offer.session);
  if (held) {
    await process.take(phone, offer.view);
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
  }
  return { store, chrome, process, phone, offer, viewer, browser };
}

describe("the views of a run whose window was opened again", () => {
  it("end a view the person does not hold as expired, so the phone asks again and gets a view of the new window", async () => {
    const { store, chrome, process, phone, offer } = await watching(false);
    const before = store.sessions.get(HOST)?.views[offer.view]?.window;
    const reopened = await process.tasks.reopenWindow("run-1", before);
    await settled();
    expect(reopened?.window).toBeDefined();
    expect(reopened?.window).not.toBe(before);
    expect(ended(process, phone).at(-1)).toMatchObject({ type: "view_end", view: offer.view, reason: "expired" });
    expect(chrome.views.has(offer.view)).toBe(false);
    const again = await offered(process, phone);
    expect(again.view).not.toBe(offer.view);
    expect(chrome.views.get(again.view)?.window).toBe(reopened?.window);
    expect(store.sessions.get(HOST)?.views[again.view]?.window).toBe(reopened?.window);
  });

  it("opens the page the run last showed when its latest look is of a blank page (a window made again for it)", async () => {
    const { store, chrome, process, offer, browser } = await watching(false);
    const before = store.sessions.get(HOST)?.views[offer.view]?.window;
    // (a page other than the one the run was opened at, then a blank one: the window opened again is for the page it last showed, not for where it began)
    browser.observed({ title: "People", url: "https://www.lume.example.com/people", tabs: [], nodes: [], more: 0 }, false);
    browser.observed({ title: "", url: "about:blank", tabs: [], nodes: [], more: 0 }, false);
    const reopened = await process.tasks.reopenWindow("run-1", before);
    await settled();
    expect(reopened?.window).toBeDefined();
    expect(reopened?.window).not.toBe(before);
    expect(chrome.calls.filter((call) => call.op === "open").at(-1)?.args.url).toBe("https://www.lume.example.com/people");
  });

  it("after a restart of the object, opens the page the task last showed (kept sealed), not a fresh copy of the page it started on", async () => {
    const { store, chrome, process, offer, browser } = await watching(false);
    const before = store.sessions.get(HOST)?.views[offer.view]?.window;
    browser.observed({ title: "Form", url: "https://forms.example.com/f/abc123", tabs: [], nodes: [], more: 0 }, false);
    expect(store.pages.get("run-1")).toBe("https://forms.example.com/f/abc123");
    process.reset();
    const after = new Process(store, chrome);
    await after.connect();
    after.tasks.runs().launched("run-1", true);
    await settled();
    const reopened = await after.tasks.reopenWindow("run-1", before);
    await settled();
    expect(reopened?.window).toBeDefined();
    expect(chrome.calls.filter((call) => call.op === "open").at(-1)?.args.url).toBe("https://forms.example.com/f/abc123");
  });

  it("after the extension's worker starts again and lists none of its windows, the view asked for next shows the task's page, never a blank window in its place", async () => {
    const { chrome, process, browser } = await watching(false);
    browser.observed({ title: "Form", url: "https://forms.example.com/f/abc123", tabs: [], nodes: [], more: 0 }, false);
    // (a new worker knows nothing of the old one's windows: it lists none, and the edge drops the claims of the tasks working there)
    chrome.restart(OTHER_START);
    process.drop();
    await settled();
    await process.connect();
    const calls = chrome.calls.length;
    const phone = device();
    await process.offer(phone);
    // (the page is opened in a window of its own before the view is: more than one turn of the link)
    await settled();
    const again = (process.frames.get(phone) ?? []).filter((frame) => frame.type === "view_offer").at(-1);
    if (again?.type !== "view_offer") {
      throw new Error("no offer");
    }
    const since = chrome.calls.slice(calls);
    expect(since.filter((call) => call.op === "open").map((call) => call.args.url)).toEqual(["https://forms.example.com/f/abc123"]);
    // (one window for the task: the page opened again is the window its view shows)
    expect(chrome.views.get(again.view)?.window).toBe(since.find((call) => call.op === "open")?.args.window);
  });

  it("opens a task's page again once within the guard's time, across a restart of the object: the second ask gets the window the first made", async () => {
    const { store, chrome, process, offer } = await watching(false);
    const before = store.sessions.get(HOST)?.views[offer.view]?.window;
    const first = await process.tasks.reopenWindow("run-1", before);
    await settled();
    expect(first?.window).toBeDefined();
    const opens = chrome.calls.filter((call) => call.op === "window_new").length;
    process.reset();
    const after = new Process(store, chrome);
    await after.connect();
    after.tasks.runs().launched("run-1", true);
    await settled();
    const second = await after.tasks.reopenWindow("run-1", before);
    await settled();
    expect(chrome.calls.filter((call) => call.op === "window_new").length).toBe(opens);
    expect(second?.window).toBe(first?.window);
  });

  // (a task whose page the person holds makes no call, so its window is opened again after the hand-back at the earliest; the hold the lease keeps is moved by the
  // same entry point whenever the run's window and the lease's differ)
  it("take a view the person holds along to the run's window: the same view, the hold kept, no end told", async () => {
    const { store, chrome, process, phone, offer } = await watching(true);
    const runWindow = store.sessions.get(HOST)?.views[offer.view]?.window;
    store.sessions.moveView(HOST, offer.view, "w9");
    const view = chrome.views.get(offer.view);
    chrome.views.set(offer.view, { ...(view as NonNullable<typeof view>), window: "w9" });
    await process.views.windowChanged("run-1");
    await settled();
    expect(ended(process, phone)).toEqual([]);
    expect(store.sessions.get(HOST)?.views[offer.view]).toMatchObject({ holder: "person", window: runWindow });
    expect(chrome.views.get(offer.view)).toMatchObject({ control: "person", window: runWindow });
    expect(process.held.has("run-1")).toBe(true);
  });

  it("end a view the person holds as expired when the extension cannot be told of the move, and hand the task back", async () => {
    const { store, chrome, process, phone, offer } = await watching(true);
    store.sessions.moveView(HOST, offer.view, "w9");
    chrome.lose.add("view_open");
    await process.views.windowChanged("run-1");
    await settled();
    expect(ended(process, phone).at(-1)).toMatchObject({ type: "view_end", view: offer.view, reason: "expired" });
    expect(store.sessions.get(HOST)?.views[offer.view]).toBeUndefined();
    expect(process.held.has("run-1")).toBe(false);
  });
});

describe("the phone that asks again for a lease made on another window than the run's", () => {
  it("is served the same view, pointed at the run's window, with no view_end, and the hold kept", async () => {
    const { store, chrome, process, phone, offer, viewer } = await watching(true);
    // the phone is away; the lease names a window the run is not in (a move the lease never heard of)
    viewer.close();
    process.views.closed(phone);
    await settled();
    const runWindow = store.sessions.get(HOST)?.views[offer.view]?.window;
    store.sessions.moveView(HOST, offer.view, "w9");
    const view = chrome.views.get(offer.view);
    if (view === undefined) {
      throw new Error("no view in the extension");
    }
    chrome.views.set(offer.view, { ...view, window: "w9" });
    const other = device();
    const again = await offered(process, other);
    expect(again.view).toBe(offer.view);
    expect(ended(process, other)).toEqual([]);
    expect(ended(process, phone)).toEqual([]);
    expect(store.sessions.get(HOST)?.views[offer.view]).toMatchObject({ holder: "person", window: runWindow });
    expect(chrome.views.get(offer.view)).toMatchObject({ control: "person", window: runWindow });
  });

  it("is given a view of its own, the old lease ended as expired, when the extension cannot be told", async () => {
    const { store, chrome, process, phone, offer, viewer } = await watching(true);
    viewer.close();
    process.views.closed(phone);
    await settled();
    store.sessions.moveView(HOST, offer.view, "w9");
    chrome.lose.add("view_open");
    const other = device();
    await process.offer(other);
    expect(store.sessions.get(HOST)?.whys?.some((each) => each.view === offer.view && each.why === "expired")).toBe(true);
    expect(store.sessions.get(HOST)?.whys?.some((each) => each.why === "window_gone")).toBe(false);
  });
});
