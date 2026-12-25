// A run one sync leaves out (client protocol, rules 154 and 281): not listed, but not forgotten until the next sync ends, so a frame that names it
// before then is taken. Without that its steps and its end were ignored, and its card spun until the reader's own grace ran out.
import { describe, expect, it } from "vitest";
import { encodeServerFrame } from "./codec.ts";
import type { ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 17, 12, 0, 0);

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step["events"] {
  return frames.flatMap((frame) => chat.received(encodeServerFrame(frame)).events);
}

/** One connection's sync, whole, naming what `frames` name. */
function sync(chat: ChatSession, ...frames: ServerFrame[]): Step["events"] {
  chat.connected();
  return feed(
    chat,
    { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
    { type: "presence", state: "idle", since: AT },
    ...frames,
    { type: "pong" },
  );
}

const start: ServerFrame = { type: "run_start", runId: "run-1", title: "Filling the cart", at: AT, brief: "Fill the cart", kind: "browser" };
const step: ServerFrame = { type: "run_step", runId: "run-1", stepId: "s1", state: "running", label: "Opening the shop", at: AT + 1000 };
const end: ServerFrame = { type: "run_end", runId: "run-1", outcome: "done", at: AT + 2000, summary: "The cart is full." };

/** A chat that held the run and its step when its connection dropped, and whose next sync left the run out. */
function leftOut(): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  sync(chat, start, step);
  chat.disconnected();
  sync(chat);
  return chat;
}

describe("a run one sync leaves out", () => {
  it("is not listed", () => {
    expect([...leftOut().runs.keys()]).toEqual([]);
  });

  it("ends as its end says, with the steps it had", () => {
    const chat = leftOut();
    expect(feed(chat, end)).toMatchObject([
      { kind: "run_end", outcome: "done", at: AT + 2000, run: { runId: "run-1", brief: "Fill the cart", steps: [{ stepId: "s1" }] } },
    ]);
    // once
    expect(feed(chat, end)).toEqual([]);
  });

  it("is listed again by a step or an update that names it, as it was held", () => {
    const stepped = leftOut();
    feed(stepped, { ...step, stepId: "s2", label: "Adding milk" });
    expect(stepped.runs.get("run-1")).toMatchObject({ title: "Filling the cart", steps: [{ stepId: "s1" }, { stepId: "s2" }] });

    const updated = leftOut();
    feed(updated, { type: "run_update", runId: "run-1", state: "running", label: "Adding milk" });
    expect(updated.runs.get("run-1")).toMatchObject({ title: "Filling the cart", label: "Adding milk", steps: [{ stepId: "s1" }] });
  });

  it("is said to be listed again even by a step it had", () => {
    expect(feed(leftOut(), step)).toMatchObject([{ kind: "run_update", run: { runId: "run-1" } }]);
  });

  it("ends as the next sync says, and is forgotten once that sync too leaves it out", () => {
    const told = leftOut();
    told.disconnected();
    expect(sync(told, end)).toContainEqual(expect.objectContaining({ kind: "run_end", outcome: "done" }));

    const untold = leftOut();
    untold.disconnected();
    sync(untold);
    expect(feed(untold, step, end)).toEqual([]);
    expect([...untold.runs.keys()]).toEqual([]);
  });

  it("keeps the frames of a run listed again, for the next launch", () => {
    const chat = leftOut();
    feed(chat, { type: "run_update", runId: "run-1", state: "running", label: "Adding milk" });
    expect(chat.keepableOpen).toMatchObject([
      { type: "run_start", runId: "run-1" },
      { type: "run_update", runId: "run-1" },
    ]);
  });
});
