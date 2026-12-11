// What the vectors' `reply_of` cases say, held here too so the package tests its own placing, and the few things a case can't say.
import { describe, expect, test } from "vitest";
import { type HeldMessage, replyOf } from "./turns.ts";

const person = (id: string, thread?: string): HeldMessage => ({ id, from: "person", whole: true, ...(thread === undefined ? {} : { thread }) });
const sylo = (id: string, more: Partial<HeldMessage> = {}): HeldMessage => ({ id, from: "sylo", whole: true, ...more });

describe("the reply a turn's change is shown with", () => {
  test("is the turn's message being streamed, and until one is, nothing while the turn may still write", () => {
    expect(replyOf({ turn: "t1" }, [person("p5")], ["t1"], false)).toEqual({ place: "waiting" });
    expect(replyOf({ turn: "t1" }, [person("p5"), sylo("m6", { turn: "t1", whole: false })], ["t1"], false)).toEqual({
      place: "under",
      id: "m6",
      whole: false,
    });
    expect(replyOf({ turn: "t1" }, [person("p5"), sylo("m6", { turn: "t1" })], ["t1"], false)).toEqual({ place: "waiting" });
  });

  test("is the turn's last message once the turn is over, by the client's own word or by a later turn's name", () => {
    const messages = [person("p5"), sylo("m6", { turn: "t1" }), sylo("m7", { turn: "t1" })];
    expect(replyOf({ turn: "t1" }, messages, ["t1"], true)).toEqual({ place: "under", id: "m7", whole: true });
    expect(replyOf({ turn: "t1" }, messages, ["t1", "t2"], false)).toEqual({ place: "under", id: "m7", whole: true });
    expect(replyOf({ turn: "t1" }, messages, ["t0", "t1"], false)).toEqual({ place: "waiting" });
  });

  test("is never the next turn's reply, a run's message, or one that names neither", () => {
    const next = [person("p5"), sylo("m6", { turn: "t1" }), person("p7"), sylo("m8", { turn: "t2", whole: false })];
    expect(replyOf({ turn: "t1" }, next, ["t1", "t2"], false)).toEqual({ place: "under", id: "m6", whole: true });
    const run = [person("p5"), sylo("r6", { runId: "run-1", whole: false })];
    expect(replyOf({ turn: "t1" }, run, ["t1"], false)).toEqual({ place: "waiting" });
    expect(replyOf({ turn: "t1" }, [person("p5"), sylo("r6", { runId: "run-1" })], ["t1"], true)).toEqual({ place: "alone", after: "r6" });
    expect(replyOf({ turn: "t1" }, [person("p5"), sylo("m6")], ["t1"], true)).toEqual({ place: "alone", after: "m6" });
  });

  test("stands alone where the reply would have been when the turn wrote nothing in that thread", () => {
    expect(replyOf({ turn: "t1" }, [person("p5")], ["t1"], true)).toEqual({ place: "alone", after: "p5" });
    const later = [person("p5"), person("p7"), sylo("m8", { turn: "t2" }), person("p9")];
    expect(replyOf({ turn: "t1" }, later, ["t1", "t2"], true)).toEqual({ place: "alone", after: "p7" });
    expect(replyOf({ turn: "t1", thread: "side" }, [person("p5"), sylo("m6", { turn: "t1" })], ["t1"], true)).toEqual({ place: "alone" });
    // a message still being streamed has no place yet, whoever writes it: nothing stands after it
    expect(replyOf({ turn: "t1" }, [person("p5"), sylo("r6", { runId: "run-1", whole: false })], ["t1"], true)).toEqual({ place: "alone", after: "p5" });
  });

  test("looks only in the thread the change names", () => {
    const messages = [person("p5"), person("p7", "side"), sylo("m8", { turn: "t1", thread: "side" })];
    expect(replyOf({ turn: "t1", thread: "side" }, messages, ["t1"], true)).toEqual({ place: "under", id: "m8", whole: true });
    expect(replyOf({ turn: "t1" }, messages, ["t1"], true)).toEqual({ place: "alone", after: "p5" });
    expect(replyOf({ turn: "t1", thread: "other" }, messages, ["t1"], true)).toEqual({ place: "alone" });
  });

  test("takes a person's message that somehow carries the turn's name for no reply", () => {
    const odd: HeldMessage = { id: "p5", from: "person", whole: true, turn: "t1" };
    expect(replyOf({ turn: "t1" }, [odd], ["t1"], true)).toEqual({ place: "alone", after: "p5" });
  });
});
