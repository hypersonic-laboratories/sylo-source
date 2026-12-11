// Handing words to Chat always lands in the main chat, before the draft is set, unless the hand-off starts inside the chat on screen.
import { beforeEach, describe, expect, test, vi } from "vitest";

const calls: string[] = [];

vi.mock("expo-router", () => ({ router: { navigate: (href: string) => calls.push(`navigate ${href}`) } }));
vi.mock("@/features/chat/reference-actions", () => ({ setReference: () => calls.push("reference") }));
vi.mock("@/features/chat/draft", () => ({
  getDraft: () => "",
  setDraft: (text: string) => calls.push(`draft ${text}`),
  markDraftOffered: (key: string, text: string) => calls.push(`offered ${key} ${text}`),
}));
vi.mock("@/features/sidechats/store", () => ({ useSideChats: { getState: () => ({ open: (id: string | null) => calls.push(`open ${id}`) }) } }));
vi.mock("./focus-composer", () => ({ focusComposerOnChat: () => calls.push("focus") }));

const { openInChat } = await import("./handoff");

beforeEach(() => {
  calls.length = 0;
});

describe("openInChat", () => {
  test("switches to the main chat first, then offers the words and brings Chat forward", () => {
    openInChat("Hello.", { kind: "post", label: "A post" });
    expect(calls).toEqual(["open null", "reference", "draft Hello.", "navigate /chat", "focus"]);
  });

  test("stays in the side chat it was asked from when it starts there", () => {
    openInChat("Hello.", undefined, { here: true });
    expect(calls).toEqual(["draft Hello.", "navigate /chat", "focus"]);
  });

  test("says which block's reply the words are when it is asked from a tap, so sent as they stand they are a tap", () => {
    openInChat("Hello.", undefined, { here: true, tapped: "s:said-2:0" });
    expect(calls).toEqual(["draft Hello.", "offered s:said-2:0 Hello.", "navigate /chat", "focus"]);
  });
});
