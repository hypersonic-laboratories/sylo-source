// "Rebuild Mepedia", driven the way the app drives it: src/core's real chat store over a socket that never touches the network, a pretend
// Sylo on its far end that answers the rebuild as the edge does (../noted/pretend), and the live holder the row reads (./live).
import { KEEPING_MINOR, PROTOCOL_MINOR, REBUILD_MINOR, REBUILD_PROGRESS_MINOR } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { type PretendOptions, PretendSylo } from "../noted/pretend";
import { LiveRebuild, REBUILD_MAY_TAKE_MS, SLOW_MS } from "./live";
import { SAMPLE_REBUILD_MS, SampleRebuild } from "./sample";
import type { RebuildState } from "./source";
import { progressWords, REBUILD_SPARKS, rebuilding, rebuildView } from "./view";

function chatOn(sylo: PretendSylo) {
  let ids = 0;
  return new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => sylo.socket(),
    newId: () => `msg-${++ids}`,
    random: () => 0.5,
    now: () => Date.now(),
  });
}

async function signedIn(options: Partial<PretendOptions> = {}, open = true) {
  const sylo = new PretendSylo({ now: () => Date.now(), minor: REBUILD_MINOR, ...options });
  const chat = chatOn(sylo);
  let ops = 0;
  const live = new LiveRebuild({ newId: () => `op-${++ops}` });
  live.link(chat);
  const states: RebuildState[] = [];
  live.subscribe(() => states.push(live.getState()));
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  if (open) sylo.latest?.open();
  return { sylo, chat, live, states };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("asking for the pages to be written again", () => {
  test("shows the ask on its way, sends the one frame, and reads the answer: started with how many pages", async () => {
    const { sylo, live, states } = await signedIn({ after: 50 });
    expect(live.getState()).toEqual({ status: "idle" });
    live.start();
    expect(live.getState()).toEqual({ status: "asking" });
    await vi.advanceTimersByTimeAsync(60);
    expect(live.getState()).toEqual({ status: "started", pages: 42 });
    expect(sylo.askedRebuild).toEqual([{ type: "pages_rebuild", opId: "op-1" }]);
    expect(states.map((state) => state.status)).toEqual(["asking", "started"]);
  });

  test("a press while it is on its way sends nothing more; a second ask after the answer is answered running", async () => {
    const { sylo, live } = await signedIn({ after: 100 });
    live.start();
    live.start();
    expect(sylo.askedRebuild).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(150);
    expect(live.getState().status).toBe("started");
    live.start();
    await vi.advanceTimersByTimeAsync(150);
    expect(live.getState()).toEqual({ status: "running" });
    expect(sylo.askedRebuild).toHaveLength(2);
  });

  test.each(["recent", "nothing", "spent", "off", "unavailable"] as const)("reads a no for %s as that reason", async (why) => {
    const { live } = await signedIn({ rebuild: { why } });
    live.start();
    await vi.waitFor(() => expect(live.getState().status).toBe(why));
    expect(live.getState()).toEqual({ status: why });
  });

  test("a Sylo at the minor the apps speak (the global raise) is offered the ask and answers it, and the row is there", async () => {
    expect(SESSION_MINOR).toBe(PROTOCOL_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(REBUILD_MINOR);
    const { sylo, live } = await signedIn({ minor: SESSION_MINOR, rebuild: { pages: 9 } });
    expect(live.available()).toBe(true);
    live.start();
    await vi.waitFor(() => expect(live.getState()).toEqual({ status: "started", pages: 9 }));
    expect(sylo.askedRebuild).toEqual([{ type: "pages_rebuild", opId: "op-1" }]);
  });

  test("not connected: says so and sends nothing", async () => {
    const { sylo, live } = await signedIn({}, false);
    live.start();
    expect(live.getState()).toEqual({ status: "offline" });
    expect(sylo.askedRebuild).toEqual([]);
  });

  test("a Sylo from before the frame is told nothing, and the row says it needs to update", async () => {
    const { sylo, live } = await signedIn({ minor: KEEPING_MINOR });
    live.start();
    expect(live.getState()).toEqual({ status: "older" });
    expect(sylo.askedRebuild).toEqual([]);
  });

  test("the row is there while not connected and on a Sylo that takes the ask, and gone on one that does not", async () => {
    const taking = await signedIn({}, false);
    expect(taking.live.available()).toBe(true);
    taking.sylo.latest?.open();
    await vi.waitFor(() => expect(taking.chat.getSnapshot().isOpen).toBe(true));
    expect(taking.live.available()).toBe(true);

    // the minors main speaks today: the frame is not taken on the connection, so there is nothing to tap
    const older = await signedIn({ minor: KEEPING_MINOR }, false);
    expect(older.live.available()).toBe(true);
    let told = 0;
    older.live.subscribe(() => {
      told += 1;
    });
    older.sylo.latest?.open();
    await vi.waitFor(() => expect(older.live.available()).toBe(false));
    expect(told).toBeGreaterThan(0);
    expect(older.sylo.askedRebuild).toEqual([]);
  });

  test("an ask nobody answers reads silent after a while, and an answer that comes later still lands", async () => {
    const { sylo, live } = await signedIn({ rebuild: { pages: 7 } });
    sylo.hold = true;
    live.start();
    await vi.advanceTimersByTimeAsync(SLOW_MS + 1);
    expect(live.getState()).toEqual({ status: "silent" });
    sylo.release();
    await vi.waitFor(() => expect(live.getState()).toEqual({ status: "started", pages: 7 }));
  });

  test("the connection lost with the ask on its way reads offline", async () => {
    const { sylo, live } = await signedIn({ after: 5_000 });
    live.start();
    sylo.latest?.drop();
    await vi.waitFor(() => expect(live.getState().status).toBe("offline"));
  });

  test("a rebuild nothing says ended reads idle after the time it may take, so a press then asks again", async () => {
    const { sylo, live } = await signedIn({ rebuild: { pages: 12 } });
    live.start();
    await vi.waitFor(() => expect(live.getState()).toEqual({ status: "started", pages: 12 }));
    await vi.advanceTimersByTimeAsync(REBUILD_MAY_TAKE_MS - 1_000);
    expect(rebuilding(live.getState())).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(live.getState()).toEqual({ status: "idle" });
    expect(rebuilding(live.getState())).toBe(false);
    live.start();
    expect(sylo.askedRebuild).toHaveLength(2);
  });

  test("a later answer of running starts the stretch again", async () => {
    const { live } = await signedIn({ rebuild: { pages: 5 } });
    live.start();
    await vi.waitFor(() => expect(live.getState().status).toBe("started"));
    await vi.advanceTimersByTimeAsync(REBUILD_MAY_TAKE_MS - 1_000);
    live.start();
    await vi.waitFor(() => expect(live.getState().status).toBe("running"));
    await vi.advanceTimersByTimeAsync(REBUILD_MAY_TAKE_MS - 1_000);
    expect(live.getState().status).toBe("running");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(live.getState().status).toBe("idle");
  });

  test("settling lets go of the answer; unlinking lets go of everything and hears nothing more", async () => {
    const { sylo, chat, live } = await signedIn();
    live.start();
    await vi.waitFor(() => expect(live.getState().status).toBe("started"));
    live.settle();
    expect(live.getState()).toEqual({ status: "idle" });
    live.unlink(chat);
    expect(live.getState()).toEqual({ status: "idle" });
    live.start();
    expect(live.getState()).toEqual({ status: "offline" });
    expect(sylo.askedRebuild).toHaveLength(1);
  });
});

describe("how far the rebuild has got", () => {
  test("a check asks nothing to be written, and the row shows the pages written and that the rest come over the nights", async () => {
    const { sylo, live } = await signedIn({ minor: REBUILD_PROGRESS_MINOR, rebuild: { progress: { done: 38, total: 120 } } });
    live.refresh();
    await vi.waitFor(() => expect(live.getState()).toEqual({ status: "running", done: 38, total: 120 }));
    expect(sylo.askedRebuild).toEqual([{ type: "pages_rebuild", opId: "op-1", check: true }]);
    expect(progressWords(live.getState())).toBe("38 of 120 rewritten · the rest over the next nights");
    const { row, said } = rebuildView(live.getState(), "Sylo");
    expect(row.line).toBe("38 of 120 rewritten · the rest over the next nights");
    expect(said).toBeUndefined();
    expect(rebuilding(live.getState())).toBe(true);
  });

  test("reads done when every elected page is written, and a press then asks the person again", async () => {
    const { live } = await signedIn({ minor: REBUILD_PROGRESS_MINOR, rebuild: { progress: { done: 120, total: 120 } } });
    live.refresh();
    await vi.waitFor(() => expect(live.getState()).toEqual({ status: "done", done: 120, total: 120 }));
    expect(rebuildView(live.getState(), "Sylo").row.line).toBe("Done · 120 of 120 rewritten");
    expect(rebuilding(live.getState())).toBe(false);
  });

  test("a check with no rebuild known leaves the row as it was", async () => {
    const { live } = await signedIn({ minor: REBUILD_PROGRESS_MINOR });
    live.refresh();
    await vi.advanceTimersByTimeAsync(50);
    expect(live.getState()).toEqual({ status: "idle" });
    expect(rebuildView(live.getState(), "Sylo").row.line).toBe("Write your pages again from your notes.");
  });

  test("a Sylo below 203 is sent no check and the row keeps its words", async () => {
    const { sylo, live } = await signedIn({ minor: REBUILD_MINOR });
    live.refresh();
    await vi.advanceTimersByTimeAsync(50);
    expect(sylo.askedRebuild).toEqual([]);
    expect(live.getState()).toEqual({ status: "idle" });
  });

  test("a second ask answered running carries the counts, and is not timed out while pages wait for the nights", async () => {
    const { live } = await signedIn({ minor: REBUILD_PROGRESS_MINOR, rebuild: { why: "running", progress: { done: 5, total: 40 } } });
    live.start();
    await vi.waitFor(() => expect(live.getState()).toEqual({ status: "running", done: 5, total: 40 }));
    await vi.advanceTimersByTimeAsync(REBUILD_MAY_TAKE_MS + 1000);
    expect(live.getState().status).toBe("running");
  });
});

describe("the sample build's pretend", () => {
  test("starts the first time and says running after", async () => {
    const sample = new SampleRebuild();
    sample.start();
    expect(sample.getState()).toEqual({ status: "asking" });
    await vi.advanceTimersByTimeAsync(SAMPLE_REBUILD_MS + 1);
    expect(sample.getState().status).toBe("started");
    sample.start();
    await vi.advanceTimersByTimeAsync(SAMPLE_REBUILD_MS + 1);
    expect(sample.getState()).toEqual({ status: "running" });
  });
});

describe("the words", () => {
  const view = (status: RebuildState["status"]) => rebuildView({ status }, "Sylo");

  test("the sheet says what it does, how long, and what it costs in Sparks", () => {
    const { sheet } = view("idle");
    expect(sheet.title).toBe("Rebuild Mepedia?");
    expect(sheet.what).toBe("Sylo writes your pages again from your notes.");
    expect(sheet.time).toBe("About 10 to 20 minutes; pages update as they are written.");
    expect(sheet.cost).toBe("Uses up to about 250M Sparks. On the Free plan that is a whole week's Sparks.");
    expect(REBUILD_SPARKS).toBe(250_000_000);
    expect([sheet.confirm, sheet.decline]).toEqual(["Rebuild", "Not now"]);
  });

  test("started says how many pages; running, and a press while it runs, say it is already at it; recent says so; nothing is said before an ask or while it is on its way", () => {
    expect(view("started").said).toEqual({ words: "Rebuilding. Pages update as they are written.", failed: false });
    expect(rebuildView({ status: "started", pages: 31 }, "Sylo").said?.words).toBe("Rebuilding 31 pages. Pages update as they are written.");
    expect(rebuildView({ status: "started", pages: 1 }, "Sylo").said?.words).toBe("Rebuilding 1 page. Pages update as they are written.");
    expect(rebuildView({ status: "started", pages: 31 }, "Sylo", true).said?.words).toBe("Already rebuilding 31 pages. Pages update as they are written.");
    expect(view("running").said?.words).toBe("Already rebuilding. Pages update as they are written.");
    expect(rebuilding({ status: "started" })).toBe(true);
    expect(rebuilding({ status: "running" })).toBe(true);
    expect(rebuilding({ status: "asking" })).toBe(false);
    expect(rebuilding({ status: "recent" })).toBe(false);
    expect(view("recent").said?.words).toBe("Rebuilt a short while ago.");
    expect(view("idle").said).toBeUndefined();
    expect(view("asking").said).toBeUndefined();
    expect(view("asking").row.busy).toBe(true);
  });

  test("the row's hint says what a press does: asks first when idle, says how it stands while pages are being written", () => {
    expect(view("idle").row.hint).toBe("Asks you to confirm first");
    expect(view("recent").row.hint).toBe("Asks you to confirm first");
    for (const status of ["started", "running"] as const) {
      expect(view(status).row.hint).toBe("Tells you how the rebuild is going");
      expect(view(status).row.hint).not.toContain("confirm");
    }
  });

  test("every other state has one short plain line, and none uses a dash or a word the app avoids", () => {
    for (const status of ["nothing", "spent", "off", "unavailable", "offline", "older", "silent"] as const) {
      const words = view(status).said?.words ?? "";
      expect(words.length).toBeGreaterThan(10);
      expect(words).not.toMatch(/—|–|\b(agent|assistant|bot)\b/i);
    }
  });
});
