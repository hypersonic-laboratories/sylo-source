import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { AUTONOMY_MINOR, type ConfirmCardFrame, DIAGNOSTICS_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { type AutonomyView, ChatSession } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import { autonomyLines, autonomyResultLines, autonomyStep, confirmLines, confirmStep } from "./autonomy.ts";
import { type Known, parseInput } from "./commands.ts";
import { eventLines } from "./render.ts";

const known: Known = { isRun: () => false, isCard: () => false };
const ops = new Map();
const card: ConfirmCardFrame = {
  type: "confirm_card",
  cardId: "card-1",
  state: "open",
  what: "command",
  command: "note add",
  flags: { text: "Dentist on Friday", about: ["person:Ana"] },
  expires: 0,
};

/** A session whose connection's sync held `synced`, at `minor`. */
function sessionAt(minor: number, synced: readonly ServerFrame[]): ChatSession {
  const session = new ChatSession({ afterSeq: 0, now: () => 0, newId: () => "id" });
  session.connected();
  const welcome: ServerFrame = { type: "welcome", minor, latestSeq: 0, ...(minor >= DIAGNOSTICS_MINOR ? { serverMinor: minor } : {}) };
  for (const frame of [welcome, { type: "presence", state: "idle", since: 0 } as const, ...synced, { type: "pong" } as const]) {
    session.received(encodeServerFrame(frame, minor));
  }
  return session;
}

describe("/autonomy and /confirm, typed", () => {
  it.each([
    ["/autonomy", { kind: "autonomy" }],
    ["/autonomy conservative", { kind: "autonomy", level: "conservative" }],
    ["/autonomy proactive", { kind: "autonomy", level: "proactive" }],
    ["/autonomy transcendence", { kind: "autonomy", level: "transcendence" }],
    ["/autonomy full", { kind: "usage", usage: "/autonomy · /autonomy conservative|proactive|transcendence" }],
    ["/autonomy conservative now", { kind: "usage", usage: "/autonomy · /autonomy conservative|proactive|transcendence" }],
    ["/confirm card-1 yes", { kind: "confirm", cardId: "card-1", yes: true }],
    ["/confirm card-1 no", { kind: "confirm", cardId: "card-1", yes: false }],
    ["/confirm card-1", { kind: "usage", usage: "/confirm <card> yes|no" }],
    ["/confirm card-1 maybe", { kind: "usage", usage: "/confirm <card> yes|no" }],
    ["/confirm", { kind: "usage", usage: "/confirm <card> yes|no" }],
  ])("%s", (line, expected) => {
    expect(parseInput(line, known)).toEqual(expected);
  });
});

describe("the level shown", () => {
  it("says what the level is and what your Sylo does, and that transcendence acts as proactive until an envelope is set", () => {
    const chosen: AutonomyView = { state: "set", version: 2, store: "store-a", level: "transcendence", acts: "proactive", at: 1000, ops };
    expect(autonomyLines(chosen)).toEqual([
      "· autonomy (version 2, store store-a): transcendence (until an envelope is set your Sylo acts as under proactive)",
      "   your Sylo changes what it keeps without asking; sends, purchases and the like still need your approval",
    ]);
    expect(autonomyLines({ ...chosen, acts: "transcendence" })).toEqual([
      "· autonomy (version 2, store store-a): transcendence",
      "   your Sylo places the phone calls your envelope covers without asking; anything else still needs your approval",
    ]);
    expect(autonomyLines({ ...chosen, level: "conservative", acts: "conservative" })[1]).toBe(
      "   your Sylo asks you before each change it makes to what it keeps, and before it starts work",
    );
  });

  it("shows no level when none was read, on an older Sylo, or when it can't be read", () => {
    expect(autonomyLines({ state: "waiting", ops })).toEqual(["· the level hasn't come yet: your Sylo sends it once it is awake"]);
    expect(autonomyLines({ state: "unsupported", ops })).toEqual(["· this Sylo is an older one, where the autonomy level isn't available"]);
    expect(autonomyLines({ state: "unavailable", version: 3, store: "s", acts: "conservative", ops })[0]).toContain("asks first, as under conservative");
  });

  it("sets the level from the version and marker shown, and says why it can't on an older Sylo or before one came", () => {
    const session = sessionAt(AUTONOMY_MINOR, [{ type: "autonomy", version: 2, level: "proactive", acts: "proactive", at: 5, store: "store-a" }]);
    const step = autonomyStep(session, "conservative");
    if (typeof step === "string") {
      throw new Error(step);
    }
    expect(step.frames.map((wire) => decodeClientFrame(wire))).toEqual([
      { ok: true, frame: { type: "autonomy_set", opId: expect.any(String), level: "conservative", version: 2, store: "store-a" } },
    ]);
    expect(autonomyStep(sessionAt(AUTONOMY_MINOR - 1, []), "conservative")).toBe("this Sylo is an older one, where the autonomy level isn't available");
    expect(autonomyStep(sessionAt(AUTONOMY_MINOR, []), "conservative")).toBe("the level hasn't come from your Sylo yet: /autonomy shows it once it has");
  });

  it("says what became of a change", () => {
    expect(autonomyResultLines({ opId: "a", outcome: "done" })).toEqual(["· done: the level is as you asked, on every device; /autonomy shows it"]);
    expect(autonomyResultLines({ opId: "a", outcome: "refused", code: "changed" })[0]).toContain("changed on another device");
    expect(autonomyResultLines({ opId: "a", outcome: "refused", code: "nope" })[0]).toBe("! not done: your Sylo refused it (nope)");
  });
});

describe("a confirm card shown and answered", () => {
  it("prints what waits, each flag as text, and the two answers", () => {
    expect(confirmLines(card, false)).toEqual([
      "· your Sylo asks before it runs sylo note add (confirm card card-1)",
      '   --text: "Dentist on Friday"',
      '   --about: ["person:Ana"]',
      "   /confirm card-1 yes · /confirm card-1 no",
    ]);
    expect(
      confirmLines({ type: "confirm_card", cardId: "card-1", state: "open", what: "routine", routine: "AAAAAAAAAAAAAAAAAAAAAA", expires: 0 }, false)[0],
    ).toBe("· your Sylo asks before it runs routine AAAAAAAAAAAAAAAAAAAAAA (confirm card card-1)");
    expect(confirmLines({ ...card, state: "confirmed" }, false)).toEqual(["· confirm card card-1: confirmed"]);
    expect(confirmLines(card, true)[0]).toContain("changed while it was open: no yes goes for it now");
  });

  it("is shown as an event, and answered by the session; one it doesn't hold isn't", () => {
    const session = sessionAt(AUTONOMY_MINOR, [card]);
    expect(eventLines({ kind: "confirm_card", card }, { paint: (_style, text) => text, shouldShowAcks: false })[0]).toContain("sylo note add");
    const step = confirmStep(session, "card-1", true);
    if (typeof step === "string") {
      throw new Error(step);
    }
    expect(step.frames.map((wire) => decodeClientFrame(wire))).toEqual([{ ok: true, frame: { type: "confirm_answer", cardId: "card-1", yes: true } }]);
    expect(confirmStep(session, "card-2", true)).toBe("there's no open confirm card card-2");
  });
});
