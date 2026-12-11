/** What a signed-in Ideas builds from the session's list: the words as they came, the source tag from the first basis, and the phase from where the list stands. */
import type { IdeaWire } from "@sylo/protocol/client/ideas";
import { describe, expect, it } from "vitest";

import { ideaOf, lookAgainIn, phaseOfView } from "./model";

const wire: IdeaWire = {
  id: "01J9Z3K8M0Q5R7S2T4V6W8X00A",
  section: "time",
  icon: "newspaper",
  title: "I can draft your reply to Kunwar tonight",
  body: "His follow-up about the offsite budget is still unanswered.",
  why: "I picked this because you wrote that Kunwar is waiting.",
  does: [{ name: "A draft reply", line: "Short, in your voice." }],
  basis: [
    { kind: "chat", line: "You said: “Kunwar is waiting”" },
    { kind: "note", line: "From what you've told me: the offsite" },
  ],
  createdAt: 1_790_000_000_000,
  expiresAt: 1_791_200_000_000,
};

describe("ideaOf", () => {
  it("holds the words exactly and takes the source tag from the first basis", () => {
    expect(ideaOf(wire)).toEqual({
      id: wire.id,
      section: "time",
      icon: "newspaper",
      title: wire.title,
      body: wire.body,
      origin: "chat",
      at: 1_790_000_000_000,
      why: wire.why,
      basis: ["You said: “Kunwar is waiting”", "From what you've told me: the offsite"],
      does: [{ name: "A draft reply", line: "Short, in your voice." }],
    });
  });

  it("shows a thumb up and nothing for a thumb down, and tags a getting-started idea", () => {
    expect(ideaOf({ ...wire, rating: "up" }).rating).toBe("up");
    expect(ideaOf({ ...wire, rating: "down" })).not.toHaveProperty("rating");
    expect(ideaOf({ ...wire, basis: [{ kind: "start", line: "Getting started" }] }).origin).toBe("start");
    expect(ideaOf({ ...wire, basis: [{ kind: "todo", line: "On your list: x" }] }).origin).toBe("tasks");
  });

  it("falls back to a quiet icon for one the app does not know", () => {
    expect(ideaOf({ ...wire, icon: "nonesuch" as IdeaWire["icon"] }).icon).toBe("spark");
  });
});

describe("phaseOfView", () => {
  const ready = (generating = false) => ({ status: "ready" as const, generating });
  const mine = [{ origin: "notes" as const }];
  it("reads a list on its way as loading, and so is a round going with nothing yet to show", () => {
    expect(phaseOfView({ status: "loading", generating: false }, [])).toBe("loading");
    expect(phaseOfView({ status: "locked", generating: false }, [])).toBe("loading");
    expect(phaseOfView(ready(true), [])).toBe("loading");
  });

  it("reads a connection that is not there, or a list refused for now, as offline", () => {
    expect(phaseOfView({ status: "offline", generating: false }, mine)).toBe("offline");
    expect(phaseOfView({ status: "busy", generating: false }, [])).toBe("offline");
  });

  it("is honest with a Sylo that has no ideas to give, and with a list that is empty", () => {
    expect(phaseOfView({ status: "unavailable", generating: false }, [])).toBe("empty");
    expect(phaseOfView(ready(), [])).toBe("empty");
  });

  it("is new while every idea is a getting-started one, and ready once one rests on the person", () => {
    expect(phaseOfView(ready(), [{ origin: "start" }, { origin: "start" }])).toBe("new");
    expect(phaseOfView(ready(), [{ origin: "start" }, ...mine])).toBe("ready");
    expect(phaseOfView(ready(true), mine)).toBe("ready");
  });
});

describe("lookAgainIn", () => {
  const NOW = 1_790_000_000_000;

  it("waits for the time your Sylo said, and a second past it", () => {
    expect(lookAgainIn({ nextAt: NOW + 7 * 60_000, generating: false }, NOW, 0)).toBe(7 * 60_000 + 1_000);
  });

  it("asks at once when the time has already passed with the tab open", () => {
    expect(lookAgainIn({ nextAt: NOW - 90_000, generating: false }, NOW, 0)).toBe(1_000);
  });

  it("waits longer, and longer, after asks that moved nothing, and not less than the time itself", () => {
    expect(lookAgainIn({ nextAt: NOW - 90_000, generating: false }, NOW, 1)).toBe(30_000);
    expect(lookAgainIn({ nextAt: NOW - 90_000, generating: false }, NOW, 2)).toBe(60_000);
    expect(lookAgainIn({ nextAt: NOW - 90_000, generating: false }, NOW, 9)).toBe(600_000);
    expect(lookAgainIn({ nextAt: NOW + 5 * 60_000, generating: false }, NOW, 2)).toBe(5 * 60_000 + 1_000);
  });

  it("asks for nothing while a round is going or when no time was given", () => {
    expect(lookAgainIn({ nextAt: NOW + 60_000, generating: true }, NOW, 0)).toBeUndefined();
    expect(lookAgainIn({ nextAt: undefined, generating: false }, NOW, 0)).toBeUndefined();
  });
});
