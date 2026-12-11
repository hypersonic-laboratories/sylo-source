// The person's ask to write their Mepedia pages again over the wire, in workerd (client protocol, rules 969 to 971): a device of minor 118 is
// answered with how many pages the articles desk will write, or with why none will be; a desk that throws, or has no keys, is `unavailable`; the
// ask is unknown below the minor and from a companion; and the answer carries no word of a page. The desk's own rules are tested with the desk.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { type PagesRebuildResultFrame, REBUILD_MINOR, REBUILD_PROGRESS_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArticlesDesk, type RebuildAnswer } from "./page-articles.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { connect, type Device } from "./test-device.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

function resultOf(frames: readonly ServerFrame[], opId: string): PagesRebuildResultFrame {
  const found = frames.find((frame) => frame.type === "pages_rebuild_result" && frame.opId === opId);
  if (found?.type !== "pages_rebuild_result") {
    throw new Error(`no answer to ${opId} among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

async function ask(device: Device, opId: string): Promise<PagesRebuildResultFrame> {
  device.send({ type: "pages_rebuild", opId });
  return resultOf(await device.drain(), opId);
}

/** A device whose connection said `minor` in a real hello: the apps' own by default, which the edge welcomes at (the minors are one). */
async function opened(name: string, minor = SESSION_MINOR): Promise<Device> {
  const device = await connect(name);
  await device.open(0, minor);
  return device;
}

describe("the ask to write the pages again", () => {
  it("answers started with the desk's page count", async () => {
    const rebuild = vi.spyOn(ArticlesDesk.prototype, "rebuild").mockResolvedValue({ started: true, pages: 31 });
    const device = await opened("rebuild-started");
    expect(await ask(device, "op-1")).toEqual({ type: "pages_rebuild_result", opId: "op-1", started: true, pages: 31 });
    expect(rebuild).toHaveBeenCalledTimes(1);
    device.close();
  });

  it("answers each reason the desk gives, and asking twice reaches the desk twice", async () => {
    const answers: RebuildAnswer[] = [
      { started: false, why: "running" },
      { started: false, why: "nothing" },
      { started: false, why: "off" },
    ];
    const rebuild = vi.spyOn(ArticlesDesk.prototype, "rebuild");
    const device = await opened("rebuild-whys");
    for (const [at, answer] of answers.entries()) {
      rebuild.mockResolvedValueOnce(answer);
      expect(await ask(device, `op-${at}`)).toEqual({
        type: "pages_rebuild_result",
        opId: `op-${at}`,
        started: false,
        why: answer.started ? "unavailable" : answer.why,
      });
    }
    expect(rebuild).toHaveBeenCalledTimes(answers.length);
    device.close();
  });

  it("answers a check with how far the rebuild has got and starts nothing, and gives a connection below 203 no counts", async () => {
    const rebuild = vi.spyOn(ArticlesDesk.prototype, "rebuild");
    const status = vi.spyOn(ArticlesDesk.prototype, "rebuildStatus");
    status.mockReturnValue({ started: false, why: "running", progress: { done: 38, total: 120, finished: false } });
    const device = await opened("rebuild-check");
    device.send({ type: "pages_rebuild", opId: "op-1", check: true });
    expect(resultOf(await device.drain(), "op-1")).toEqual({
      type: "pages_rebuild_result",
      opId: "op-1",
      started: false,
      why: "running",
      done: 38,
      total: 120,
    });
    status.mockReturnValue({ started: false, why: "idle" });
    device.send({ type: "pages_rebuild", opId: "op-2", check: true });
    expect(resultOf(await device.drain(), "op-2")).toEqual({ type: "pages_rebuild_result", opId: "op-2", started: false, why: "idle" });
    expect(rebuild).not.toHaveBeenCalled();
    device.close();
    const older = await opened("rebuild-check-old", REBUILD_PROGRESS_MINOR - 1);
    rebuild.mockResolvedValue({ started: false, why: "running", progress: { done: 1, total: 5, finished: false } });
    expect(await ask(older, "op-3")).toEqual({ type: "pages_rebuild_result", opId: "op-3", started: false, why: "running" });
    older.close();
  });

  it("answers unavailable when the desk has no keys, and when it throws", async () => {
    const rebuild = vi.spyOn(ArticlesDesk.prototype, "rebuild");
    const device = await opened("rebuild-unavailable");
    rebuild.mockRejectedValueOnce(new SealedStoreLocked());
    expect(await ask(device, "op-1")).toMatchObject({ started: false, why: "unavailable" });
    rebuild.mockRejectedValueOnce(new Error("boom"));
    expect(await ask(device, "op-2")).toMatchObject({ started: false, why: "unavailable" });
    device.close();
  });

  it("is answered to a real hello at the apps' minor, which is above the rebuild's, and at the rebuild's own minor", async () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(REBUILD_MINOR);
    const rebuild = vi.spyOn(ArticlesDesk.prototype, "rebuild").mockResolvedValue({ started: true, pages: 5 });
    for (const minor of [SESSION_MINOR, REBUILD_MINOR]) {
      const device = await connect(`rebuild-hello-${minor}`);
      device.send({ type: "hello", minor, afterSeq: 0 });
      expect(await device.take(1)).toMatchObject([{ type: "welcome", minor }]);
      expect(await ask(device, "op-1")).toEqual({ type: "pages_rebuild_result", opId: "op-1", started: true, pages: 5 });
      device.close();
    }
    expect(rebuild).toHaveBeenCalledTimes(2);
  });

  it("is unknown to a connection of the minor just below, which is told so and not answered", async () => {
    const rebuild = vi.spyOn(ArticlesDesk.prototype, "rebuild");
    const device = await opened("rebuild-old", REBUILD_MINOR - 1);
    device.send({ type: "pages_rebuild", opId: "op-1" });
    const frames = await device.drain();
    expect(frames.some((frame) => frame.type === "pages_rebuild_result")).toBe(false);
    expect(frames.find((frame) => frame.type === "error")).toMatchObject({ code: "unknown_frame" });
    expect(rebuild).not.toHaveBeenCalled();
    device.close();
  });

  it("is answered outside the order frames are handled in: a chat frame behind it is served while the rebuild is still being set up", async () => {
    let release: (answer: RebuildAnswer) => void = () => undefined;
    const held = new Promise<RebuildAnswer>((resolve) => {
      release = resolve;
    });
    vi.spyOn(ArticlesDesk.prototype, "rebuild").mockReturnValue(held);
    const device = await opened("rebuild-outside-queue");
    device.send({ type: "pages_rebuild", opId: "op-1" });
    // A queued ping stands for any frame after it (a chat send among them): it is served at once, well inside the queue's hold of 10 seconds, with the rebuild unanswered.
    const began = Date.now();
    const served = await device.drain();
    expect(Date.now() - began).toBeLessThan(5000);
    expect(served.some((frame) => frame.type === "pages_rebuild_result")).toBe(false);
    release({ started: true, pages: 7 });
    await vi.waitFor(async () => {
      const frames = await device.drain();
      expect(frames).toContainEqual({ type: "pages_rebuild_result", opId: "op-1", started: true, pages: 7 });
    });
    device.close();
  });

  it("answers a browser companion's heads_get with none while the Sylo has pinned none (rule 967)", async () => {
    const device = await opened("rebuild-heads");
    device.send({ type: "heads_get", requestId: "heads-1", from: 0 });
    expect(await device.drain()).toContainEqual({ type: "heads", requestId: "heads-1", heads: [], more: false });
    device.close();
  });

  it("answers heads_get with the chain the Sylo pinned, from the head asked for", async () => {
    vi.spyOn(SyloKeys.prototype, "chainHeads").mockReturnValue([new Uint8Array([1, 2, 3, 250]), new Uint8Array([9, 8])]);
    const device = await opened(`${encodeBase64url(new Uint8Array(32).fill(7))}.main`);
    device.send({ type: "heads_get", requestId: "heads-2", from: 0 });
    expect(await device.drain()).toContainEqual({ type: "heads", requestId: "heads-2", heads: ["AQID-g", "CQg"], more: false });
    device.send({ type: "heads_get", requestId: "heads-3", from: 1 });
    expect(await device.drain()).toContainEqual({ type: "heads", requestId: "heads-3", heads: ["CQg"], more: false });
    device.close();
  });
});
