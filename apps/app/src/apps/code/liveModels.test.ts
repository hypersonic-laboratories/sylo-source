// The models a computer's Claude Code offers, over the wire (client protocol, rule 1044): the ask, the list kept per computer and for how long, what a
// computer that cannot say leaves, and the computer coming online.
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLive, type RemoteLink, WAIT_MS } from "./live";
import { MODELS_STALE_MS, useModels } from "./models";

let counter = 0;
vi.mock("@/core/platform/random", () => ({ newId: () => `id-${++counter}` }));

const LIST = [
  { value: "default", name: "Default (recommended)", description: "Opus 4.1" },
  { value: "opus[1m]", name: "Opus (1M context)" },
] as const;

interface Wire extends RemoteLink {
  sent: ClientFrame[];
  open: boolean;
  online: boolean;
  push(frame: ServerFrame): void;
  answer(models?: readonly unknown[], hostId?: string): void;
  refuse(code: string): void;
  comes(online: boolean): void;
}

function link(): Wire {
  const frames = new Set<(frame: ServerFrame) => void>();
  const hostListeners = new Set<() => void>();
  const self: Wire = {
    sent: [],
    open: true,
    online: true,
    push: (frame: ServerFrame) => {
      for (const l of frames) l(frame);
    },
    /** Answers the newest ask with the list. */
    answer: (models: readonly unknown[] = LIST, hostId = "h1") => {
      const frame = self.sent.at(-1);
      self.push({ type: "remote_model_list", requestId: frame && "requestId" in frame ? frame.requestId : "", hostId, models } as ServerFrame);
    },
    refuse: (code: string) => {
      const frame = self.sent.at(-1);
      self.push({ type: "remote_result", requestId: frame && "requestId" in frame ? frame.requestId : "", outcome: "refused", code } as ServerFrame);
    },
    comes: (online: boolean) => {
      self.online = online;
      for (const l of hostListeners) l();
    },
    send(frame: ClientFrame) {
      if (!self.open) return false;
      self.sent.push(frame);
      return true;
    },
    onFrame(listener: (frame: ServerFrame) => void) {
      frames.add(listener);
      return () => frames.delete(listener);
    },
    hosts: () => [{ id: "h1", label: "Studio", online: self.online }],
    onHosts(listener: () => void) {
      hostListeners.add(listener);
      return () => hostListeners.delete(listener);
    },
    asks: () => [],
    onAsks: () => () => {},
    decide: () => Promise.resolve(true),
  };
  return self;
}

const asksFor = (wire: Wire) => wire.sent.filter((frame) => frame.type === "remote_models");

beforeEach(() => {
  useModels.getState().clear();
});
afterEach(() => vi.useRealTimers());

describe("the models a computer offers, over your Sylo", () => {
  it("asks the computer and gives its list, kept for that computer", async () => {
    const wire = link();
    const source = createLive(wire);
    const asking = source.models("h1");
    expect(wire.sent[0]).toMatchObject({ type: "remote_models", hostId: "h1" });
    wire.answer();
    expect(await asking).toEqual(LIST);
    expect(useModels.getState().hosts.h1?.models).toEqual(LIST);
    source.dispose();
  });

  it("answers from what it holds for ten minutes, and asks again after", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const first = source.models("h1");
    wire.answer();
    await first;
    expect(await source.models("h1")).toEqual(LIST);
    expect(asksFor(wire)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(MODELS_STALE_MS + 1);
    const again = source.models("h1");
    expect(asksFor(wire)).toHaveLength(2);
    wire.answer([{ value: "sonnet", name: "Sonnet" }]);
    expect(await again).toEqual([{ value: "sonnet", name: "Sonnet" }]);
    source.dispose();
  });

  it("gives an ask that is on its way to the second asker", () => {
    const wire = link();
    const source = createLive(wire);
    const first = source.models("h1");
    expect(source.models("h1")).toBe(first);
    expect(asksFor(wire)).toHaveLength(1);
    source.dispose();
  });

  it("gives what was kept at once, from an earlier launch, while it is fresh, and asks when it is stale", async () => {
    const wire = link();
    useModels.getState().keep("h1", LIST, Date.now());
    const source = createLive(wire);
    expect(await source.models("h1")).toEqual(LIST);
    expect(asksFor(wire)).toHaveLength(0);
    useModels.getState().keep("h1", LIST, Date.now() - MODELS_STALE_MS - 1);
    const asking = source.models("h1");
    expect(asksFor(wire)).toHaveLength(1);
    wire.answer([{ value: "sonnet", name: "Sonnet" }]);
    expect(await asking).toEqual([{ value: "sonnet", name: "Sonnet" }]);
    source.dispose();
  });

  it("gives none for a computer that lists no models, and forgets the list an earlier Mac gave, and does not ask again at once", async () => {
    const wire = link();
    useModels.getState().keep("h1", LIST, Date.now() - MODELS_STALE_MS - 1);
    const source = createLive(wire);
    const asking = source.models("h1");
    wire.refuse("unsupported");
    expect(await asking).toBeUndefined();
    expect(useModels.getState().hosts.h1).toBeUndefined();
    expect(await source.models("h1")).toBeUndefined();
    expect(asksFor(wire)).toHaveLength(1);
    source.dispose();
  });

  it("keeps the list it had when the computer fails to answer, and tries again after a moment", async () => {
    vi.useFakeTimers();
    const wire = link();
    useModels.getState().keep("h1", LIST, Date.now() - MODELS_STALE_MS - 1);
    const source = createLive(wire);
    const asking = source.models("h1");
    wire.refuse("needs_permission");
    expect(await asking).toEqual(LIST);
    expect(useModels.getState().hosts.h1?.models).toEqual(LIST);
    expect(await source.models("h1")).toEqual(LIST);
    expect(asksFor(wire)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(31_000);
    void source.models("h1");
    expect(asksFor(wire)).toHaveLength(2);
    source.dispose();
  });

  it("gives none when nothing could be sent or no answer came", async () => {
    vi.useFakeTimers();
    const wire = link();
    wire.open = false;
    const source = createLive(wire);
    expect(await source.models("h1")).toBeUndefined();
    wire.open = true;
    await vi.advanceTimersByTimeAsync(31_000);
    const silent = source.models("h1");
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    expect(await silent).toBeUndefined();
    source.dispose();
  });

  it("asks again when a computer comes online, even while its list is fresh", async () => {
    const wire = link();
    wire.online = false;
    const source = createLive(wire);
    useModels.getState().keep("h1", LIST, Date.now());
    wire.comes(true);
    expect(asksFor(wire)).toHaveLength(1);
    wire.answer([{ value: "sonnet", name: "Sonnet" }]);
    await vi.waitFor(() => expect(useModels.getState().hosts.h1?.models).toEqual([{ value: "sonnet", name: "Sonnet" }]));
    // it stays online through a change that is not its own: no second ask
    wire.comes(true);
    expect(asksFor(wire)).toHaveLength(1);
    source.dispose();
  });
});

describe("the folders a computer lists, over your Sylo", () => {
  const reply = (wire: Wire, frame: Record<string, unknown>) => {
    const asked = wire.sent.at(-1);
    wire.push({ requestId: asked && "requestId" in asked ? asked.requestId : "", ...frame } as ServerFrame);
  };

  it("says a computer did not answer when the call ended without an answer or ran out of time, and that an older Sylo cannot say", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const failed = source.folders?.("h1");
    reply(wire, { type: "remote_result", outcome: "failed", code: "failed" });
    expect(await failed).toEqual({ folders: [], unanswered: true });
    const paused = source.folders?.("h1");
    reply(wire, { type: "remote_result", outcome: "refused", code: "paused" });
    expect(await paused).toEqual({ folders: [], unanswered: true });
    const silent = source.folders?.("h1");
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    expect(await silent).toEqual({ folders: [], unanswered: true });
    const old = source.folders?.("h1");
    reply(wire, { type: "remote_result", outcome: "refused", code: "unsupported" });
    expect(await old).toBeUndefined();
    source.dispose();
  });
});
