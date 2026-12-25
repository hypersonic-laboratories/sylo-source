// Making and dropping a reference, and handing a thing to Chat with one (../things/handoff.ts). The chat's store, the router and the
// side-chat list are stood in for: only the reference's own rules run.
import { beforeEach, describe, expect, it, vi } from "vitest";

const far = vi.hoisted(() => ({ side: null as string | null, calls: [] as string[] }));

vi.mock("@/features/sidechats/store", () => ({
  useSideChats: {
    getState: () => ({
      current: far.side,
      open: (id: string | null) => {
        far.calls.push(`open ${id}`);
        far.side = id;
        return true;
      },
    }),
  },
}));
vi.mock("./store", async () => {
  const { create } = await import("zustand");
  return {
    useChat: create<{ reference: unknown; setReference: (r: unknown) => void }>()((set) => ({
      reference: null,
      setReference: (reference) => set({ reference }),
    })),
  };
});
vi.mock("expo-router", () => ({ router: { navigate: (href: string) => far.calls.push(`navigate ${href}`) } }));
vi.mock("../things/focus-composer", () => ({ focusComposerOnChat: () => far.calls.push("focus") }));

const { useChat } = await import("./store");
const { getDraft, setDraft } = await import("./draft");
const { clearReference, setReference } = await import("./reference-actions");
const { openInChat } = await import("../things/handoff");

const now = () => ({
  draft: getDraft(),
  ...(useChat.getState() as unknown as { reference: { kind: string; label: string; chat: string; prefix?: string } | null }),
});

beforeEach(() => {
  far.side = null;
  far.calls = [];
  setDraft("");
  useChat.setState({ reference: null } as never);
});

describe("handing a thing to Chat with a reference", () => {
  it("puts the words in the composer, the thing over it, and brings Chat forward with the field focused", () => {
    openInChat("Edit this routine: ", { kind: "routine", label: "Weekly review" });
    expect(now().draft).toBe("Edit this routine: ");
    expect(now().reference).toEqual({ kind: "routine", label: "Weekly review", chat: "main", prefix: "Edit this routine: " });
    expect(far.calls).toEqual(["open null", "navigate /chat", "focus"]);
  });

  it("keeps a draft already being written, and the reference is for the chat on screen when asked from inside it", () => {
    far.side = "side-1";
    setDraft("Buy milk");
    openInChat("Edit this fact: ", { kind: "fact", label: "Maya turns 12 on November 3" }, { here: true });
    expect(now().draft).toBe("Buy milk\nEdit this fact: ");
    expect(now().reference?.chat).toBe("side-1");
    expect(far.calls).toEqual(["navigate /chat", "focus"]);
  });

  it("comes to the main chat, not the side chat that was open last, when asked from anywhere else", () => {
    far.side = "side-1";
    openInChat("Edit this fact: ", { kind: "fact", label: "Maya turns 12 on November 3" });
    expect(far.calls).toEqual(["open null", "navigate /chat", "focus"]);
    expect(now().reference?.chat).toBe("main");
  });

  it("without a reference, only offers the words", () => {
    openInChat("Write a letter to ");
    expect(now().draft).toBe("Write a letter to ");
    expect(now().reference).toBeNull();
  });

  it("lets a second reference take the first one's place, and its words out of the draft", () => {
    openInChat("Edit this routine: ", { kind: "routine", label: "Weekly review" });
    openInChat("I'd like to talk about this post.", { kind: "post", label: "Rates held" });
    expect(now().draft).toBe("I'd like to talk about this post.");
    expect(now().reference).toMatchObject({ kind: "post", label: "Rates held" });
  });

  it("cuts a long label to one line", () => {
    openInChat("Edit this fact: ", { kind: "fact", label: `${"word ".repeat(60)}end` });
    expect([...(now().reference?.label ?? "")].length).toBeLessThanOrEqual(120);
  });
});

describe("dropping a reference", () => {
  it("takes the words it put in the composer with it when they are untouched", () => {
    openInChat("Edit this routine: ", { kind: "routine", label: "Weekly review" });
    clearReference();
    expect(now().reference).toBeNull();
    expect(now().draft).toBe("");
  });

  it("leaves the person's own words", () => {
    openInChat("Edit this routine: ", { kind: "routine", label: "Weekly review" });
    setDraft("Edit this routine: make it Tuesdays");
    clearReference();
    expect(now().draft).toBe("Edit this routine: make it Tuesdays");
  });

  it("leaves the composer alone for a reply, which put nothing there", () => {
    setDraft("thanks");
    setReference({ kind: "reply", label: "I found 4 flights", messageId: "a1", who: "sylo" });
    expect(now().reference).toMatchObject({ kind: "reply", label: "I found 4 flights", messageId: "a1", who: "sylo" });
    expect(now().reference).not.toHaveProperty("selected");
    setReference({ kind: "reply", label: "4 flights", messageId: "a1", who: "sylo", selected: "4\nflights" });
    expect(now().reference).toMatchObject({ label: "4 flights", selected: "4\nflights" });
    clearReference();
    expect(now().draft).toBe("thanks");
    expect(now().reference).toBeNull();
  });
});
