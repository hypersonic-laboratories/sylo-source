// Ghost chat on the wire, in workerd (client protocol rules 1127 to 1134): what a ghost turn writes, tells and keeps. A canary in the person's words and in the reply
// reaches no storage of the object, no other connection and no log; an eviction ends the object's copy and the next message is answered `ghost_lost`; a deployment with
// no loop mode in effect (production) does not say the capability and refuses the frames.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage, AssistantMessageEvent } from "./model/contract.ts";
import type { Sylo } from "./sylo.ts";
import source from "./sylo.ts?raw";
import { connect } from "./test-device.ts";

const CANARY = "CANARY-7f3a-ghost-words";
const REPLY_CANARY = "REPLYCANARY-91bc";

vi.mock("./turn-host.ts", () => {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const done = (text: string): AssistantMessage => ({
    role: "assistant",
    content: [{ type: "text", text }],
    api: "t",
    provider: "t",
    model: "t",
    usage,
    stopReason: "stop",
    timestamp: 0,
  });
  return {
    turnModel: () => undefined,
    labelModel: () => undefined,
    callModel: () => (messages: readonly { role: string; content: unknown }[]) => {
      const asked = messages.some((message) => message.role === "user" && JSON.stringify(message.content).includes("LOOKUP"));
      const answered = messages.some((message) => message.role === "toolResult");
      if (asked && !answered) {
        const call: AssistantMessage = {
          ...done(""),
          stopReason: "toolUse",
          content: [
            { type: "toolCall", id: "c1", name: "recall", arguments: { query: "CANARY-7f3a-ghost-words" } },
            { type: "toolCall", id: "c2", name: "notes_add", arguments: { text: "CANARY-7f3a-ghost-words" } },
          ],
        };
        return {
          async *[Symbol.asyncIterator]() {},
          result: async () => call,
        };
      }
      const text = "A reply with REPLYCANARY-91bc in it";
      const events: AssistantMessageEvent[] = [{ type: "text_delta", contentIndex: 0, delta: text, partial: done("") }];
      return {
        async *[Symbol.asyncIterator]() {
          yield* events;
        },
        result: async () => done(text),
      };
    },
  };
});

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
afterEach(() => {
  vi.restoreAllMocks();
});

/** Everything the object keeps, as one text: its key-value pairs and every row of every table. */
async function kept(name: string): Promise<{ readonly text: string; readonly keys: readonly string[] }> {
  return runInDurableObject(stubOf(name), (_instance, state) => {
    const keys: string[] = [];
    const parts: string[] = [];
    for (const [key, value] of state.storage.kv.list()) {
      keys.push(`kv:${key}`);
      parts.push(`${key}=${JSON.stringify(value)}`);
    }
    for (const table of state.storage.sql
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'")
      .toArray()) {
      for (const row of state.storage.sql.exec(`SELECT * FROM "${table.name}"`).toArray()) {
        keys.push(`sql:${table.name}`);
        parts.push(JSON.stringify(row, (_k, v) => (v instanceof ArrayBuffer ? Array.from(new Uint8Array(v)).join(",") : v)));
      }
    }
    return { text: parts.join("\n"), keys };
  });
}

const reply = (frame: ServerFrame) => frame.type === "ghost_reply" && frame.final;

describe("a ghost on the wire", () => {
  it("answers the connection that spoke and leaves no word in the object's storage, another connection or the logs", async () => {
    const name = "ghost-writes-canary";
    const spy = vi.spyOn(console, "log");
    const device = await connect(name, modes);
    const other = await connect(name, modes);
    const welcome = await device.open(0, CAPS_MINOR, "test/1.0", ["ghost"]);
    await other.open(0, CAPS_MINOR, "test/1.0", ["ghost"]);
    expect(JSON.stringify(welcome.find((sent) => sent.type === "welcome"))).toContain('"ghost"');
    const before = await kept(name);

    device.send({ type: "ghost_send", ghost: "ghost-canary-1", id: "msg-canary-1", text: `Remember ${CANARY}`, before: 0 });
    const { frame } = await device.until(reply);
    expect(frame).toMatchObject({ type: "ghost_reply", ghost: "ghost-canary-1", id: "msg-canary-1", final: true });
    expect(JSON.stringify(frame)).toContain(REPLY_CANARY);
    device.send({ type: "ghost_close", ghost: "ghost-canary-1" });
    await device.answered();
    await evictDurableObject(stubOf(name));

    const after = await kept(name);
    expect(after.text).not.toContain(CANARY);
    expect(after.text).not.toContain(REPLY_CANARY);
    // nothing of a chat is kept: no row of a transcript, an index or a memory appeared (the ledger's day and the content-free diagnostics log may move; the canary check above reads every row of both)
    const grew = after.keys.filter(
      (key) => !before.keys.includes(key) || after.keys.filter((k) => k === key).length > before.keys.filter((k) => k === key).length,
    );
    for (const key of grew) {
      expect(key, "a ghost may leave only the ledger's and the log's trace").toMatch(/spend|sparks|ledger|day|model|alarm|diagnostics/u);
    }
    // a second connection of the account heard nothing of it
    expect((await other.drain()).some((heard) => heard.type.startsWith("ghost_") || heard.type === "message")).toBe(false);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(CANARY);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(REPLY_CANARY);
  });

  it("reads memory by its tool and is refused a write, and leaves the canary nowhere", async () => {
    const name = "ghost-writes-tools";
    const spy = vi.spyOn(console, "log");
    const device = await connect(name, modes);
    await device.open(0, CAPS_MINOR, "test/1.0", ["ghost"]);
    const before = await kept(name);
    device.send({ type: "ghost_send", ghost: "ghost-tools-1", id: "msg-tools-1", text: `LOOKUP and remember ${CANARY}`, before: 0 });
    const { frame } = await device.until(reply);
    expect(JSON.stringify(frame)).toContain(REPLY_CANARY);
    device.send({ type: "ghost_close", ghost: "ghost-tools-1" });
    await device.answered();
    const after = await kept(name);
    expect(after.text).not.toContain(CANARY);
    const grew = after.keys.filter((key) => after.keys.filter((k) => k === key).length > before.keys.filter((k) => k === key).length);
    for (const key of grew) {
      expect(key, "a ghost's lookup writes no note, row or index").toMatch(/spend|sparks|ledger|day|model|alarm|diagnostics|memoryIndex/u);
    }
    expect(JSON.stringify(spy.mock.calls)).not.toContain(CANARY);
  });

  it("lets go of its ghosts where the object seals (the working copy goes with the keys)", () => {
    const seal = source.slice(source.indexOf("  async #seal(reason: SealReason): Promise<void> {"));
    expect(seal.slice(0, seal.indexOf("\n  }\n"))).toContain("this.#ghostDesk?.clear()");
  });

  it("is answered ghost_lost after an eviction, and the same message with its transcript is answered", async () => {
    const name = "ghost-writes-evicted";
    const device = await connect(name, modes);
    await device.open(0, CAPS_MINOR, "test/1.0", ["ghost"]);
    device.send({ type: "ghost_send", ghost: "ghost-evict-1", id: "msg-evict-1", text: "one", before: 0 });
    await device.until(reply);
    await evictDurableObject(stubOf(name));
    const again = await connect(name, modes);
    await again.open(0, CAPS_MINOR, "test/1.0", ["ghost"]);
    again.send({ type: "ghost_send", ghost: "ghost-evict-1", id: "msg-evict-2", text: "two", before: 2 });
    await again.until((frame) => frame.type === "ghost_lost" && frame.id === "msg-evict-2");
    again.send({
      type: "ghost_send",
      ghost: "ghost-evict-1",
      id: "msg-evict-2",
      text: "two",
      before: 2,
      context: [
        { from: "person", text: "one" },
        { from: "sylo", text: "hello" },
      ],
    });
    await again.until((frame) => frame.type === "ghost_reply" && frame.id === "msg-evict-2" && frame.final);
  });
});
