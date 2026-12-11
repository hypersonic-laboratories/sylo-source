// What the device asks of Uncensored mode: each ask is one op whose answer is the `uncensored` frame that names it, a refusal is told as its reason, a lost answer
// and a connection that cannot take the frame are told apart, and the click-through's words are the ones counsel read.
import type { UncensoredFrame } from "@sylo/protocol/client/uncensored";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatStore } from "@/core/chat/store";
import { ask } from "./use-uncensored";
import { UNCENSORED_WORDS as W } from "./words";

vi.mock("@lingui/core/macro", () => ({ t: (s: TemplateStringsArray) => s.join("") }));

function store() {
  const listeners = new Set<(frame: UncensoredFrame) => void>();
  const chat = { onUncensored: (l: (frame: UncensoredFrame) => void) => (listeners.add(l), () => listeners.delete(l)) } as unknown as ChatStore;
  const say = (frame: Partial<UncensoredFrame> & { ref: string }) => {
    for (const l of [...listeners]) l({ type: "uncensored", offered: true, on: false, current: false, ...frame });
  };
  return { chat, say, count: () => listeners.size };
}

afterEach(() => vi.useRealTimers());

describe("ask", () => {
  it("resolves ok when the frame that names the op comes without a refusal, and lets go of its listener", async () => {
    const s = store();
    let sent = "";
    const done = ask(s.chat, (opId) => ((sent = opId), true));
    s.say({ ref: "someone-elses-op" });
    s.say({ ref: sent });
    expect(await done).toEqual({ ok: true });
    expect(s.count()).toBe(0);
  });

  it("tells the refusal's reason", async () => {
    const s = store();
    let sent = "";
    const done = ask(s.chat, (opId) => ((sent = opId), true));
    s.say({ ref: sent, refused: "stale_terms" });
    expect(await done).toEqual({ ok: false, why: "stale_terms" });
  });

  it("is offline, with nothing left listening, where the connection cannot take the frame", async () => {
    const s = store();
    expect(await ask(s.chat, () => false)).toEqual({ ok: false, why: "offline" });
    expect(s.count()).toBe(0);
  });

  it("is lost when no answer comes", async () => {
    vi.useFakeTimers();
    const s = store();
    const done = ask(s.chat, () => true, 50);
    vi.advanceTimersByTime(60);
    expect(await done).toEqual({ ok: false, why: "lost" });
    expect(s.count()).toBe(0);
  });
});

describe("the click-through's words", () => {
  it("are the ones counsel read: four lines, one checkbox that states the age and names the sections", () => {
    expect(W.intro).toBe("Uncensored answers without the usual limits. It can be explicit, wrong or harmful.");
    expect(W.adults).toBe("It is for adults only.");
    expect(W.minors).toContain("Sexual content involving minors is banned.");
    expect(W.agreeSpoken).toBe(`${W.agreeLead}${W.terms}${W.agreeMiddle}${W.section}${W.agreeTail}`);
    expect(W.agreeSpoken).toBe(
      "I’m 18 or older. I accept the Terms of Use, including the sections on Uncensored mode, limits of liability, claims others bring, and disputes.",
    );
  });
});

describe("the entry point in a side chat", () => {
  it("leaves the header's circles alone: the avatar's cluster is the same with Uncensored mode on", async () => {
    const { trailingCircles } = await import("@/features/chat/header-circles");
    expect(trailingCircles({ ghost: true })).toEqual(["ghost"]);
    expect(trailingCircles({ more: true })).toEqual(["more"]);
  });

  it("says the mode in one short line in Settings, under Advanced, and in the field", () => {
    expect(W.title).toBe("Uncensored mode");
    expect(W.advanced).toBe("Advanced");
    expect(W.settingLine).toBe("For adults. Fewer limits on what your Sylo says.");
    expect(W.toggle).toBe("Uncensored mode");
  });
});
