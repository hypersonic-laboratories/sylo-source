import { describe, expect, it } from "vitest";

import {
  CONNECTED_WORDS,
  checkingWords,
  DELETE_UNSENT,
  DELETE_UNSENT_HINT,
  dropFor,
  NOT_CONNECTED_WORDS,
  NOT_SENT_AFTER_MS,
  NOT_SENT_WORDS,
  SEND_AGAIN,
  SEND_AGAIN_HINT,
  SENDING_SHOWN_MS,
  SENDING_WORDS,
  STILL_SENDING_MS,
  STILL_SENDING_WORDS,
  sendFoot,
  TRY_AGAIN,
  TRYING_WORDS,
  WAITING_WORDS,
} from "./send-foot";

describe("what stands under a message that did not go", () => {
  it("offers Send again under a message your Sylo refused, and says it was not sent", () => {
    expect(sendFoot({ delivery: "not_sent", signedOut: false, sendingFor: 0 })).toEqual({
      kind: "again",
      words: NOT_SENT_WORDS(),
      action: SEND_AGAIN(),
      hint: SEND_AGAIN_HINT(),
      drop: DELETE_UNSENT(),
      dropHint: DELETE_UNSENT_HINT(),
    });
  });

  it("keeps the offer whatever the connection says: a refused message is never dropped", () => {
    expect(sendFoot({ delivery: "not_sent", signedOut: true, sendingFor: 0 })?.kind).toBe("again");
  });

  it("says nothing of a message that goes through at once", () => {
    expect(sendFoot({ delivery: "sending", signedOut: false, sendingFor: 900 })).toBeNull();
    expect(sendFoot({ delivery: undefined, signedOut: false, sendingFor: 99_000 })).toBeNull();
  });

  it("says a message still on its way after a while has not been taken, and offers another try", () => {
    expect(sendFoot({ delivery: "sending", signedOut: false, sendingFor: STILL_SENDING_MS })?.kind).toBe("reach");
  });

  it("names signing in again for a message written signed out, never a try that cannot work", () => {
    expect(sendFoot({ delivery: "sending", signedOut: true, sendingFor: STILL_SENDING_MS })).toEqual({ kind: "signed_out" });
  });

  it("answers a press of Try now at once, and then says what it found", () => {
    const stuck = { delivery: "sending", signedOut: false, sendingFor: STILL_SENDING_MS } as const;
    expect(sendFoot({ ...stuck, tried: "none" })).toMatchObject({ kind: "reach", words: STILL_SENDING_WORDS(), action: TRY_AGAIN() });
    expect(sendFoot({ ...stuck, tried: "trying" })).toEqual({ kind: "trying", words: TRYING_WORDS() });
    expect(sendFoot({ ...stuck, tried: "done", connected: true })).toMatchObject({ kind: "reach", words: CONNECTED_WORDS(), action: TRY_AGAIN() });
    expect(sendFoot({ ...stuck, tried: "done", connected: false })).toMatchObject({ kind: "reach", words: NOT_CONNECTED_WORDS(), action: TRY_AGAIN() });
  });

  it("says Sending… once a message has been on its way a moment, and nothing for one taken at once", () => {
    const row = { delivery: "sending", signedOut: false, link: "online" } as const;
    expect(sendFoot({ ...row, sendingFor: SENDING_SHOWN_MS - 1 })).toBeNull();
    expect(sendFoot({ ...row, sendingFor: SENDING_SHOWN_MS })).toEqual({ kind: "sending", words: SENDING_WORDS() });
    expect(sendFoot({ ...row, sendingFor: STILL_SENDING_MS - 1 })?.kind).toBe("sending");
    expect(sendFoot({ ...row, sendingFor: STILL_SENDING_MS })?.kind).toBe("reach");
  });

  it("says Waiting for connection at once when the phone can't reach your Sylo, and a press asks for a connection", () => {
    for (const link of ["offline", "unreachable"] as const) {
      expect(sendFoot({ delivery: "sending", signedOut: false, sendingFor: 0, link })).toMatchObject({
        kind: "waiting",
        words: WAITING_WORDS(),
        action: TRY_AGAIN(),
      });
    }
    const away = { delivery: "sending", signedOut: false, sendingFor: 0, link: "offline" } as const;
    expect(sendFoot({ ...away, tried: "trying" })).toEqual({ kind: "trying", words: TRYING_WORDS() });
    expect(sendFoot({ ...away, tried: "done" })).toMatchObject({ kind: "waiting", words: NOT_CONNECTED_WORDS() });
  });

  it("goes back to Sending… when the link comes back, and is still never a try for a signed-out or refused message", () => {
    expect(sendFoot({ delivery: "sending", signedOut: false, sendingFor: SENDING_SHOWN_MS, link: "online" })?.kind).toBe("sending");
    expect(sendFoot({ delivery: "sending", signedOut: true, sendingFor: 0, link: "offline" })).toEqual({ kind: "signed_out" });
    expect(sendFoot({ delivery: "not_sent", signedOut: false, sendingFor: 0, link: "offline" })?.kind).toBe("again");
    expect(sendFoot({ delivery: "sending", signedOut: false, sendingFor: 0, link: "connecting" })).toBeNull();
  });

  it("words that may have gone are checked for NOT_SENT_AFTER_MS and then say Not sent with Retry and Delete, never left Checking", () => {
    const row = { delivery: "sending", doubt: { how: "checking", host: "Studio" }, signedOut: false } as const;
    // within the bound a check has nothing to press: it resolves by itself
    const checking = sendFoot({ ...row, sendingFor: NOT_SENT_AFTER_MS - 1 });
    expect(checking).toEqual({ kind: "checking", words: checkingWords("Studio") });
    expect(checking && "action" in checking).toBe(false);
    // at the bound it is Not sent, whatever the check is doing
    expect(NOT_SENT_AFTER_MS).toBe(5000);
    expect(sendFoot({ ...row, sendingFor: NOT_SENT_AFTER_MS })).toMatchObject({
      kind: "again",
      words: NOT_SENT_WORDS(),
      action: SEND_AGAIN(),
      drop: DELETE_UNSENT(),
    });
    expect(sendFoot({ ...row, sendingFor: STILL_SENDING_MS * 10 })?.kind).toBe("again");
    // a computer that is away is waited for, not blamed
    expect(sendFoot({ delivery: "sending", doubt: { how: "checking" }, passive: true, signedOut: false, sendingFor: 0, link: "offline" })?.kind).toBe(
      "sending",
    );
    // handed over for doubt (the check could not tell) is the same row, in the same words
    for (const how of ["manual", "late"] as const) {
      expect(sendFoot({ delivery: "not_sent", doubt: { how, host: "Studio" }, signedOut: false, sendingFor: 0 })).toMatchObject({
        kind: "again",
        words: NOT_SENT_WORDS(),
        action: SEND_AGAIN(),
        drop: DELETE_UNSENT(),
      });
    }
    // words known not to have gone are the same
    expect(sendFoot({ delivery: "not_sent", signedOut: false, sendingFor: 0 })).toMatchObject({
      words: NOT_SENT_WORDS(),
      action: SEND_AGAIN(),
      drop: DELETE_UNSENT(),
    });
  });

  it("Delete goes to the thread's own discard, or Chat's when it has none", () => {
    const own: string[] = [];
    const chat: string[] = [];
    dropFor({ discard: (id) => own.push(id) }, { discard: (id) => chat.push(id) }, "a");
    dropFor({}, { discard: (id) => chat.push(id) }, "b");
    expect([own, chat]).toEqual([["a"], ["b"]]);
  });

  it("in a thread that settles its own sends, never offers Try now: a message on its way says Sending… and then Still sending.", () => {
    const row = { delivery: "sending", passive: true, signedOut: false, link: "online" } as const;
    expect(sendFoot({ ...row, sendingFor: 0 })).toBeNull();
    expect(sendFoot({ ...row, sendingFor: SENDING_SHOWN_MS })).toEqual({ kind: "sending", words: SENDING_WORDS() });
    expect(sendFoot({ ...row, sendingFor: NOT_SENT_AFTER_MS - 1 })).toEqual({ kind: "sending", words: SENDING_WORDS() });
    // never Not sent on a clock of its own: the computer's answer to a held message comes after the bound, and Allow is what follows Sending
    expect(sendFoot({ ...row, sendingFor: NOT_SENT_AFTER_MS })).toEqual({ kind: "sending", words: SENDING_WORDS() });
    expect(sendFoot({ ...row, sendingFor: STILL_SENDING_MS - 1 })).toEqual({ kind: "sending", words: SENDING_WORDS() });
    expect(sendFoot({ ...row, sendingFor: STILL_SENDING_MS })).toEqual({ kind: "sending", words: STILL_SENDING_WORDS() });
  });

  it("in such a thread, a message that waits for a missing connection says so at once, still with nothing to press", () => {
    const row = { delivery: "sending", passive: true, signedOut: false, link: "offline" } as const;
    expect(sendFoot({ ...row, sendingFor: 0 })).toEqual({ kind: "sending", words: WAITING_WORDS() });
    expect(sendFoot({ ...row, sendingFor: STILL_SENDING_MS })).toEqual({ kind: "sending", words: WAITING_WORDS() });
  });

  it("has no copy that breaks the house rules: no dashes, and never agent, assistant or bot", () => {
    const words = [
      SENDING_WORDS(),
      WAITING_WORDS(),
      NOT_SENT_WORDS(),
      SEND_AGAIN(),
      SEND_AGAIN_HINT(),
      STILL_SENDING_WORDS(),
      TRY_AGAIN(),
      TRYING_WORDS(),
      CONNECTED_WORDS(),
      NOT_CONNECTED_WORDS(),
      checkingWords("Studio"),
      DELETE_UNSENT(),
    ].join(" ");
    expect(words).not.toMatch(/[\u2013\u2014]|\b(agent|assistant|bot)\b/i);
  });

  it("in a thread that settles its own sends, words in doubt for a computer that is away say they wait, and a late one pairs a short line with its action", () => {
    expect(sendFoot({ delivery: "sending", doubt: { how: "checking" }, passive: true, signedOut: false, sendingFor: 0, link: "offline" })).toEqual({
      kind: "sending",
      words: WAITING_WORDS(),
    });
    expect(sendFoot({ delivery: "sending", doubt: { how: "checking" }, passive: true, signedOut: false, sendingFor: 0, link: "online" })?.kind).toBe(
      "checking",
    );
    const late = sendFoot({ delivery: "not_sent", doubt: { how: "late" }, passive: true, signedOut: false, sendingFor: 0 });
    expect(late).toMatchObject({ kind: "again", words: NOT_SENT_WORDS(), action: SEND_AGAIN() });
  });

  it("never turns a passive row in doubt into Not sent on a clock, however long it has been checking", () => {
    for (const sendingFor of [0, NOT_SENT_AFTER_MS, STILL_SENDING_MS, 15_000, 120_000]) {
      const foot = sendFoot({ delivery: "sending", doubt: { how: "checking" }, passive: true, signedOut: false, sendingFor });
      expect(foot?.kind).toBe("checking");
    }
  });
});
