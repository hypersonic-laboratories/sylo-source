// Let's do it: the idea leaves the list and Chat is handed the idea as a reference with a line in the composer. Nothing is sent. The hand-off
// itself (the composer, the reference, the route) is stood in for: its own tests are ../chat/reference-actions.test.ts.
import { START_TITLES } from "@sylo/protocol/client/ideas";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as unknown[][]);
const chat = vi.hoisted(() => ({ reference: null as { kind: string } | null }));
vi.mock("@/features/things/handoff", () => ({ openInChat: (...args: unknown[]) => calls.push(["openInChat", ...args]) }));
vi.mock("@/features/chat/reference-actions", () => ({ clearReference: () => calls.push(["clearReference"]) }));
vi.mock("@/features/chat/onboarding/actions", () => ({ CONNECT_SHEET: "/settings/connect-sheet" }));
vi.mock("expo-router", () => ({ router: { push: (...args: unknown[]) => calls.push(["push", ...args]) } }));
vi.mock("@/features/chat/store", () => ({ useChat: { getState: () => ({ reference: chat.reference }) } }));

const { EMAIL_BRIEF_START, letsDoIt, takeBackLetsDo } = await import("./act");
const { askOf } = await import("./ask");
const { knownIdeas, startIdeas } = await import("./sample-data");
const { allStarters, starterIdea } = await import("./starters");
const { STARTER_WORDS } = await import("./words");

beforeEach(() => {
  calls.length = 0;
});

describe("Let's do it", () => {
  it("takes the idea off the list, then opens Chat with the idea as the reference and a line ready in the composer", () => {
    const [idea] = knownIdeas(Date.parse("2026-10-16T09:00:00Z"));
    const take = vi.fn((id: string) => calls.push(["take", id]));
    letsDoIt(idea, { take });
    expect(calls).toEqual([
      ["take", idea.id],
      ["openInChat", "Can you draft my reply to Kunwar?", { kind: "idea", label: idea.title }],
    ]);
  });
});

describe("Let's do it on the email starter", () => {
  it("opens the connect flow and leaves the idea on the list, since it leaves by itself once email is connected", () => {
    const [idea] = startIdeas(Date.parse("2026-10-16T09:00:00Z"));
    expect(idea.title).toBe("Connect your email and I'll brief you each morning on what matters");
    const take = vi.fn();
    letsDoIt(idea, { take });
    expect(take).not.toHaveBeenCalled();
    expect(calls).toEqual([["push", "/settings/connect-sheet"]]);
  });

  it("starts the other starters as a routine in Chat, with the line ready in the composer", () => {
    const [, news, deals] = startIdeas(Date.parse("2026-10-16T09:00:00Z"));
    const take = vi.fn();
    letsDoIt(news, { take });
    letsDoIt(deals, { take });
    expect(take).toHaveBeenCalledTimes(2);
    expect(calls.map((each) => each[0])).toEqual(["openInChat", "openInChat"]);
    expect(String(calls[0]?.[1])).toMatch(/^Can you set up a routine that gives me a news briefing every morning/u);
    expect(String(calls[1]?.[1])).toMatch(/^Can you set up a routine that watches for deals/u);
  });
});

describe("Let's do it on a starter", () => {
  const starter = (id: string) => starterIdea(allStarters().find((s) => s.id === id) ?? allStarters()[0], 0);

  it("takes it off the list and drafts its own words in Chat, sending nothing", () => {
    const take = vi.fn();
    const idea = starter("starter-trivia");
    letsDoIt(idea, { take });
    expect(take).toHaveBeenCalledWith("starter-trivia");
    expect(calls).toEqual([["openInChat", "Can you write a trivia night for my group? It's ", { kind: "idea", label: idea.title }]]);
  });

  it("opens the connect flow for one that needs email or calendar first, and leaves it on the list", () => {
    for (const id of ["starter-find-renewals", "starter-calendar-week", "starter-draft-replies"]) {
      calls.length = 0;
      const take = vi.fn();
      letsDoIt(starter(id), { take });
      expect(take, id).not.toHaveBeenCalled();
      expect(calls, id).toEqual([["push", "/settings/connect-sheet"]]);
    }
  });
});

describe("what a thumb on a starter says", () => {
  it("promises nothing about later ideas, since it never reaches your Sylo", () => {
    expect(STARTER_WORDS.liked).toBe("Got it.");
    expect(STARTER_WORDS.dismissed).toBe("Gone from your list.");
    for (const words of Object.values(STARTER_WORDS)) expect(words).not.toMatch(/suggest|more|fewer|learn/iu);
  });
});

describe("Undo after Let's do it", () => {
  it("takes the idea out of the composer's reference, so Chat is not left about an idea that is back on the list", () => {
    chat.reference = { kind: "idea" };
    takeBackLetsDo();
    expect(calls).toEqual([["clearReference"]]);
  });

  it("leaves a reference to anything else alone", () => {
    chat.reference = { kind: "reply" };
    takeBackLetsDo();
    chat.reference = null;
    takeBackLetsDo();
    expect(calls).toEqual([]);
  });
});

// The app matches a getting-started idea by its title: the email one opens the connect flow, and each has a request written for it. The titles live in
// the protocol, which the server writes them from too, so none can change on one side alone.
describe("the getting-started titles shared with the server", () => {
  it("has the email starter's title the tap on it matches, and a request written for every starter", () => {
    expect(EMAIL_BRIEF_START).toBe(START_TITLES.email);
    expect(EMAIL_BRIEF_START).toBe("Connect your email and I'll brief you each morning on what matters");
    for (const title of Object.values(START_TITLES)) {
      expect(askOf(title), title).toBeDefined();
    }
  });
});
