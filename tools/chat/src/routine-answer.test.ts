// Signing a routine card from the command line: the newest open card no seeded default, once the thread has synced, signed by the dev device and sent as the
// protocol's routine intent; a card that changed, was refused or ended otherwise is told and nothing more is sent.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { ChatSession, type Step } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import type { Approver, RoutineSigned } from "./approver.ts";
import { RoutineAnswer } from "./routine-answer.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const card = (state: "open" | "signed" | "declined"): ServerFrame => ({
  type: "card",
  cardId: "card-7",
  kind: "routine",
  state,
  schedule: { tz: "Europe/Lisbon", at: [540] },
  scopes: ["core"],
  expires: AT + 60_000,
});

function setup(signed: RoutineSigned) {
  const session = new ChatSession({ afterSeq: 0, newId: () => "m-1", now: () => AT });
  const said: string[] = [];
  const out: ClientFrame[] = [];
  const asked: unknown[] = [];
  const approver = {
    signRoutine: async (shown: unknown) => {
      asked.push(shown);
      return signed;
    },
  } as unknown as Approver;
  const apply = (step: Step) => {
    for (const wire of step.frames) {
      const decoded = decodeClientFrame(wire);
      if (decoded.ok) {
        out.push(decoded.frame);
      }
    }
  };
  const answer = new RoutineAnswer({ session, apply, approver, cardId: undefined, shouldWaitForReply: false, say: (lines) => said.push(...lines) });
  const feed = (...frames: ServerFrame[]) => {
    const steps = frames.map((frame) => session.received(encodeServerFrame(frame)));
    const step = { frames: steps.flatMap((each) => each.frames), events: steps.flatMap((each) => each.events), shouldReconnect: false };
    answer.heard(step);
    return step;
  };
  session.connected();
  return { session, answer, feed, said, out, asked };
}

const open: ServerFrame[] = [{ type: "welcome", minor: 4, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, card("open"), { type: "pong" }];
const tick = () => new Promise((done) => setTimeout(done, 0));

describe("signing a routine card", () => {
  it("signs the open card once synced, sends the intent, and is done when the card shows signed", async () => {
    const { answer, feed, out, asked, said } = setup({ ok: true, intent: "aW50ZW50", routine: "r1", deposited: true });
    feed(...open);
    await tick();
    expect(asked).toHaveLength(1);
    expect(out).toContainEqual({ type: "routine_intent", intent: "aW50ZW50", cardId: "card-7" });
    expect(said.join("\n")).toContain("signing routine card card-7 (routine r1)");
    expect(answer.isDone).toBe(false);
    feed(card("signed"));
    expect(answer.isDone).toBe(true);
    expect(answer.problem).toBeUndefined();
  });

  it("signs the card the person asked for and never a seeded default listed before it", async () => {
    const { feed, out, asked } = setup({ ok: true, intent: "aW50ZW50", routine: "r1", deposited: true });
    const seeded = (cardId: string, extra: Record<string, unknown>) => ({ ...card("open"), cardId, ...extra }) as ServerFrame;
    feed(
      { type: "welcome", minor: 4, latestSeq: 0 },
      { type: "presence", state: "idle", since: AT },
      seeded("morning", { scopes: ["connectors", "conversation", "core", "profile"], look: true }),
      seeded("heads-up", { scopes: ["core"], look: true }),
      seeded("watch", {}),
      { type: "pong" },
    );
    await tick();
    expect(asked).toEqual([expect.objectContaining({ cardId: "watch" })]);
    expect(out).toContainEqual({ type: "routine_intent", intent: "aW50ZW50", cardId: "watch" });
  });

  it("signs nothing, and says what it waits for, when only seeded defaults are open", async () => {
    const { answer, feed, out, asked } = setup({ ok: true, intent: "aW50ZW50", routine: "r1", deposited: true });
    const seeded = (cardId: string, extra: Record<string, unknown>) => ({ ...card("open"), cardId, ...extra }) as ServerFrame;
    feed(
      { type: "welcome", minor: 4, latestSeq: 0 },
      { type: "presence", state: "idle", since: AT },
      seeded("morning", { scopes: ["connectors", "core"] }),
      seeded("heads-up", { look: true }),
      { type: "pong" },
    );
    await tick();
    expect(asked).toEqual([]);
    expect(out.some((frame) => frame.type === "routine_intent")).toBe(false);
    expect(answer.problem).toBeUndefined();
    expect(answer.waitingFor).toContain("not a seeded default");
  });

  it("fails, sending nothing, when the device refuses the card", async () => {
    const { answer, feed, out } = setup({ ok: false, reason: "refused" });
    feed(...open);
    await tick();
    expect(out.some((frame) => frame.type === "routine_intent")).toBe(false);
    expect(answer.problem).toContain("signs no intent of routine card card-7 (refused)");
  });

  it("fails when your Sylo refuses the intent or the card ends declined", async () => {
    const refused = setup({ ok: true, intent: "aW50ZW50", routine: "r1", deposited: true });
    refused.feed(...open);
    await tick();
    refused.feed({ type: "routine_refused", cardId: "card-7", code: "wrong_routine" });
    expect(refused.answer.problem).toContain("(wrong_routine)");
    const declined = setup({ ok: true, intent: "aW50ZW50", routine: "r1", deposited: true });
    declined.feed(...open);
    await tick();
    declined.feed(card("declined"));
    expect(declined.answer.problem).toContain("ended declined");
  });

  it("waits for a card that has not opened yet", async () => {
    const { answer, feed, asked } = setup({ ok: true, intent: "aW50ZW50", routine: "r1", deposited: true });
    feed(...open.filter((frame) => frame.type !== "card"));
    await tick();
    expect(asked).toHaveLength(0);
    expect(answer.waitingFor).toContain("a routine card");
  });
});
