// "Remove and lock out" on a device's page, step by step (./lock-out.ts): the cost comes first, the words are read before any check is
// shown, each failure is said as a sentence with the words kept to try again, and a device that can't do it never opens the flow.
import { describe, expect, test, vi } from "vitest";
import type { LockedOut, LockOutChoice } from "@/core/rotation/lock-out";
import type { LockOutStanding } from "@/core/rotation/standing";
import { AFTER_WORDS, LOCK_OUT_WORDS, lockOutBlockLine, lockOutLede, lockOutLine, SIGNED_OUT_WORDS, waitLine } from "@/core/rotation/words";
import { asksWords, heldItem, LockOutFlow } from "./lock-out";

const WORDS = Array.from({ length: 24 }, () => "abandon").join(" ");

function flowOn(standing: LockOutStanding, results: LockedOut[] = [{ ok: true, state: "done" }], later?: LockOutStanding) {
  const lockOut = vi.fn(async (_choice: LockOutChoice): Promise<LockedOut> => results.shift() ?? { ok: false, code: "no_more" });
  const seenWords = vi.fn();
  let reads = 0;
  const read = async (): Promise<LockOutStanding> => {
    reads += 1;
    return reads > 1 && later !== undefined ? later : standing;
  };
  const flow = new LockOutFlow(() => ({ standing: read, lockOut, seenWords }));
  return { flow, lockOut, seenWords };
}

const BIOMETRIC: LockOutStanding = { can: true, way: "biometric", words: "ask" };

describe("the steps", () => {
  test("the cost is shown before anything else, and Cancel leaves with nothing asked", async () => {
    const { flow, lockOut } = flowOn(BIOMETRIC);
    await flow.read();
    expect(flow.getSnapshot().step).toBe("closed");
    flow.open();
    expect(flow.getSnapshot().step).toBe("asking");
    await flow.confirm();
    expect(lockOut).not.toHaveBeenCalled();
    flow.close();
    expect(flow.getSnapshot()).toMatchObject({ step: "closed", text: "" });
  });

  test("the words are read before any check: a short or misspelt set is said, and nothing is signed", async () => {
    const { flow, lockOut } = flowOn(BIOMETRIC);
    await flow.read();
    flow.open();
    flow.next();
    flow.type("abandon abandon");
    await flow.confirm();
    expect(flow.getSnapshot()).toMatchObject({ step: "confirming" });
    expect(flow.getSnapshot().problem).toContain("24");
    flow.type(`${Array.from({ length: 23 }, () => "abandon").join(" ")} zzzz`);
    await flow.confirm();
    expect(flow.getSnapshot().problem).toContain("zzzz");
    expect(lockOut).not.toHaveBeenCalled();
  });

  test("with the words typed, the device's own key signs and the words go with it; done drops them", async () => {
    const { flow, lockOut } = flowOn(BIOMETRIC);
    await flow.read();
    flow.open();
    flow.next();
    flow.type(WORDS);
    await flow.confirm();
    expect(lockOut).toHaveBeenCalledWith({ way: "biometric", words: WORDS });
    expect(flow.getSnapshot()).toMatchObject({ step: "done", text: "", result: { state: "done" } });
  });

  test("new words made but lost with the app are said lost, with nothing to show", async () => {
    const { flow, seenWords } = flowOn(BIOMETRIC, [{ ok: true, state: "done", wordsLost: true }]);
    await flow.read();
    flow.open();
    flow.next();
    flow.makeNew(true);
    await flow.confirm();
    expect(flow.getSnapshot().result).toEqual({ state: "done", wordsLost: true });
    flow.close();
    expect(seenWords).not.toHaveBeenCalled();
  });

  test("a rotation that made no words tells nobody they were seen", async () => {
    const { flow, seenWords } = flowOn(BIOMETRIC);
    await flow.read();
    flow.open();
    flow.next();
    flow.type(WORDS);
    await flow.confirm();
    flow.close();
    expect(seenWords).not.toHaveBeenCalled();
  });

  test("a person without their words has new ones made, and sees them once", async () => {
    const { flow, lockOut, seenWords } = flowOn(BIOMETRIC, [{ ok: true, state: "pending", words: WORDS }]);
    await flow.read();
    flow.open();
    flow.next();
    flow.makeNew(true);
    expect(asksWords(flow.getSnapshot())).toBe(false);
    await flow.confirm();
    expect(lockOut).toHaveBeenCalledWith({ way: "biometric", newWords: true });
    expect(flow.getSnapshot().result).toEqual({ state: "pending", words: WORDS.split(" ") });
    // only Done says the person has them: until then they stay with the device list
    expect(seenWords).not.toHaveBeenCalled();
    flow.close();
    expect(seenWords).toHaveBeenCalledTimes(1);
    expect(flow.getSnapshot().result).toBeUndefined();
  });

  test("an account with no words that open anything is asked for none", async () => {
    const { flow, lockOut } = flowOn({ can: true, way: "biometric", words: "new" });
    await flow.read();
    flow.open();
    flow.next();
    expect(asksWords(flow.getSnapshot())).toBe(false);
    await flow.confirm();
    expect(lockOut).toHaveBeenCalledWith({ way: "biometric" });
  });

  test("where only the words can sign, they are always typed", async () => {
    const { flow, lockOut } = flowOn({ can: true, way: "words" });
    await flow.read();
    flow.open();
    flow.next();
    flow.makeNew(true);
    expect(asksWords(flow.getSnapshot())).toBe(true);
    flow.type(WORDS);
    await flow.confirm();
    expect(lockOut).toHaveBeenCalledWith({ way: "words", words: WORDS });
  });

  test.each(["web", "desktop", "home_elsewhere", "no_signer", "keys_moving", "unavailable"] as const)(
    "a device that can't (%s) never opens the flow, and says what to do instead",
    async (why) => {
      const { flow, lockOut } = flowOn({ can: false, why });
      await flow.read();
      flow.open();
      expect(flow.getSnapshot().step).toBe("closed");
      expect(lockOut).not.toHaveBeenCalled();
      expect(lockOutBlockLine(why).length).toBeGreaterThan(20);
    },
  );
});

describe("a build that doesn't offer it", () => {
  test("never opens the flow, and has no sentence to show: as if it weren't there", async () => {
    const { flow, lockOut } = flowOn({ can: false, why: "off" });
    await flow.read();
    flow.open();
    expect(flow.getSnapshot().step).toBe("closed");
    expect(lockOut).not.toHaveBeenCalled();
    expect(lockOutBlockLine("off")).toBe("");
  });
});

describe("every way it can fail is a sentence, with the step kept to try again", () => {
  const codes = [
    "cancelled",
    "invalidated",
    "unavailable",
    "failed",
    "chain_held",
    "statement_missing",
    "wrap_mismatch",
    "bundle_fork",
    "network",
    "words_mismatch",
    "words_needed",
    "head_conflict",
    "locked_out",
    "home_elsewhere",
    "no_signer",
    "keys_moving",
    "old_identity",
    "rotated_epoch",
    "unauthenticated",
  ];

  test.each(codes)("%s", async (code) => {
    const { flow } = flowOn(BIOMETRIC, [{ ok: false, code }]);
    await flow.read();
    flow.open();
    flow.next();
    flow.type(WORDS);
    await flow.confirm();
    const snapshot = flow.getSnapshot();
    expect(snapshot.step).toBe("confirming");
    expect(snapshot.problem).toBe(lockOutLine(code));
    // the words stay for another try
    expect(snapshot.text).toBe(WORDS);
    // never a code on screen
    expect(snapshot.problem).not.toContain(code);
  });

  test("a held chain's wait is said with it, in minutes", async () => {
    const { flow } = flowOn(BIOMETRIC, [{ ok: false, code: "chain_held", kept: true, retryAfter: 130 }]);
    await flow.read();
    flow.open();
    flow.next();
    flow.type(WORDS);
    await flow.confirm();
    expect(flow.getSnapshot().problem).toBe(`${lockOutLine("chain_held", true)} ${waitLine(130)}`);
    expect(waitLine(130)).toContain("3 minutes");
    expect(waitLine(20)).toContain("1 minute");
  });

  test("a biometric key that was ended leaves the step asking for the recovery words, which then sign", async () => {
    const { flow, lockOut } = flowOn(
      BIOMETRIC,
      [
        { ok: false, code: "invalidated" },
        { ok: true, state: "done" },
      ],
      { can: true, way: "words" },
    );
    await flow.read();
    flow.open();
    flow.next();
    flow.makeNew(true);
    await flow.confirm();
    expect(flow.getSnapshot()).toMatchObject({ step: "confirming", makesNew: false, standing: { can: true, way: "words" } });
    expect(asksWords(flow.getSnapshot())).toBe(true);
    flow.type(WORDS);
    await flow.confirm();
    expect(lockOut).toHaveBeenLastCalledWith({ way: "words", words: WORDS });
    expect(flow.getSnapshot().step).toBe("done");
  });

  test("where nothing can sign any more, the flow closes and the row says why", async () => {
    const { flow } = flowOn(BIOMETRIC, [{ ok: false, code: "invalidated" }], { can: false, why: "no_signer" });
    await flow.read();
    flow.open();
    flow.next();
    flow.makeNew(true);
    await flow.confirm();
    expect(flow.getSnapshot()).toMatchObject({ step: "closed", standing: { can: false, why: "no_signer" } });
  });

  test("a held chain says to wait a few minutes; offline says whether anything is kept", () => {
    expect(lockOutLine("chain_held")).toContain("few minutes");
    expect(lockOutLine("network", true)).not.toBe(lockOutLine("network", false));
    expect(lockOutLine("network", true)).toContain("Nothing is lost");
  });

  test("codes with no sentence of their own share the plain one", () => {
    expect(lockOutLine("old_identity")).toBe(lockOutLine("anything_else"));
  });
});

describe("the page of the device a lock-out removes", () => {
  test("stays on the item it showed while the flow is open, and leaves once it is closed", () => {
    expect(heldItem("listed", "last", false)).toBe("listed");
    // gone from the list, the flow still open: the result and the new words are still on screen
    expect(heldItem(undefined, "last", true)).toBe("last");
    // Done pressed: nothing holds the page
    expect(heldItem(undefined, "last", false)).toBeUndefined();
  });
});

describe("the words", () => {
  test("the cost says each thing a rotation ends, and that it can't be undone", () => {
    const costs = LOCK_OUT_WORDS.costs.join(" ");
    for (const said of ["stays signed in", "paired again", "routines", "linked again", "can't be undone"]) {
      expect(costs).toContain(said);
    }
  });

  test("a browser and the desktop app are sent to the phone, the one place that can do it today", () => {
    expect(lockOutBlockLine("web")).toContain("on your phone");
    expect(lockOutBlockLine("web")).not.toContain("computer");
    expect(lockOutBlockLine("desktop")).toContain("on your phone");
  });

  test("the signed-out screen says why, how to come back, and that a stolen device needs nothing more", () => {
    expect(SIGNED_OUT_WORDS.body).toContain("Remove and lock out");
    expect(SIGNED_OUT_WORDS.pair).toContain("pair");
    expect(SIGNED_OUT_WORDS.stolen).toContain("nothing more to do");
  });

  test("the routines line counts", () => {
    expect(AFTER_WORDS.routines(1)).toContain("1 routine needs");
    expect(AFTER_WORDS.routines(3)).toContain("3 routines need");
  });
});

describe("on the computer that hosts the person's Sylo", () => {
  test("a Mac asks with Touch ID, never Face ID or a fingerprint, from the first line to each failure", async () => {
    const mac: LockOutStanding = { can: true, way: "biometric", words: "ask", on: "mac" };
    expect(lockOutLede(mac, true)).toBe("Type your recovery words, then confirm with Touch ID.");
    expect(lockOutLede({ ...mac, words: "new" }, false)).toBe("You'll confirm with Touch ID.");
    for (const code of ["cancelled", "invalidated", "unavailable", "failed"]) {
      expect(lockOutLine(code, false, "mac")).toContain("Touch ID");
      expect(lockOutLine(code, false, "mac")).not.toContain("Face ID");
    }
    // the flow says the failure in the Mac's words
    const { flow } = flowOn(mac, [{ ok: false, code: "cancelled" }]);
    await flow.read();
    flow.open();
    flow.next();
    flow.type(WORDS);
    await flow.confirm();
    expect(flow.getSnapshot().problem).toBe("Nothing was changed. This needs Touch ID.");
  });

  test("a PC asks for the recovery words alone, and says so", () => {
    expect(lockOutLede({ can: true, way: "words", on: "windows" }, true)).toContain("only your recovery words");
    expect(lockOutBlockLine("no_signer", { on: "windows" })).toContain("from this PC");
    expect(lockOutBlockLine("no_signer", { on: "mac" })).toContain("Touch ID");
    // a phone still says its own
    expect(lockOutLede({ can: true, way: "biometric", words: "ask" }, true)).toBe(LOCK_OUT_WORDS.biometricLede);
    expect(lockOutLede({ can: true, way: "words" }, true)).toBe(LOCK_OUT_WORDS.wordsLede);
  });

  test("a phone and another computer are sent to that computer by name, with the move back for a computer out of reach", () => {
    const phone = lockOutBlockLine("home_elsewhere", { home: { name: "Studio Mac" } });
    expect(phone).toContain("Your Sylo lives on Studio Mac. To lock a device out, open Sylo on that computer and do it there.");
    expect(phone).toContain("move your Sylo back to Sylo's cloud first, then do it from this phone");
    const computer = lockOutBlockLine("desktop_home", { home: { name: "Studio Mac" } });
    expect(computer).toContain("Your Sylo lives on Studio Mac.");
    expect(computer).toContain("then use the Sylo app on your phone");
    // its name unknown: still the way through that computer; the build not offering it there: only the move back
    expect(lockOutBlockLine("home_elsewhere", { home: {} })).toContain("open Sylo on that computer");
    expect(lockOutBlockLine("desktop_home", { home: {} })).toContain("another computer");
    expect(lockOutBlockLine("home_elsewhere")).not.toContain("open Sylo on that computer");
    expect(lockOutBlockLine("desktop_home")).not.toContain("open Sylo on that computer");
  });
});
