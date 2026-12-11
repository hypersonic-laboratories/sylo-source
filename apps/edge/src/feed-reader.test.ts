// The reader's loop on its own: how it ends when the call going is cut off.
import { describe, expect, it } from "vitest";
import { type ReaderInput, runReader } from "./feed-reader.ts";
import type { ToolCall } from "./model/contract.ts";
import type { ToolModel } from "./turn-host.ts";

function input(model: ToolModel, controller: AbortController, tools: Partial<ReaderInput["tools"]> = {}): ReaderInput {
  return {
    model,
    system: "system",
    user: "user",
    declarations: [],
    tools: {
      search: async () => "results",
      read: async () => "page",
      write: () => ({ ok: false, problem: "no" }),
      ...tools,
    },
    limits: { steps: 4, searches: 2, reads: 2 },
    budget: { mayStep: () => true, charge: () => undefined },
    signal: controller.signal,
    now: () => 0,
  };
}

describe("runReader when the signal aborts", () => {
  it("ends as spent, not by throwing, when the model call is cut off", async () => {
    const controller = new AbortController();
    const model: ToolModel = async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    };
    expect(await runReader(input(model, controller))).toMatchObject({ end: "spent", steps: 1 });
  });

  it("ends as spent when a tool call is cut off", async () => {
    const controller = new AbortController();
    const call: ToolCall = { type: "toolCall", id: "s", name: "web_search", arguments: { query: "x" } };
    const model: ToolModel = async () =>
      ({
        role: "assistant",
        content: [call],
        stopReason: "toolUse",
        usage: { cost: { total: 0 } },
        timestamp: 0,
      }) as never;
    const tools = {
      search: async () => {
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      },
    };
    expect(await runReader(input(model, controller, tools))).toMatchObject({ end: "spent" });
  });

  it("still throws a failure that is not an abort", async () => {
    const controller = new AbortController();
    const model: ToolModel = async () => {
      throw new Error("boom");
    };
    await expect(runReader(input(model, controller))).rejects.toThrow("boom");
  });
});

describe("runReader's calls of one reply", () => {
  const reply = (calls: ToolCall[]): never =>
    ({ role: "assistant", content: calls, stopReason: "toolUse", usage: { cost: { total: 0 } }, timestamp: 0 }) as never;
  const search = (id: string, query: string): ToolCall => ({ type: "toolCall", id, name: "web_search", arguments: { query } });

  it("sends the searches of one reply out together, and answers them in the order asked", async () => {
    const controller = new AbortController();
    const going: string[] = [];
    const released = Promise.withResolvers<void>();
    const tools = {
      search: async (query: string) => {
        going.push(query);
        // Neither search ends until both are out: run one after the other, the second would never go and this would wait for ever.
        if (going.length === 2) {
          released.resolve();
        }
        await released.promise;
        return `found ${query}`;
      },
    };
    const calls = [search("a", "first"), search("b", "second")];
    let step = 0;
    const model: ToolModel = async (messages) => {
      step += 1;
      if (step === 1) {
        return reply(calls);
      }
      const answers = messages.flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : []));
      expect(answers).toEqual(["a", "b"]);
      return reply([{ type: "toolCall", id: "k", name: "feed_skip", arguments: { reason: "thin" } }]);
    };
    const result = await Promise.race([
      runReader(input(model, controller, tools)),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the second search never went out")), 2_000)),
    ]);
    expect(result).toMatchObject({ end: "skipped", searches: 2 });
    expect(going).toEqual(["first", "second"]);
  });

  it("waits for the searches still going before it ends on an abort, so their cost is booked first", async () => {
    const controller = new AbortController();
    let slowEnded = false;
    const tools = {
      search: async (query: string) => {
        if (query === "first") {
          controller.abort();
          throw new DOMException("aborted", "AbortError");
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
        slowEnded = true;
        return "late";
      },
    };
    const model: ToolModel = async () => reply([search("a", "first"), search("b", "second")]);
    await runReader(input(model, controller, tools));
    expect(slowEnded).toBe(true);
  });

  it("holds the search limit with searches going together", async () => {
    const controller = new AbortController();
    let ran = 0;
    const tools = {
      search: async () => {
        ran += 1;
        return "results";
      },
    };
    const model: ToolModel = async () => reply([search("a", "one"), search("b", "two"), search("c", "three")]);
    const result = await runReader(input(model, controller, tools));
    expect(ran).toBe(2);
    expect(result).toMatchObject({ searches: 2, refusedTools: expect.any(Number) });
  });

  it("runs nothing that comes after a write", async () => {
    const controller = new AbortController();
    let searched = 0;
    const tools = {
      search: async () => {
        searched += 1;
        return "results";
      },
      write: () => ({ ok: true as const, draft: { title: "t" } }),
    };
    const model: ToolModel = async () => reply([{ type: "toolCall", id: "w", name: "feed_write", arguments: { title: "t" } }, search("a", "late")]);
    expect(await runReader(input(model, controller, tools))).toMatchObject({ end: "wrote", searches: 0 });
    expect(searched).toBe(0);
  });
});
