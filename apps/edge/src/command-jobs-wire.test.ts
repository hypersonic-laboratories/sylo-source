// A command a turn went on without, end to end in an account's Sylo in workerd: while it runs the object stays awake under its keys (so its end can
// be told) and the person's devices are told it is working, with no turn and no task behind it; when it ends both stop.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WEB, wireWorld } from "./notion-write-wire.fixture.ts";
import { syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
const search = vi.hoisted(() => ({
  began: false,
  finish: undefined as ((results: unknown[]) => void) | undefined,
}));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, toolModel: () => undefined, labelModel: () => undefined }));
// The web search answers when the test says so, standing in for any command that takes long.
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<SearchResult[]> => {
      search.began = true;
      return new Promise((resolve) => {
        search.finish = (results) => resolve(results as SearchResult[]);
      });
    },
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const { open, reopen } = wireWorld({
  wire,
  routeFetch: (route) => {
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => route(input, init) ?? real(input, init));
  },
});

function isReply(frame: ServerFrame, text: string): boolean {
  return frame.type === "message" && frame.from === "sylo" && frame.text === text;
}

// Whether the keys are still held at a time `tails` idle tails on: a check while busy records that time as the last activity, so a later one looks further on.
function awakeAfterIdleTail(name: string, tails = 1): Promise<boolean> {
  return runInDurableObject(syloStub(env, name), (instance) => instance.settleKeys(Date.now() + tails * IDLE_TAIL_MS + 1000));
}

describe("a command the turn went on without", () => {
  it("keeps the object awake under its keys and shows your Sylo working on it, until it ends", { timeout: 120_000 }, async () => {
    const { person, device } = await open();
    const scripted = scriptedModel([{ commands: [WEB] }, { text: ["Still looking."] }, { text: ["Found it."] }, { text: ["Found it."] }]);
    wire.model = scripted.streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "look up the opening hours" });
    await vi.waitFor(() => expect(search.began).toBe(true), { timeout: 30_000 });
    // The person writes again while the search runs: two seconds on, the turn goes on without it and answers.
    device.send({ type: "send", clientMessageId: "m-2", text: "any news?" });
    await device.until((frame) => isReply(frame, "Still looking."), 30_000);
    expect(
      (scripted.calls[1]?.messages ?? [])
        .filter((message) => message.role === "toolResult")
        .map(textOf)
        .join("\n"),
    ).toContain("still_running");

    await device.until((frame) => frame.type === "presence" && frame.state === "working" && frame.label === "Searching the web", 20_000);
    // With no device connected and past the idle tail, the object would have sealed itself: its keys are held because the command is still out.
    device.close();
    expect(await awakeAfterIdleTail(person.name)).toBe(true);
    const back = await reopen(person, 0);

    const mark = back.arrivals.length;
    const spoken = scripted.calls.length;
    // The search ends inside the object, as its own work does: resolved from here, its continuation would run on this test's side of the object boundary.
    await runInDurableObject(syloStub(env, person.name), () => {
      search.finish?.([]);
    });
    const seen = (): string =>
      back.arrivals
        .slice(mark)
        .map(({ frame }) => {
          if (frame.type === "presence") {
            return `presence:${frame.state}`;
          }
          return frame.type === "message" ? `message:${frame.from}:${frame.text.slice(0, 40)}` : frame.type;
        })
        .join(" ");
    // A read that ends after the turn answered without it starts no turn: it waits as context for the chat's next turn, and the header stops showing the work.
    await vi.waitFor(() => expect(seen()).toMatch(/presence:(idle|sleeping)/u), { timeout: 20_000 });
    expect(scripted.calls.length).toBe(spoken);
    // The person's next message is the turn that reads it, with what the search came to.
    back.send({ type: "send", clientMessageId: "m-3", text: "what did it find?" });
    await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThan(spoken), { timeout: 30_000 });
    expect((scripted.calls.at(-1)?.messages ?? []).map(textOf).join("\n")).toContain("was still running when you answered without it");
    await back.until((frame) => isReply(frame, "Found it."), 30_000);
    // The keys are held while a device is connected, and go an hour after the last one does.
    back.close();
    await vi.waitFor(async () => expect(await awakeAfterIdleTail(person.name, 3)).toBe(false), { timeout: 20_000 });
  });
});
