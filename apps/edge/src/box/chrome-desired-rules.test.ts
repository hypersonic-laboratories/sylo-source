// The rules the Chrome's desired state and the lease are held to: the desired state only keeps or removes a hold and never
// grants one, an extension that does not say `desired` keeps getting explicit closes, each state is counted so a stale one is known, a claim that is added is told,
// two devices of the person do not fight over a lease, an offer alone does not keep a lease alive, and a lapse is not lost to a re-attach.
import { describe, expect, it } from "vitest";
import { ChromeSessions } from "./chrome-session.ts";
import type { Kept } from "./life.ts";
import { Chrome, disk, HOST, Process, settled } from "./restart-world.ts";
import { HELD_AWAY_MS, SESSION_AWAY_MS, SESSION_MS } from "./views.ts";

const device = (): WebSocket => ({}) as WebSocket;

async function offered(process: Process, socket: WebSocket, runId = "run-1") {
  const offer = await process.offer(socket, runId);
  if (offer?.type !== "view_offer") {
    throw new Error(`no offer: ${JSON.stringify(process.frames.get(socket)?.at(-1))}`);
  }
  return offer;
}

async function holding(chrome = new Chrome()) {
  const store = disk();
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

const told = (process: Process, socket: WebSocket) => (process.frames.get(socket) ?? []).filter((frame) => frame.type === "view_end");

describe("the desired state never grants a hold (finding 1)", () => {
  it("a take of another view of the Chrome leaves no other view of it held by the person in the record, so no state lists two holders", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working("run-1");
    await process.working("run-2");
    const [one, two] = [device(), device()];
    const first = await offered(process, one, "run-1");
    const second = await offered(process, two, "run-2");
    await process.join(first.session);
    await process.join(second.session);
    await process.take(one, first.view);
    expect(store.sessions.get(HOST)?.views[first.view]?.holder).toBe("person");
    await process.take(two, second.view);
    const views = store.sessions.get(HOST)?.views ?? {};
    expect(views[second.view]?.holder).toBe("person");
    expect(views[first.view]?.holder).toBe("sylo");
    const holders = (chrome.desireds.at(-1)?.views ?? []).filter((view) => view.holder === "person");
    expect(holders.map((view) => view.id)).toEqual([second.view]);
  });
});

describe("a Chrome that holds each window on its own (rig case 30)", () => {
  it("a take of task 2 leaves task 1, on the first window (named none), held in the record, in the state told, in the Chrome and at the edge", async () => {
    const store = disk();
    const chrome = new Chrome();
    chrome.perWindow = true;
    const process = new Process(store, chrome);
    await process.connect();
    await process.working("run-1");
    await process.working("run-2");
    const [one, two] = [device(), device()];
    const first = await offered(process, one, "run-1");
    const second = await offered(process, two, "run-2");
    // (task 1 works in the Chrome's first window, which a view is opened on without naming it; task 2 in a window of its own)
    expect(chrome.views.get(first.view)?.window).toBeUndefined();
    expect(chrome.views.get(second.view)?.window).toBeDefined();
    await process.join(first.session);
    await process.join(second.session);
    await process.take(one, first.view);
    await process.take(two, second.view);
    const views = store.sessions.get(HOST)?.views ?? {};
    expect(views[first.view]?.holder).toBe("person");
    expect(views[second.view]?.holder).toBe("person");
    const personal = (chrome.desireds.at(-1)?.views ?? []).filter((view) => view.holder === "person");
    expect(personal.map((view) => view.id).sort()).toEqual([first.view, second.view].sort());
    expect([...chrome.views.values()].map((view) => view.control)).toEqual(["person", "person"]);
    expect(process.handedBack.map((each) => each.runId)).toEqual([]);
    expect([...process.held].sort()).toEqual(["run-1", "run-2"]);
    // the first screen hands task 1 back: its window alone goes back to Sylo, and task 2 stays held
    process.views.receive(one, { type: "view_control", view: first.view, take: false });
    await settled();
    const after = store.sessions.get(HOST)?.views ?? {};
    expect([after[first.view]?.holder, after[second.view]?.holder]).toEqual(["sylo", "person"]);
    expect(process.handedBack.map((each) => each.runId)).toEqual(["run-1"]);
    expect(chrome.views.get(second.view)?.control).toBe("person");
    expect([...process.held]).toEqual(["run-2"]);
  });
});

describe("an extension that does not say `desired` keeps getting explicit closes (finding 2)", () => {
  const old = (): Chrome => {
    const chrome = new Chrome();
    chrome.does.desired = false;
    return chrome;
  };

  it("is told no desired state, in its admission or after", async () => {
    const chrome = old();
    const store = disk();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working("run-1");
    process.tasks.runs().ended("run-1", false, false, false, undefined);
    await settled();
    expect(chrome.desireds).toEqual([]);
    expect(chrome.unread).toEqual([]);
  });

  it("is asked to close the window and the view of a task that ends", async () => {
    const chrome = old();
    const store = disk();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working("run-1");
    await process.working("run-2");
    const offer = await offered(process, device(), "run-2");
    expect(chrome.windows.has("w2")).toBe(true);
    process.tasks.runs().ended("run-2", false, false, false, undefined);
    await settled();
    expect(chrome.windows.has("w2")).toBe(false);
    expect(chrome.views.has(offer.view)).toBe(false);
    expect(process.ops()).toContain("window_close");
  });

  it("is asked to close the view of a lease that lapses", async () => {
    const chrome = old();
    const { process, phone, offer, viewer } = await holding(chrome);
    viewer.close();
    process.views.closed(phone);
    await settled();
    process.advance(SESSION_AWAY_MS + 1000);
    await settled();
    expect(chrome.views.has(offer.view)).toBe(false);
    expect(process.ops()).toContain("view_close");
  });

  it("is asked to close a window it lists that no task claims, and a view it lists that the record lacks, when it is admitted", async () => {
    const chrome = old();
    const store = disk();
    const process = new Process(store, chrome);
    await process.connect();
    chrome.windows.add("w7");
    chrome.views.set("cOrphanOrphan1234", { run: "run-9", control: "sylo" });
    process.drop();
    await settled();
    await process.connect();
    expect(chrome.windows.has("w7")).toBe(false);
    expect(chrome.views.has("cOrphanOrphan1234")).toBe(false);
  });

  it("a Chrome that says `desired` is not sent the explicit closes: its desired state is told, and that closes", async () => {
    const chrome = new Chrome();
    const store = disk();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working("run-1");
    await process.working("run-2");
    process.tasks.runs().ended("run-2", false, false, false, undefined);
    await settled();
    expect(process.ops()).not.toContain("window_close");
    expect(chrome.windows.has("w2")).toBe(false);
  });
});

describe("each desired state is counted, and a claim that is added is told (finding 3)", () => {
  it("counts the states it tells up, through the admission, a claim and an end", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working("run-1");
    await process.working("run-2");
    process.tasks.runs().ended("run-2", false, false, false, undefined);
    await settled();
    const seqs = chrome.desireds.map((each) => each.seq);
    expect(seqs.every((seq) => typeof seq === "number")).toBe(true);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => (a ?? 0) - (b ?? 0)));
  });

  it("keeps counting up after the object restarted: the count is in the record", async () => {
    const store = disk();
    const chrome = new Chrome();
    const before = new Process(store, chrome);
    await before.connect();
    await before.working("run-1");
    const last = chrome.desireds.at(-1)?.seq ?? 0;
    before.reset();
    const after = new Process(store, chrome);
    await after.connect();
    expect(chrome.desireds.at(-1)?.seq ?? 0).toBeGreaterThan(last);
  });

  it("tells the Chrome the window a task has just been given, so it is never closed as one nobody claimed", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working("run-1");
    await process.working("run-2");
    expect(chrome.windows.has("w2")).toBe(true);
    expect(chrome.desireds.at(-1)?.windows).toEqual(expect.arrayContaining(["w1", "w2"]));
  });
});

describe("two devices of the person and one lease (finding 4)", () => {
  it("a second device that asks for the held view is offered it, and the first is told it is closed there (it does not ask again)", async () => {
    const { store, process, phone, offer } = await holding();
    const other = device();
    const again = await offered(process, other);
    expect(again.view).toBe(offer.view);
    expect(told(process, phone)).toEqual([expect.objectContaining({ view: offer.view, reason: "closed" })]);
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    // (the first device's later hand back is nothing: the view is the second device's now)
    process.views.receive(phone, { type: "view_control", view: offer.view, take: false });
    await settled();
    expect(process.handedBack).toEqual([]);
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
  });

  it("the same device asking again on its new connection displaces the old one without a word to it that would end its view", async () => {
    const { process, phone, offer } = await holding();
    const again = await offered(process, device());
    expect(again.view).toBe(offer.view);
    expect(told(process, phone)).toHaveLength(1);
  });
});

describe("an offer alone does not keep a lease alive (finding 5)", () => {
  it("a device that is offered the view and never joins leaves the lease lapsing from when its phone first went", async () => {
    const { store, process, phone, offer, viewer } = await holding();
    viewer.close();
    process.views.closed(phone);
    await settled();
    process.advance(HELD_AWAY_MS - 20_000);
    await settled();
    const again = await offered(process, device());
    expect(again.view).toBe(offer.view);
    // the offer's own minute passes unanswered, and the minute since the phone first went has passed with it
    process.advance(SESSION_MS + 1000);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]).toBeUndefined();
    expect(process.handedBack).toEqual([expect.objectContaining({ runId: "run-1", gave: true })]);
  });
});

describe("a lapse that meets a re-attach (finding 6)", () => {
  it("still ends the lease by its id, and the person's task is handed back once", async () => {
    const { store, process, offer } = await holding();
    process.drop();
    await settled();
    process.advance(SESSION_AWAY_MS - 1000);
    // the device's ask is in the line before the lapse runs
    process.views.receive(device(), { type: "view_open", requestId: "req-late", runId: "run-1" });
    process.advance(2000);
    await settled();
    expect(store.sessions.get(HOST)?.views[offer.view]).toBeUndefined();
    expect(process.handedBack).toEqual([expect.objectContaining({ runId: "run-1", gave: true })]);
    process.advance(SESSION_AWAY_MS);
    await settled();
    expect(process.handedBack).toHaveLength(1);
  });
});

describe("a state is never told while it would be older than a change under way", () => {
  it("is not told while the person's take is out, and the state told after lists the hold: a state from before the take never undoes it", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    await process.working();
    const phone = device();
    const offer = await offered(process, phone);
    await process.join(offer.session);
    const tellable: boolean[] = [];
    const answer = chrome.receive.bind(chrome);
    chrome.receive = (call) => {
      if (call.op === "view_control" && call.args.control === "person") {
        // a change to another task of the Chrome while the hand-over is out would tell a state that lists the view as the task's
        tellable.push(process.link.tellDesired(HOST));
      }
      return answer(call);
    };
    await process.take(phone, offer.view);
    expect(tellable).toEqual([false]);
    expect(store.sessions.get(HOST)?.views[offer.view]?.holder).toBe("person");
    expect(chrome.desireds.at(-1)?.views).toEqual([expect.objectContaining({ id: offer.view, holder: "person" })]);
    expect(process.link.tellDesired(HOST)).toBe(true);
  });

  it("is not in the admission while a window is being opened or a hand-over is out for the Chrome: the change tells it when it is over", async () => {
    const store = disk();
    const chrome = new Chrome();
    const process = new Process(store, chrome);
    await process.connect();
    const release = store.sessions.hold(HOST);
    process.drop();
    await settled();
    await process.connect();
    expect(process.admitted.at(-1)?.desired).toBeUndefined();
    expect(process.link.tellDesired(HOST)).toBe(false);
    release();
    expect(process.link.tellDesired(HOST)).toBe(true);
  });
});

describe("an extension that does not say `desired` is asked again for a close that was lost", () => {
  it("closes the view of a lease that lapsed after the first ask was lost", async () => {
    const chrome = new Chrome();
    chrome.does.desired = false;
    const { process, phone, offer, viewer } = await holding(chrome);
    viewer.close();
    process.views.closed(phone);
    await settled();
    chrome.lose.add("view_close");
    process.advance(SESSION_AWAY_MS + 1000);
    await settled();
    expect(chrome.views.has(offer.view)).toBe(false);
  });
});

describe("a lease is the person's device's, in the Chrome that opened it (finding 7)", () => {
  function memory(): Kept {
    const map = new Map<string, unknown>();
    return { get: (key) => map.get(key), put: (key, value) => void map.set(key, structuredClone(value)), delete: (key) => map.delete(key) };
  }
  const admit = (sessions: ChromeSessions, host: string): void =>
    void sessions.admit(host, { start: `s-${host}`, calls: true, resumes: true, listed: [], now: 1 });

  it("is not found in another Chrome than the one the run's window is claimed in", () => {
    const sessions = new ChromeSessions(memory());
    admit(sessions, "chrome-a");
    admit(sessions, "chrome-b");
    sessions.windows(() => "chrome-a").write({ start: "s-chrome-a", windows: { "run-1": { window: null } } });
    sessions.openView("chrome-b", "cview-b", { runId: "run-1", holder: "person" });
    expect(sessions.leaseOf("run-1")).toBeUndefined();
    sessions.openView("chrome-a", "cview-a", { runId: "run-1", holder: "person" });
    expect(sessions.leaseOf("run-1")).toEqual({ host: "chrome-a", id: "cview-a", view: expect.objectContaining({ holder: "person" }) });
  });

  it("is never the view a browser under a web grant opened: that is no device's lease", () => {
    const sessions = new ChromeSessions(memory());
    admit(sessions, "chrome-a");
    sessions.openView("chrome-a", "cview-web", { runId: "run-1", holder: "person", viaGrant: true });
    expect(sessions.leaseOf("run-1")).toBeUndefined();
  });
});
