// A tap on the quote over a reply: held messages are opened by id, older ones looked for by the quote's words below the reply, and one that can't be
// found is said calmly, with nothing opened.
import { beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({ open: vi.fn(), search: vi.fn(), announce: vi.fn(), haptic: vi.fn() }));
vi.mock("./open-message-store", () => ({ useOpenMessage: { getState: () => ({ open: spies.open }) } }));
vi.mock("./search/reader", () => ({ readSearch: (ask: { query: string }) => ({ answer: spies.search(ask), cancel: () => {} }) }));
vi.mock("@/design", () => ({ announce: spies.announce, haptic: spies.haptic }));
vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/features/sidechats/store", () => ({ useSideChats: { getState: () => ({ current: sides.current }) } }));
vi.mock("./store", () => ({ useChat: { getState: () => ({ items: chat.items }) } }));

const sides = vi.hoisted(() => ({ current: null as string | null }));
const chat = vi.hoisted(() => ({ items: [] as unknown[] }));

import { jumpToReplied, NOT_FOUND_SAID } from "./jump-to-replied";

const held = [
  { kind: "assistant", id: "row-1", serverId: "s:m-1", seq: 10, text: "Booked for 8." },
  { kind: "user", id: "p:c-2", seq: 11, text: "> Booked for 8.\n\nthanks", replyToId: "m-1" },
];
const far = { kind: "user", id: "p:c-9", seq: 90, text: "> The 9:05 leaves from gate 14\n\nwhich gate?", replyToId: "m-far" };
const answer = (hits: { seq: number; thread?: string }[]) => Promise.resolve({ outcome: "answered", page: { hits } });

beforeEach(() => {
  vi.clearAllMocks();
  sides.current = null;
  chat.items = [...held, far];
});

describe("going to the message a reply answers", () => {
  it("opens the held message the reply names, by its seq, without a search", async () => {
    await jumpToReplied("p:c-2");
    expect(spies.open).toHaveBeenCalledExactlyOnceWith({ seq: 10 });
    expect(spies.search).not.toHaveBeenCalled();
  });

  it("opens it in the side chat on screen", async () => {
    sides.current = "side-1";
    await jumpToReplied("p:c-2");
    expect(spies.open).toHaveBeenCalledExactlyOnceWith({ seq: 10, thread: "side-1" });
  });

  it("looks for an older message by the quote's words and opens the newest hit below the reply, in the same chat", async () => {
    spies.search.mockReturnValue(answer([{ seq: 95 }, { seq: 70, thread: "side-1" }, { seq: 60 }, { seq: 30 }]));
    await jumpToReplied("p:c-9");
    expect(spies.search).toHaveBeenCalledExactlyOnceWith({ query: "the 9:05 leaves from gate 14" });
    expect(spies.open).toHaveBeenCalledExactlyOnceWith({ seq: 60 });
  });

  it("says it isn't there when no hit is below the reply, or the search is not made, and opens nothing", async () => {
    spies.search.mockReturnValue(answer([{ seq: 95 }]));
    await jumpToReplied("p:c-9");
    spies.search.mockReturnValue(Promise.resolve({ outcome: "offline" }));
    await jumpToReplied("p:c-9");
    expect(spies.open).not.toHaveBeenCalled();
    expect(spies.announce).toHaveBeenCalledTimes(2);
    expect(spies.announce).toHaveBeenCalledWith(NOT_FOUND_SAID());
    expect(spies.haptic).toHaveBeenCalledWith("warning");
  });

  it("does nothing for a row that is gone", async () => {
    await jumpToReplied("p:nope");
    expect(spies.open).not.toHaveBeenCalled();
    expect(spies.announce).not.toHaveBeenCalled();
  });
});
