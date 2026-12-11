// Capability `task_card_ops` (change `changes/task_card_ops.md`): Undo on "Added to To Do" is a `todo_op` that removes and Try again is `run_retry`. Both go only to
// and from a connection that said it, name an id and never carry words, and a build without the capability sends nothing for either.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import type { ClientFrame, ServerFrame } from "./frames.ts";
import { ChatSession, type Step } from "./session.ts";

const ITEM = "t-bbbbbbbbbb";
const RUN = "r-aaaaaaaaaa";
const speech = (caps: string[]) => ({ role: "client", minor: CAPS_MINOR, caps: new Set(caps) }) as const;
const wire = (frame: object) => JSON.stringify({ v: 1, ...frame });

function session(): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    client: "test-client/1.0",
    now: () => 1,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
  });
}
function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}
function openWith(caps: string[]): ChatSession {
  const chat = session();
  chat.connected();
  feed(
    chat,
    { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps } as ServerFrame,
    { type: "presence", state: "idle", since: 1 },
    { type: "pong" },
  );
  return chat;
}
function sent(step: Step): ClientFrame[] {
  return step.frames.map((text) => {
    const decoded = decodeClientFrame(text);
    if (!decoded.ok) {
      throw new Error(`refused: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

describe("task_card_ops", () => {
  it("is a named capability with no minor, said in a build's hello", () => {
    expect(CAPS.task_card_ops).not.toHaveProperty("minor");
    expect(ADVERTISED_CAPS).toContain("task_card_ops");
  });

  it("takes a todo_op that removes only from a connection that said it, naming the item and nothing else", () => {
    const remove = wire({ type: "todo_op", opId: "op-1", op: "remove", id: ITEM });
    expect(receiveClientFrame("open", remove, speech(["todos"]))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", remove, speech(["task_card_ops"]))).toMatchObject({ ok: true });
    for (const extra of [{ done: true }, { via: "chat" }, { name: "Milk" }, { keys: [] }]) {
      expect(receiveClientFrame("open", wire({ type: "todo_op", opId: "op-1", op: "remove", id: ITEM, ...extra }), speech(["task_card_ops"])).ok).toBe(false);
    }
    expect(receiveClientFrame("open", wire({ type: "todo_op", opId: "op-1", op: "remove" }), speech(["task_card_ops"])).ok).toBe(false);
  });

  it("takes run_retry only from a connection that said it, naming the run and nothing else", () => {
    const retry = wire({ type: "run_retry", runId: RUN });
    expect(receiveClientFrame("open", retry, speech([]))).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", retry, speech(["task_card_ops"]))).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", wire({ type: "run_retry", runId: RUN, text: "Try it again" }), speech(["task_card_ops"])).ok).toBe(false);
    expect(receiveClientFrame("open", wire({ type: "run_retry" }), speech(["task_card_ops"])).ok).toBe(false);
  });

  it("sends Undo and Try again as those frames and no message, where the connection speaks it", () => {
    const chat = openWith(["task_card_ops", "todos"]);
    expect(chat.takesTaskCardOps).toBe(true);
    expect(sent(chat.removeTodo("op-1", ITEM))).toEqual([{ type: "todo_op", opId: "op-1", op: "remove", id: ITEM }]);
    expect(sent(chat.retryRun(RUN))).toEqual([{ type: "run_retry", runId: RUN }]);
  });

  it("sends nothing for either where the connection does not speak it: Undo answers unsupported and Try again is not kept", () => {
    const chat = openWith(["todos"]);
    expect(chat.takesTaskCardOps).toBe(false);
    const undo = chat.removeTodo("op-1", ITEM);
    expect(undo.frames).toEqual([]);
    expect(undo.events).toEqual([{ kind: "todo_result", opId: "op-1", outcome: "unsupported" }]);
    expect(chat.retryRun(RUN).frames).toEqual([]);
  });

  it("refuses a malformed id before anything is sent", () => {
    const chat = openWith(["task_card_ops"]);
    expect(chat.removeTodo("op-1", "not an id").frames).toEqual([]);
    expect(chat.retryRun("not an id").frames).toEqual([]);
  });
});
