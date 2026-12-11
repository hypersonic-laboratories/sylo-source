// The chat a choice card was asked in (rule 33, from `CHOICE_THREAD_MINOR`): an optional `thread` on the `choice` `card`, as an approval card has it, and a
// connection below the minor is sent the card without it, since its strict schema refuses a member it does not know.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { CHOICE_THREAD_MINOR, PROTOCOL_MINOR, type ServerFrame, serverFrameSchema } from "./frames.ts";

const card = (thread?: string): ServerFrame => ({
  type: "card",
  cardId: "card-1",
  kind: "choice",
  state: "open",
  title: "Which day?",
  options: [
    { id: "option-1", label: "Friday" },
    { id: "option-2", label: "Saturday" },
  ],
  multiple: false,
  ...(thread === undefined ? {} : { thread }),
});

describe("a choice card's chat", () => {
  it("is the minor after the Connect card's, and the codec's newest at the time", () => {
    expect(CHOICE_THREAD_MINOR).toBe(201);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(CHOICE_THREAD_MINOR);
  });

  it("is read and written by a connection of the minor, and is optional", () => {
    expect(serverFrameSchema.safeParse(card("side-1")).success).toBe(true);
    expect(serverFrameSchema.safeParse(card()).success).toBe(true);
    expect(decodeServerFrame(encodeServerFrame(card("side-1"), CHOICE_THREAD_MINOR))).toEqual({ ok: true, frame: card("side-1") });
    expect(decodeServerFrame(encodeServerFrame(card(), CHOICE_THREAD_MINOR))).toEqual({ ok: true, frame: card() });
  });

  it("is refused where it is no id", () => {
    expect(serverFrameSchema.safeParse({ ...card(), thread: "" }).success).toBe(false);
    expect(serverFrameSchema.safeParse({ ...card(), thread: 5 }).success).toBe(false);
  });

  it("is left off for a connection below the minor, the rest of the card as it was", () => {
    const wire = JSON.parse(encodeServerFrame(card("side-1"), CHOICE_THREAD_MINOR - 1)) as Record<string, unknown>;
    expect(wire).not.toHaveProperty("thread");
    expect(wire).toMatchObject({ type: "card", kind: "choice", cardId: "card-1", title: "Which day?" });
    expect(JSON.parse(encodeServerFrame(card("side-1"), CHOICE_THREAD_MINOR))).toHaveProperty("thread", "side-1");
  });

  it("leaves an approval card's chat alone below the minor, which has it from minor 3", () => {
    const approval: ServerFrame = { type: "card", cardId: "card-2", kind: "approval", state: "open", action: "AAAA", expires: 9, thread: "side-1" };
    expect(JSON.parse(encodeServerFrame(approval, CHOICE_THREAD_MINOR - 1))).toHaveProperty("thread", "side-1");
  });
});
