import { beforeEach, describe, expect, test, vi } from "vitest";

import type { PartRead } from "./source";

const sent: string[] = [];
let linked = true;
vi.mock("@/features/chat/live-chat", () => ({
  liveChat: () => (linked ? {} : null),
  sendLive: (text: string) => sent.push(text),
}));
vi.mock("@/state/storage", () => {
  const memory = new Map<string, string>();
  return { zustandStorage: undefined, kv: memory };
});

const { sendAsMessage } = await import("./send-as-message");

const parts =
  (...texts: string[]) =>
  async (_id: string, part: number): Promise<PartRead> => ({ kind: "read", part, parts: texts.length, text: texts[part - 1] ?? "" });

beforeEach(() => {
  sent.length = 0;
  linked = true;
});

describe("sending a source's pasted words as a message", () => {
  test("sends every part to Chat, and is done after: a second tap sends nothing more", async () => {
    const source = { readPart: parts("first part", "second part") };
    expect(sendAsMessage.stand("a")).toBe("idle");
    expect(await sendAsMessage.send(source, "a")).toBe(true);
    expect(sent).toEqual(["first part", "second part"]);
    expect(sendAsMessage.stand("a")).toBe("sent");
    expect(await sendAsMessage.send(source, "a")).toBe(false);
    expect(sent).toHaveLength(2);
  });

  test("a tap while it goes does nothing", async () => {
    const source = { readPart: parts("words") };
    const first = sendAsMessage.send(source, "b");
    expect(sendAsMessage.stand("b")).toBe("sending");
    expect(await sendAsMessage.send(source, "b")).toBe(false);
    expect(await first).toBe(true);
    expect(sent).toEqual(["words"]);
  });

  test("words that can't be read send nothing, say so, and can be tried again", async () => {
    const failing = { readPart: async (): Promise<PartRead> => ({ kind: "failed", why: "offline" }) };
    expect(await sendAsMessage.send(failing, "c")).toBe(false);
    expect(sendAsMessage.stand("c")).toEqual({ failed: "The words couldn’t be read just now. Nothing was sent." });
    expect(sent).toEqual([]);
    expect(await sendAsMessage.send({ readPart: parts("back") }, "c")).toBe(true);
    expect(sendAsMessage.stand("c")).toBe("sent");
  });

  test("without a chat nothing is sent and nothing reads as sent", async () => {
    linked = false;
    expect(await sendAsMessage.send({ readPart: parts("words") }, "d")).toBe(false);
    expect(sendAsMessage.stand("d")).toEqual({ failed: "Chat isn’t connected just now. Nothing was sent." });
  });
});
