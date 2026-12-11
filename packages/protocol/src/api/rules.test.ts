// The backend API's rule 57 and 60 named epochs from 1.29: an intent's own, and the older epochs the chain's epoch links reach from them
// (crypto objects spec, rules 291 and 292). The rest of rules.ts runs through the backend API spec's vectors.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkIntentNow, isFillingRecord, linkedScopes, receiptEntryKey, writableEpochs } from "./rules.ts";

const listed = (pairs: readonly [string, number][]) => pairs.map(([scope, epoch]) => ({ scope, epoch }));

describe("linkedScopes", () => {
  it("adds each older epoch a link reaches from one the intent names, and nothing for an account no take-in turned", () => {
    const entries = listed([
      ["conversation", 1],
      ["conversation", 2],
      ["core", 1],
      ["core", 2],
    ]);
    const named = [{ scope: "core", epoch: 2 }];
    expect(linkedScopes(named, [], entries)).toEqual(named);
    expect(linkedScopes(named, [{ scope: "core", epoch: 1, to: 2 }], entries)).toEqual([...named, { scope: "core", epoch: 1 }]);
  });

  it("climbs through several links, each to an epoch the newest head still lists", () => {
    const links = [
      { scope: "files", epoch: 1, to: 2 },
      { scope: "files", epoch: 2, to: 3 },
    ];
    const named = [{ scope: "files", epoch: 3 }];
    const all = listed([
      ["files", 1],
      ["files", 2],
      ["files", 3],
    ]);
    expect(linkedScopes(named, links, all)).toEqual([...named, { scope: "files", epoch: 1 }, { scope: "files", epoch: 2 }]);
    // The middle epoch dropped: the first is no longer reached, though both links are kept.
    const dropped = listed([
      ["files", 1],
      ["files", 3],
    ]);
    expect(linkedScopes(named, links, dropped)).toEqual(named);
  });

  it("never reaches a newer epoch from an older one, nor another scope's", () => {
    const entries = listed([
      ["core", 1],
      ["core", 2],
      ["conversation", 1],
    ]);
    const links = [{ scope: "core", epoch: 1, to: 2 }];
    expect(linkedScopes([{ scope: "core", epoch: 1 }], links, entries)).toEqual([{ scope: "core", epoch: 1 }]);
    expect(linkedScopes([{ scope: "conversation", epoch: 1 }], links, entries)).toEqual([{ scope: "conversation", epoch: 1 }]);
  });

  it("follows no link that doesn't climb", () => {
    const entries = listed([
      ["core", 1],
      ["core", 2],
    ]);
    expect(linkedScopes([{ scope: "core", epoch: 1 }], [{ scope: "core", epoch: 2, to: 2 }], entries)).toEqual([{ scope: "core", epoch: 1 }]);
  });
});

describe("checkIntentNow", () => {
  const ended = (code: string) => ({ ok: false, code }) as const;

  it("takes a release's entry under an intent a cancel, a removed device or its end has ended since, and no other route's request", () => {
    for (const code of ["cancelled", "unknown_key", "expired"]) {
      expect(checkIntentNow(ended(code), { route: "post_unlock_log", kind: "task" })).toEqual({ ok: true, late: true });
      expect(checkIntentNow(ended(code), { route: "get_record", kind: "task" })).toEqual({ ok: false, code });
    }
    expect(checkIntentNow({ ok: true }, { route: "get_record", kind: "task" })).toEqual({ ok: true, late: false });
  });

  it("refuses what no release explains: any other code, and a kind that makes no release", () => {
    expect(checkIntentNow(ended("bad_signature"), { route: "post_unlock_log", kind: "task" })).toEqual({ ok: false, code: "bad_signature" });
    expect(checkIntentNow(ended("wrong_audience"), { route: "post_unlock_log", kind: "routine" })).toEqual({ ok: false, code: "wrong_audience" });
    expect(checkIntentNow(ended("cancelled"), { route: "post_unlock_log", kind: "session" })).toEqual({ ok: false, code: "cancelled" });
  });
});

describe("receiptEntryKey", () => {
  const sha256 = (bytes: Uint8Array) => new Uint8Array(createHash("sha256").update(bytes).digest());

  it("is 16 bytes of the receipt alone: the same for the same receipt, another for another", async () => {
    const first = await receiptEntryKey(new Uint8Array([1, 2, 3]), sha256);
    expect(first).toHaveLength(16);
    expect(await receiptEntryKey(new Uint8Array([1, 2, 3]), sha256)).toEqual(first);
    expect(await receiptEntryKey(new Uint8Array([1, 2, 4]), sha256)).not.toEqual(first);
  });
});

// Rule 39.6: a full Drive stops what fills it and never the records that are your Sylo (the changeset vectors run the quota over these).
describe("quota.living-past-wall", () => {
  it("holds files and an app's saved items to the plan's room, and every other record to the records' sub-cap alone", () => {
    expect(isFillingRecord("files", "file")).toBe(true);
    expect(isFillingRecord("core", "app-kv")).toBe(true);
    expect(isFillingRecord("core", "app-table")).toBe(true);
    expect(isFillingRecord("core", "app-key")).toBe(true);
    // From 1.47 a document's catalog record is copied to the backend and fills the Drive as the document's blobs do.
    expect(isFillingRecord("core", "artifact")).toBe(true);
    expect(isFillingRecord("core", "artifact-body")).toBe(false);
    for (const [scope, kind] of [
      ["conversation", "message"],
      ["conversation", "erasure"],
      ["core", "note"],
      ["core", "journal-entry"],
      ["core", "journal-day"],
      ["core", "profile"],
      ["core", "attachment"],
      ["connectors", "mail"],
      ["vault", "login"],
    ] as const) {
      expect(isFillingRecord(scope, kind), `${scope}/${kind}`).toBe(false);
    }
  });
});

describe("writableEpochs after a rotation (rule 201)", () => {
  const Now = 1_790_000_000_000;
  const Skew = 120_000;
  const entry = (epoch: number, from: number, scope = "core") => ({ scope, epoch, from, kem: 32, kid: new Uint8Array(32).fill(epoch) });

  it("is rule 33 alone for a scope with no rotation epoch", () => {
    const entries = [entry(1, Now - 10 * Skew), entry(2, Now - Skew + 1), entry(3, Now + Skew), entry(4, Now + Skew + 1)];
    expect(writableEpochs(entries, "core", Now)).toEqual([3, 2, 1]);
    expect(writableEpochs(entries, "files", Now)).toEqual([]);
  });

  it("takes the rotation epoch from the moment the head is stored, whatever its from says", () => {
    // The rotating device's slow clock moved the head's `at`, and so the new epoch's `from`, a day ahead.
    const entries = [entry(1, Now - 10 * Skew), entry(2, Now + 86_400_000)];
    const rotation = { epoch: 2, stored: Now };
    expect(writableEpochs(entries, "core", Now, rotation)).toEqual([2, 1]);
    expect(writableEpochs(entries, "core", Now + 10 * Skew, rotation)).toEqual([2]);
  });

  it("takes an older epoch only within 2 minutes after the backend stored the rotation head, and only if rule 33 would", () => {
    // The rotation epoch starts well ahead, so rule 33 alone would keep epoch 2 writable until then: the 2 minutes are the backend's own.
    const entries = [entry(1, Now - 20 * Skew), entry(2, Now - 10 * Skew), entry(3, Now + 5 * Skew)];
    const rotation = { epoch: 3, stored: Now };
    // Epoch 1 stopped being current long before: rule 33 doesn't take it, so the rotation doesn't either.
    expect(writableEpochs(entries, "core", Now, rotation)).toEqual([3, 2]);
    expect(writableEpochs(entries, "core", Now + Skew, rotation)).toEqual([3, 2]);
    expect(writableEpochs(entries, "core", Now + Skew + 1, rotation)).toEqual([3]);
    expect(writableEpochs(entries, "core", Now + Skew + 1)).toEqual([2]);
  });

  it("never takes a far-future epoch from before the rotation, which rule 33 alone would make current one day", () => {
    const planted = Now + 30 * 86_400_000;
    const entries = [entry(1, Now - 10 * Skew), entry(2, planted), entry(3, Now)];
    const rotation = { epoch: 3, stored: Now };
    expect(writableEpochs(entries, "core", planted, rotation)).toEqual([3]);
    // Without the rotation, rule 33 would have writers on the planted epoch by then.
    expect(writableEpochs(entries, "core", planted)).toEqual([3, 2]);
  });

  it("picks among the rotation epoch and those above it as rule 33 says", () => {
    const entries = [entry(1, Now - 10 * Skew), entry(2, Now), entry(3, Now + 10 * Skew)];
    const rotation = { epoch: 2, stored: Now };
    expect(writableEpochs(entries, "core", Now + 9 * Skew, rotation)).toEqual([3, 2]);
    expect(writableEpochs(entries, "core", Now + 11 * Skew - 1, rotation)).toEqual([3, 2]);
    expect(writableEpochs(entries, "core", Now + 11 * Skew, rotation)).toEqual([3]);
  });

  it("keeps another scope's rotation out of this one", () => {
    const entries = [entry(1, Now - 10 * Skew), entry(2, Now - 5 * Skew)];
    expect(writableEpochs(entries, "core", Now, undefined)).toEqual([2]);
  });
});
