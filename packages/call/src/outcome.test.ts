import { describe, expect, test } from "vitest";
import type { Ask } from "./asks.ts";
import { cardFacts, classifyOutcome, type EndFacts, lengthText } from "./outcome.ts";

const answered: EndFacts = { answered: true, machine: false, calleeSpoke: true };
const unanswered: EndFacts = { answered: false, machine: false, calleeSpoke: false };

describe("the outcome", () => {
  test("of a call never answered comes from the line's cause", () => {
    expect(classifyOutcome({ ...unanswered, hangupCause: "user_busy" })).toBe("busy");
    for (const cause of ["no_answer", "timeout", "originator_cancel", "NORMAL_CLEARING"]) {
      expect(classifyOutcome({ ...unanswered, hangupCause: cause })).toBe("no_answer");
    }
    expect(classifyOutcome({ ...unanswered, hangupCause: "call_rejected" })).toBe("failed");
    expect(classifyOutcome(unanswered)).toBe("failed");
    expect(classifyOutcome({ ...unanswered, endedBy: "person" })).toBe("you");
  });

  test("of a call that reached a machine is voicemail, whatever the model said", () => {
    expect(classifyOutcome({ ...answered, machine: true, endedBy: "model", modelOutcome: "booked" })).toBe("voicemail");
  });

  test("of a call ended on our side says who ended it", () => {
    expect(classifyOutcome({ ...answered, endedBy: "person", modelOutcome: "done" })).toBe("you");
    expect(classifyOutcome({ ...answered, endedBy: "sparks" })).toBe("sparks");
    expect(classifyOutcome({ ...answered, endedBy: "failure" })).toBe("failed");
    expect(classifyOutcome({ ...answered, endedBy: "hold" })).toBe("failed");
    expect(classifyOutcome({ ...answered, endedBy: "hold", modelOutcome: "done" })).toBe("done");
  });

  test("of a conversation that ran its course is the model's, done when it gave none", () => {
    expect(classifyOutcome({ ...answered, endedBy: "model", modelOutcome: "booked" })).toBe("booked");
    expect(classifyOutcome({ ...answered, endedBy: "cap", modelOutcome: "failed" })).toBe("failed");
    expect(classifyOutcome({ ...answered, endedBy: "cap" })).toBe("done");
    expect(classifyOutcome(answered)).toBe("done");
    expect(classifyOutcome({ ...answered, calleeSpoke: false })).toBe("failed");
  });
});

describe("the card's facts", () => {
  const ask = (id: number, status: Ask["status"], answer?: string, late?: boolean): Ask => ({
    id,
    question: `q${id}`,
    options: [],
    openedAt: 0,
    until: 1,
    status,
    ...(answer === undefined ? {} : { answer }),
    ...(late === undefined ? {} : { late }),
  });

  test("keep up to eight one-line facts, the summary, each ask's answer or none, and the length", () => {
    const facts = cardFacts({
      outcome: "booked",
      summary: "Table for two,\nFriday 7pm.",
      facts: ["Friday 7pm", "", "Under Carla Diaz", ...Array.from({ length: 10 }, (_, index) => `f${index}`)],
      asks: [ask(1, "answered", "Yes"), ask(2, "timed_out"), ask(3, "timed_out", "Late answer", true)],
      answeredAt: 10_000,
      endedAt: 262_400,
    });
    expect(facts).toEqual({
      outcome: "booked",
      summary: "Table for two, Friday 7pm.",
      facts: ["Friday 7pm", "Under Carla Diaz", "f0", "f1", "f2", "f3", "f4", "f5"],
      asks: [
        { question: "q1", answer: "Yes", unanswered: false },
        { question: "q2", unanswered: true },
        { question: "q3", unanswered: true },
      ],
      seconds: 252,
    });
  });

  test("give a call never answered no length and no summary when none was made", () => {
    expect(cardFacts({ outcome: "no_answer", facts: [], asks: [], endedAt: 5 })).toEqual({ outcome: "no_answer", facts: [], asks: [], seconds: 0 });
  });

  test("say a length as minutes and seconds", () => {
    expect(lengthText(252)).toBe("4:12");
    expect(lengthText(5)).toBe("0:05");
    expect(lengthText(-3)).toBe("0:00");
  });
});
