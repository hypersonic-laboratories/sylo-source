// A `draft` tap puts its words in the composer and says which block's reply they are, so that sent as they stand they go out as a tap (client protocol, rules 269 and 1028).
import { beforeEach, describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => [] as unknown[][]);

vi.mock("expo-router", () => ({ router: { push: vi.fn() }, Href: undefined }));
vi.mock("@/features/things/handoff", () => ({ openInChat: (...args: unknown[]) => opened.push(args) }));
vi.mock("../../../core/links/open-url", () => ({ openPage: vi.fn() }));
vi.mock("../draft", () => ({ getDraft: () => "", setDraft: vi.fn() }));
vi.mock("../live-chat", () => ({ isLive: () => false, sendLive: vi.fn() }));
vi.mock("../store", () => ({ useChat: { getState: () => ({ send: vi.fn() }) } }));

const { runTap } = await import("./act");

beforeEach(() => {
  opened.length = 0;
});

describe("a draft tap", () => {
  it("names the block it came from, so the words sent as they stand are a tap", () => {
    runTap({ kind: "draft", text: "Book it for two." }, vi.fn(), "s:m-1:0");
    expect(opened).toEqual([["Book it for two.", undefined, { here: true, tapped: "s:m-1:0" }]]);
  });

  it("names no block when it was not drawn from one", () => {
    runTap({ kind: "draft", text: "Book it for two." }, vi.fn());
    expect(opened).toEqual([["Book it for two.", undefined, { here: true }]]);
  });
});
