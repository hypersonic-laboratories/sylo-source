// The one machine a sent row's delivery runs through (./send-row.ts): every transition of its table, what counts as a definite no, and the two rules the whole
// design rests on: words that may have landed are only ever checked, and a fresh key is made only from a person's press.
import { describe, expect, it } from "vitest";

import { NOT_SENT_AFTER_MS } from "@/features/chat/send-foot";
import { shown } from "./model";
import {
  type CameBack,
  covers,
  coversHost,
  DOUBT_MS,
  definiteOf,
  HOST_KEEPS_MS,
  isOpen,
  LOST_CHECKS,
  next,
  notFoundDetail,
  queued,
  RESEND_WITHIN_MS,
  type RowEvent,
  type RowState,
  sending,
  waitsOf,
} from "./send-row";
import type { Outcome } from "./source";

const NOW = 1_000_000;
const K = "key-1";
const OK: Outcome = { ok: true };
const NO_ANSWER: Outcome = { ok: false, code: "no_answer" };
const REFUSED: Outcome = { ok: false, code: "not_allowed", detail: "unguarded", refused: true };
const NOT_SENT_ANSWER: Outcome = { ok: false, code: "not_sent", refused: true };
const UNKNOWN: RowState = { kind: "unknown", key: K, at: NOW };
const CHECKING: RowState = { kind: "checking", key: K, at: NOW };
const MANUAL: RowState = { kind: "manual", key: K };
const NOT_SENT: RowState = { kind: "not_sent", reason: "not_allowed" };
const DELIVERED: RowState = { kind: "delivered" };

const answer = (a: Outcome, up = true): RowEvent => ({ on: "answer", key: K, answer: a, now: NOW, up });
const checked = (a: Outcome, up = false): RowEvent => ({ on: "checked", key: K, answer: a, now: NOW, up });
const came: RowEvent = { on: "cameBack", now: NOW };

describe("what counts as a definite no", () => {
  it("is only a refusal before the call went out, or the computer's own 'never sent'", () => {
    expect(definiteOf({ ok: false, code: "not_allowed", refused: true })).toBe(true);
    expect(definiteOf({ ok: false, code: "offline", refused: true })).toBe(true);
    expect(definiteOf({ ok: false, code: "no_answer", refused: true })).toBe(true);
    expect(definiteOf({ ok: false, code: "not_sent" })).toBe(true);
  });

  it("is never a plain failed, no answer, an unexpected code, a dropped connection or a yes", () => {
    for (const code of ["failed", "no_answer", "unexpected", "unavailable", "offline", "busy", "budget", "no_keys", "unsupported"])
      expect(definiteOf({ ok: false, code }), code).toBe(false);
    expect(definiteOf(OK)).toBe(false);
    expect(definiteOf({ ok: false, code: "failed", detail: "unconfirmed" })).toBe(false);
  });
});

describe("a refusal the computer made before it wrote the words", () => {
  // the computer says `failed` for a refusal made after its call passed its commit point (a send does, before it looks at the session): the row must still say no
  const FAILED_AFTER_COMMIT: Outcome[] = [
    { ok: false, code: "not_allowed", detail: "running_elsewhere" },
    { ok: false, code: "not_allowed", detail: "ended" },
    { ok: false, code: "not_allowed", detail: "unguarded" },
    { ok: false, code: "not_found" },
    { ok: false, code: "outside_folders" },
  ];

  it("is a definite no, so the row says Not sent with its reason and never waits as Checking", () => {
    for (const refusal of FAILED_AFTER_COMMIT) {
      expect(definiteOf(refusal), JSON.stringify(refusal)).toBe(true);
      expect(next(sending(K, NOW), answer(refusal)).state).toEqual({ kind: "not_sent", reason: refusal.ok ? "" : refusal.code });
    }
  });

  it("ends a row already checking, and is no doubt a check could settle", () => {
    for (const refusal of FAILED_AFTER_COMMIT) {
      const { state, effects } = next(CHECKING, checked(refusal, true));
      expect(state.kind, JSON.stringify(refusal)).toBe("not_sent");
      expect(effects).toEqual([]);
    }
    // a plain `not_allowed` with a detail the computer decides at another point, or with none, is still not taken for a no
    expect(definiteOf({ ok: false, code: "not_allowed" })).toBe(false);
    expect(definiteOf({ ok: false, code: "not_allowed", detail: "held" })).toBe(false);
  });
});

describe("what a note waits for", () => {
  it("is the computer for 'offline' and the link for what only the link can mend, and nothing for a refusal that waiting does not change", () => {
    expect(waitsOf("offline", "h1")).toEqual({ host: "h1" });
    for (const code of ["unavailable", "no_answer", "no_keys"]) expect(waitsOf(code, "h1")).toBe("link");
    for (const code of ["not_allowed", "not_found", "invalid_args", "device_required"]) expect(waitsOf(code, "h1")).toBeUndefined();
  });

  it("is covered by a return of that computer or of the link, and by no other", () => {
    const a: CameBack = { host: "h1" };
    expect(covers(a, { host: "h1" })).toBe(true);
    expect(covers(a, { host: "h2" })).toBe(false);
    expect(covers(a, "link")).toBe(false);
    expect(covers({ link: true }, "link")).toBe(true);
    expect(covers({ link: true }, { host: "h9" })).toBe(true);
    expect(coversHost(a, "h1")).toBe(true);
    expect(coversHost(a, "h2")).toBe(false);
    expect(coversHost({ link: true }, "h2")).toBe(true);
  });
});

describe("the send row machine", () => {
  it("sending: taken is delivered", () => {
    expect(next(sending(K, NOW), answer(OK))).toEqual({ state: DELIVERED, effects: [] });
  });

  it("sending: a definite no is not sent, with its reason, and asks nothing", () => {
    expect(next(sending(K, NOW), answer(REFUSED))).toEqual({ state: { kind: "not_sent", reason: "not_allowed" }, effects: [] });
  });

  it("sending: a refusal that is only a missing connection queues the words under the same key, and they go (same key, first try) when it is back", () => {
    for (const code of ["offline", "no_keys", "no_answer", "unavailable"]) {
      const out = next(sending(K, NOW), answer({ ok: false, code, refused: true }, false));
      expect(out, code).toEqual({ state: queued(K, NOW), effects: [] });
      expect(next(out.state, { on: "go", now: NOW + 5 }).state).toEqual(sending(K, NOW + 5));
    }
    expect(shown(queued(K, NOW))).toEqual({ delivery: "sending" });
    expect(isOpen(queued(K, NOW))).toBe(true);
    // nothing else moves queued words: not a check, not a load, not an answer
    expect(next(queued(K, NOW), came).state).toEqual(queued(K, NOW));
    expect(next(queued(K, NOW), { on: "load", now: NOW + HOST_KEEPS_MS * 2 }).state).toEqual(queued(K, NOW));
  });

  it("sending: any other answer is unknown, and when the computer and link are up it is checked at once under the same key", () => {
    for (const a of [NO_ANSWER, { ok: false, code: "failed" } as Outcome, { ok: false, code: "unavailable" } as Outcome]) {
      expect(next(sending(K, NOW), answer(a, true))).toEqual({ state: { kind: "checking", key: K, at: NOW }, effects: [{ do: "check", key: K }] });
    }
  });

  it("sending: an answer that cannot be checked yet (the computer or link is down) waits as unknown, with no effect", () => {
    expect(next(sending(K, NOW), answer(NO_ANSWER, false))).toEqual({ state: UNKNOWN, effects: [] });
  });

  it("sending: a late answer to an old key, or to a row that moved on, is nothing", () => {
    expect(next(sending("fresh", NOW), answer(OK)).state).toEqual(sending("fresh", NOW));
    for (const state of [DELIVERED, NOT_SENT, MANUAL]) expect(next(state, answer(OK)).state).toBe(state);
    // a row a check has taken over keeps its own key: an answer under another one is nothing
    for (const state of [UNKNOWN, CHECKING]) expect(next(state, { on: "answer", key: "old", answer: OK, now: NOW, up: true }).state).toBe(state);
  });

  it("unknown and checking: the send's own late answer still ends the row (ok is delivered, a definite no is not sent), and one that cannot say changes nothing", () => {
    for (const state of [UNKNOWN, CHECKING]) {
      expect(next(state, answer(OK))).toEqual({ state: DELIVERED, effects: [] });
      expect(next(state, answer(REFUSED)).state).toEqual({ kind: "not_sent", reason: "not_allowed" });
      expect(next(state, answer(NO_ANSWER, true)).state).toBe(state);
      expect(next(state, answer({ ok: false, code: "failed", detail: "unconfirmed" }, true)).state).toBe(state);
    }
    // and a row the check has already ended is not moved by a late answer
    for (const state of [DELIVERED, NOT_SENT, MANUAL]) {
      expect(next(state, answer(OK)).state).toBe(state);
      expect(next(state, answer({ ok: false, code: "failed", detail: "unconfirmed" })).state).toBe(state);
    }
  });

  it("two answers under one key, in either order: the first that is definite settles the row, the other changes nothing, and a row that is delivered never goes back", () => {
    const unconfirmed = { ok: false, code: "failed", detail: "unconfirmed" } as Outcome;
    const run = (events: RowEvent[]): RowState => events.reduce<RowState>((state, event) => next(state, event).state, UNKNOWN);
    // the check lands first (delivered), then the send's own answer: its ok or its unconfirmed
    for (const late of [OK, unconfirmed, NO_ANSWER]) expect(run([came, checked(OK), answer(late)])).toEqual(DELIVERED);
    // the send's answer lands first on a row being checked, then the check's
    expect(run([came, answer(OK), checked(OK)])).toEqual(DELIVERED);
    expect(run([came, answer(unconfirmed, true), checked(OK)])).toEqual(DELIVERED);
    expect(run([came, answer(unconfirmed, true)])).toEqual(CHECKING);
    // the budget's unconfirmed is first, the row is in doubt, and the late ok settles it
    expect(run([answer(unconfirmed, false), answer(OK)])).toEqual(DELIVERED);
    // a definite no first stays a no whatever comes after
    expect(run([came, checked(NOT_SENT_ANSWER), answer(OK)]).kind).toBe("not_sent");
  });

  it("sending: a return never checks it: one ask goes under a key at a time, so every answer under it is about the key", () => {
    expect(next(sending(K, NOW), came)).toEqual({ state: sending(K, NOW), effects: [] });
  });

  it("unknown: a return checks it once, under the same key", () => {
    expect(next(UNKNOWN, came)).toEqual({ state: CHECKING, effects: [{ do: "check", key: K }] });
  });

  it("only a row in doubt reacts to a return: a row that is sending, checking, manual, not sent or delivered is left as it is", () => {
    for (const state of [sending(K, NOW), CHECKING, MANUAL, NOT_SENT, DELIVERED]) expect(next(state, came)).toEqual({ state, effects: [] });
  });

  it("checking: the computer has the words is delivered, never sent again", () => {
    expect(next(CHECKING, checked(OK))).toEqual({ state: DELIVERED, effects: [] });
  });

  it("checking: the computer has nothing under the key is not sent: the one place a doubt becomes a plain no", () => {
    expect(next(CHECKING, checked(NOT_SENT_ANSWER))).toEqual({ state: { kind: "not_sent", reason: "not_sent" }, effects: [] });
    expect(next(CHECKING, checked({ ok: false, code: "not_sent" })).state.kind).toBe("not_sent");
  });

  it("checking: a computer or Sylo that cannot tell leaves it to the person (manual), and is never asked again", () => {
    expect(next(CHECKING, checked({ ok: false, code: "failed", detail: "unconfirmed" }))).toEqual({ state: MANUAL, effects: [] });
    expect(next(MANUAL, came)).toEqual({ state: MANUAL, effects: [] });
  });

  describe("exactly once: the computer keeps a call's result for ten minutes, so a resend is only automatic inside nine", () => {
    const UNSUPPORTED: Outcome = { ok: false, code: "unsupported", refused: true };
    const at = (ms: number): Extract<RowEvent, { on: "checked" }> => ({ on: "checked", key: K, answer: UNSUPPORTED, now: NOW + ms, up: true });

    it("an older computer is sent the same key again, as a send, within nine minutes of the attempt", () => {
      expect(next(CHECKING, at(RESEND_WITHIN_MS - 1))).toEqual({ state: sending(K, NOW), effects: [{ do: "resend", key: K }] });
    });

    it("past nine minutes it is never resent: 'Not sure this went. Send again?' and only the person's press sends it", () => {
      const out = next(CHECKING, at(RESEND_WITHIN_MS));
      expect(out).toEqual({ state: { kind: "manual", key: K, late: true }, effects: [] });
      expect(shown(out.state)).toEqual({ delivery: "failed", doubt: "late" });
      expect(next(out.state, { on: "sendAgain", key: "fresh", now: NOW + RESEND_WITHIN_MS }).state).toEqual(sending("fresh", NOW + RESEND_WITHIN_MS));
    });

    it("goes again once only: a second 'cannot tell' under the same try is the person's", () => {
      expect(next(CHECKING, { ...at(1000), resent: true })).toEqual({ state: MANUAL, effects: [] });
    });

    it("a computer that has the key on record and cannot tell is never resent, at any age", () => {
      const unconfirmed: Outcome = { ok: false, code: "failed", detail: "unconfirmed" };
      expect(next(CHECKING, { on: "checked", key: K, answer: unconfirmed, now: NOW + 1000, up: true })).toEqual({ state: MANUAL, effects: [] });
    });

    it("words that certainly never left go at any age, and the nine minutes count from that first try, not from when they were written", () => {
      const ancient = queued(K, NOW);
      const later = NOW + 3 * 24 * 60 * 60_000;
      expect(next(ancient, { on: "go", now: later }).state).toEqual(sending(K, later));
      expect(next(sending(K, later), { on: "answer", key: K, answer: NO_ANSWER, now: later + 1000, up: false }).state).toEqual({
        kind: "unknown",
        key: K,
        at: later,
      });
    });
  });

  it("checking: a check that was lost while the computer or the link is down learns nothing, so it is unknown again and waits for the next return", () => {
    for (const a of [NO_ANSWER, { ok: false, code: "unavailable" } as Outcome, { ok: false, code: "offline", refused: true } as Outcome]) {
      expect(next(CHECKING, checked(a))).toEqual({ state: { ...UNKNOWN, lost: 0 }, effects: [] });
    }
  });

  it("checking: a check the link never carried is no lost check, however often and however long both are up: it waits as unknown with none counted", () => {
    let state = CHECKING as RowState;
    for (let i = 0; i < LOST_CHECKS * 3; i++) {
      for (const a of [
        { ok: false, code: "no_answer", refused: true },
        { ok: false, code: "offline", refused: true },
        { ok: false, code: "unavailable", refused: true },
        { ok: false, code: "no_keys", refused: true },
      ] as const) {
        state = next({ kind: "checking", key: K, at: NOW, ...(state.kind === "unknown" ? { lost: state.lost } : {}) }, checked(a, true)).state;
        expect(state).toEqual({ kind: "unknown", key: K, at: NOW, lost: 0 });
      }
    }
    // a refusal nothing coming back would end still counts, so a row is never left checking
    let other = CHECKING as RowState;
    for (let i = 0; i < LOST_CHECKS; i++)
      other = next(
        other.kind === "checking" ? other : { kind: "checking", key: K, at: NOW, lost: other.kind === "unknown" ? other.lost : 0 },
        checked({ ok: false, code: "failed", refused: true }, true),
      ).state;
    expect(other).toEqual(MANUAL);
  });

  it("checking: a check lost while both are up is asked again a few times and then the person is asked to look, so a row is never left checking", () => {
    let state: RowState = CHECKING;
    for (let tries = 1; tries < LOST_CHECKS; tries++) {
      state = next(state, checked({ ok: false, code: "busy" }, true)).state;
      expect(state).toEqual({ kind: "unknown", key: K, at: NOW, lost: tries });
      const again = next(state, came);
      expect(again.effects).toEqual([{ do: "check", key: K }]);
      state = again.state;
    }
    expect(next(state, checked({ ok: false, code: "busy" }, true))).toEqual({ state: MANUAL, effects: [] });
  });

  it("checking: the answer to a check of another key, or to a row that is not being checked, is nothing", () => {
    expect(next({ kind: "checking", key: "other", at: NOW }, checked(OK)).state).toEqual({ kind: "checking", key: "other", at: NOW });
    for (const state of [sending(K, NOW), UNKNOWN, DELIVERED, NOT_SENT, MANUAL]) expect(next(state, checked(OK)).state).toBe(state);
  });

  it("Retry: not sent goes again under the fresh key the person's press made", () => {
    expect(next(NOT_SENT, { on: "retry", key: "fresh", now: NOW + 5 })).toEqual({ state: sending("fresh", NOW + 5), effects: [] });
  });

  it("Send again: manual goes again under the fresh key the person's press made", () => {
    expect(next(MANUAL, { on: "sendAgain", key: "fresh", now: NOW + 5 })).toEqual({ state: sending("fresh", NOW + 5), effects: [] });
  });

  it("Retry on words still being checked (the row says Not sent after NOT_SENT_AFTER_MS) goes again under the row's own key, so the host dedups; the rest take no press", () => {
    // a retried row is a sending row again with its own fresh clock: it is Not sent once more after the bound, never stuck
    for (const state of [UNKNOWN, CHECKING, sending(K, NOW - 60_000), queued(K, NOW - 60_000)]) {
      expect(next(state, { on: "sendAgain", key: K, now: NOW }).state).toEqual(sending(K, NOW));
      expect(next(state, { on: "retry", key: "fresh", now: NOW }).state).toBe(state);
    }
    for (const state of [DELIVERED]) {
      expect(next(state, { on: "retry", key: "fresh", now: NOW }).state).toBe(state);
      expect(next(state, { on: "sendAgain", key: "fresh", now: NOW }).state).toBe(state);
    }
    expect(next(MANUAL, { on: "retry", key: "fresh", now: NOW }).state).toBe(MANUAL);
    expect(next(NOT_SENT, { on: "sendAgain", key: "fresh", now: NOW }).state).toBe(NOT_SENT);
  });

  it("no event but those two ever makes a key: every state reached from a doubt keeps the key it went with", () => {
    const events: RowEvent[] = [answer(NO_ANSWER), answer(NO_ANSWER, false), came, checked(NO_ANSWER), { on: "load", now: NOW + 1 }];
    const seen = new Set<string>();
    let states: RowState[] = [sending(K, NOW)];
    for (let depth = 0; depth < 4; depth++) {
      states = states.flatMap((state) => events.map((event) => next(state, event).state));
      for (const state of states) if ("key" in state) seen.add(state.key);
    }
    expect([...seen]).toEqual([K]);
  });

  it("the app opened on words in flight: they are in doubt with the key they went with, to be checked", () => {
    for (const state of [sending(K, NOW), UNKNOWN, CHECKING])
      expect(next(state, { on: "load", now: NOW + 1 })).toEqual({ state: { kind: "unknown", key: K, at: NOW }, effects: [] });
    for (const state of [DELIVERED, NOT_SENT, MANUAL]) expect(next(state, { on: "load", now: NOW + 1 }).state).toBe(state);
  });

  it("past the time the computer keeps a key, words in doubt are not asked about: the person looks (manual), and nothing is checked", () => {
    const old = NOW + HOST_KEEPS_MS;
    expect(next(UNKNOWN, { on: "cameBack", now: old })).toEqual({ state: MANUAL, effects: [] });
    expect(next(UNKNOWN, { on: "cameBack", now: old - 1 }).effects).toEqual([{ do: "check", key: K }]);
    expect(next(sending(K, NOW), { on: "answer", key: K, answer: NO_ANSWER, now: old, up: true })).toEqual({ state: MANUAL, effects: [] });
    expect(next(CHECKING, { on: "load", now: old })).toEqual({ state: MANUAL, effects: [] });
  });

  it("the row says what the person sees: checking has no button and is not 'Not sent'; manual and not sent are the two with a press", () => {
    expect(shown(UNKNOWN)).toEqual({ delivery: "sending", doubt: "checking" });
    expect(shown(CHECKING)).toEqual({ delivery: "sending", doubt: "checking" });
    expect(shown(MANUAL)).toEqual({ delivery: "failed", doubt: "manual" });
    expect(shown(NOT_SENT)).toEqual({ delivery: "failed" });
    expect(shown(DELIVERED)).toEqual({ delivery: "sent" });
    expect(shown(sending(K, NOW))).toEqual({ delivery: "sending" });
    expect([sending(K, NOW), UNKNOWN, CHECKING].every(isOpen)).toBe(true);
    expect([DELIVERED, NOT_SENT, MANUAL].some(isOpen)).toBe(false);
  });
});

describe("what a not_found with no detail means where it is read", () => {
  it("is the folder or the pictures where the screen says so, and no other answer's detail changes", () => {
    expect(notFoundDetail("not_found", undefined, "folder")).toBe("folder");
    expect(notFoundDetail("not_found", undefined, "attached")).toBe("attached");
    expect(notFoundDetail("not_found", undefined, undefined)).toBeUndefined();
    expect(notFoundDetail("not_found", "ended", "attached")).toBe("ended");
    expect(notFoundDetail("not_allowed", undefined, "attached")).toBeUndefined();
    expect(notFoundDetail("not_allowed", "open", "folder")).toBe("open");
  });
});

describe("words a session's owner declined", () => {
  it("is a definite no, so the words are not checked or sent again on their own", () => {
    expect(definiteOf({ ok: false, code: "not_allowed", detail: "declined" })).toBe(true);
    expect(definiteOf({ ok: false, code: "unsupported", detail: "attach" })).toBe(true);
    expect(definiteOf({ ok: false, code: "not_allowed", detail: "no_approval_place" })).toBe(true);
  });
});

describe("the owner's word on delivered words", () => {
  const sendingRow = { kind: "sending" as const, key: "k", at: 1 };
  const answered = (delivery?: "taken" | "queued" | "held") =>
    next(sendingRow, { on: "answer", key: "k", answer: { ok: true, ...(delivery ? { delivery } : {}) }, now: 2, up: true }).state;

  it("keeps queued and held on the delivered row, and nothing for taken or no word", () => {
    expect(answered("held")).toEqual({ kind: "delivered", owner: "held" });
    expect(answered("queued")).toEqual({ kind: "delivered", owner: "queued" });
    expect(answered("taken")).toEqual({ kind: "delivered" });
    expect(answered()).toEqual({ kind: "delivered" });
  });
});

describe("a row in doubt is bounded by time", () => {
  it("is handed to the person once it has been in doubt for DOUBT_MS, whether it is unknown or checking", () => {
    for (const was of [UNKNOWN, CHECKING]) {
      expect(next(was, { on: "tick", now: NOW + DOUBT_MS - 1, since: NOW }).state).toBe(was);
      expect(next(was, { on: "tick", now: NOW + DOUBT_MS, since: NOW }).state).toEqual({ kind: "manual", key: K, doubt: true, at: NOW });
    }
  });
  it("a row handed over for doubt is still told by a later check: delivered, or not sent, and asks again when the computer is back", () => {
    const doubt: RowState = { kind: "manual", key: K, doubt: true, at: NOW };
    expect(next(doubt, { on: "checked", key: K, answer: OK, now: NOW, up: true }).state).toEqual(DELIVERED);
    expect(next(doubt, { on: "checked", key: K, answer: NOT_SENT_ANSWER, now: NOW, up: true }).state.kind).toBe("not_sent");
    expect(next(doubt, { on: "checked", key: K, answer: NO_ANSWER, now: NOW, up: true }).state).toBe(doubt);
    expect(next(doubt, { on: "answer", key: K, answer: OK, now: NOW, up: true }).state).toEqual(DELIVERED);
    expect(next(doubt, came).effects).toEqual([{ do: "check", key: K }]);
    // a manual row the person must judge (no doubt flag) is never asked
    expect(next(MANUAL, came).effects).toEqual([]);
  });
});

describe("the doubt bound", () => {
  it("is the same five seconds the row waits before it says Not sent", () => {
    expect(DOUBT_MS).toBe(NOT_SENT_AFTER_MS);
    expect(NOT_SENT_AFTER_MS).toBe(5000);
    expect(next(CHECKING, { on: "tick", now: NOW + NOT_SENT_AFTER_MS, since: NOW }).state).toMatchObject({ kind: "manual", doubt: true });
    expect(next(CHECKING, { on: "tick", now: NOW + NOT_SENT_AFTER_MS - 1, since: NOW }).state).toBe(CHECKING);
  });
});

describe("the doubt bound is counted from the row's own time", () => {
  it("a row loaded with its first try 40 s ago turns to manual doubt on its first tick, and a probe never takes it back to checking", () => {
    const loaded = next(CHECKING, { on: "load", now: NOW + 40_000 }).state;
    expect(loaded).toMatchObject({ kind: "unknown", at: NOW });
    const handed = next(loaded, { on: "tick", now: NOW + 40_000, since: NOW }).state;
    expect(handed).toMatchObject({ kind: "manual", doubt: true, at: NOW });
    // the probe asks, and the row stays handed over whatever the answer
    expect(next(handed, { on: "cameBack", now: NOW + 41_000 }).state).toBe(handed);
    for (const answer of [NO_ANSWER, { ok: false, code: "busy", refused: true } as const]) {
      expect(next(handed, checked(answer)).state).toBe(handed);
    }
  });

  it("a check that says the computer never had the key makes the row Not sent, and one that proves it went makes it delivered", () => {
    const handed: RowState = { kind: "manual", key: K, doubt: true, at: NOW };
    expect(next(handed, checked({ ok: false, code: "not_sent" })).state).toMatchObject({ kind: "not_sent" });
    expect(next(handed, checked({ ok: true })).state).toEqual(DELIVERED);
  });
});
