// Rule 208 against the real backend with the fake core: a person report's evidence and the reporter's okay, both or neither, within their
// sizes; a report refused whole for an item that isn't between the two accounts; each check, made from the card history at the backend's
// clock and never from what an item says; the history's 90 days; folding up to a report's 4194304 bytes and its 50 entries; deletion with the
// report and with the reporter, and not with the reported account; `get_evidence` for the review page alone; and no word of any of it in a
// log line or the team's notice. The fake core stands for the crypto core's two calls (a fake item passes under a fake card of its `from`
// and epoch whose `salt` is the item's `key`); evidence-core.test.ts runs the real ones on the crypto objects spec's own items and cards.
import { EVIDENCE_LIMITS, PERSON_LIMITS, PERSON_REPORT_ENTRIES } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { sweepPeople } from "../backend.ts";
import { bearer, type RawAnswer, START, startBackend, type TestBackend } from "../test/backend.ts";
import { FAKE_IDENTITY, FakeCore, type FakeItem, fakeCard, fakeCardKey, fakeItem } from "../test/fake-core.ts";
import { serviceRequest } from "../test/fake-requests.ts";
import { act, type Person, person, personReport, READER, renewed, report, reportsOf, review, rowsOf } from "../test/people.ts";
import { sweepPersonRecords } from "./person-record.ts";
import { PERSON_REPORT_KEEP_MS, sweepPersonReports } from "./person-reports.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const DAY_MS = 86_400_000;
const WORDS = "meet me behind the station or else";

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b", "dev-c"], ...options });
  backends.push(backend);
  return backend;
}

/** An item `from` wrote to `to`, under the epoch and key given: epoch 1 and the plain key unless said. */
function said(from: Person | string, to: Person | string, extra: Partial<FakeItem> = {}): Uint8Array {
  const id = (who: Person | string) => (typeof who === "string" ? who : who.id);
  return fakeItem({ from: id(from), to: id(to), epoch: 1, words: WORDS, ...extra });
}

/** The same, padded to exactly `size` bytes. */
function sized(from: Person, to: Person, size: number, extra: Partial<FakeItem> = {}): Uint8Array {
  const bare = said(from, to, extra);
  return said(from, to, { ...extra, pad: size - bare.length });
}

/**
 * A card in an account's history, as the backend stored it: replaced, and by what, when said; with its peer signing key, as from 1.74, or
 * with none, as a card stored before (`before174`).
 */
async function held(
  backend: TestBackend,
  who: Person,
  card: {
    readonly epoch?: number;
    readonly salt?: string;
    readonly stored?: number;
    readonly replaced?: number;
    readonly by?: string;
    readonly before174?: boolean;
  } = {},
): Promise<void> {
  const { epoch = 1, salt, stored = START - DAY_MS, replaced = null, by = null, before174 = false } = card;
  await backend.pool.query(
    "INSERT INTO api.peer_cards (user_id, epoch, card, identity, rotations, stored, replaced, by, spk) VALUES ($1, $2, $3, $4, 0, $5, $6, $7, $8)",
    [
      who.user,
      epoch,
      Buffer.from(fakeCard({ account: who.id, epoch, ...(salt === undefined ? {} : { salt }) })),
      Buffer.from(FAKE_IDENTITY),
      stored,
      replaced,
      by,
      before174 ? null : Buffer.from(fakeCardKey(salt ?? "")),
    ],
  );
}

const withEvidence = (about: Person | string, items: readonly Uint8Array[], extra: Record<string, unknown> = {}) =>
  personReport(about, { evidence: items.map((item) => encodeBase64url(item)), okay: true, ...extra });

interface Shown {
  readonly at: number;
  readonly items: readonly { readonly item: string; readonly check: string; readonly mine: boolean; readonly replaced?: number }[];
}

async function evidenceOf(backend: TestBackend, id: unknown): Promise<readonly Shown[]> {
  const answer = await review(backend, "GET", `/v1/ops/reports/${String(id)}/evidence?reviewer=${READER}`);
  expect(answer.status).toBe(200);
  return (answer.json?.entries ?? []) as readonly Shown[];
}

/** The checks of a report's newest entry, in the items' order. */
async function checksOf(backend: TestBackend, answer: RawAnswer): Promise<readonly unknown[]> {
  expect([answer.status, answer.json?.evidence]).toEqual([200, "kept"]);
  const entry = (await evidenceOf(backend, answer.json?.id)).at(-1);
  return (entry?.items ?? []).map(({ check, replaced }) => (replaced === undefined ? check : [check, replaced]));
}

/** The reads of evidence the backend recorded (rule 208, from 1.74). */
const reads = async (backend: TestBackend) => (await backend.pool.query("SELECT report, reviewer FROM api.review_records WHERE action = 'read'")).rows;

const stored = async (backend: TestBackend) => Number((await backend.pool.query("SELECT count(*)::int AS n FROM api.person_report_evidence")).rows[0].n);

describe("a person report's evidence and okay", () => {
  it("come together or not at all, and an okay is true", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const item = encodeBase64url(said(ben, ana));
    const refused = [400, { error: "invalid_request" }];
    for (const extra of [
      { evidence: [item] },
      { okay: true },
      { evidence: [item], okay: false },
      { evidence: [item], okay: 1 },
      { evidence: [item], okay: "true" },
    ]) {
      const answer = await report(backend, ana, personReport(ben, extra));
      expect([answer.status, answer.json], JSON.stringify(extra).slice(0, 30)).toEqual(refused);
    }
    expect(await rowsOf(backend, "person_reports", ana.user)).toBe(0);
    // Neither: a report as before, whose answer says nothing of evidence.
    expect((await report(backend, ana, personReport(ben))).json).toEqual({ id: expect.any(String), at: START });
    // Both: stored, and the answer says so.
    const answer = await report(backend, ana, personReport(ben, { evidence: [item], okay: true }));
    expect([answer.status, answer.json]).toEqual([200, { id: expect.any(String), at: START, evidence: "kept" }]);
    expect(await stored(backend)).toBe(1);
  });

  it("holds 1 to 21 items, each of 1 to 61424 bytes and at most 1048576 together: each limit at its bound and a step past", async () => {
    const backend = await started({ feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const send = async (items: readonly Uint8Array[]) => {
      const answer = await report(backend, ana, withEvidence(ben, items));
      return answer.status === 200 ? answer.json?.evidence : answer.json?.error;
    };
    expect(await send([])).toBe("invalid_request");
    expect(await send(Array.from({ length: EVIDENCE_LIMITS.items }, (_, index) => said(ben, ana, { at: index })))).toBe("kept");
    expect(await send(Array.from({ length: EVIDENCE_LIMITS.items + 1 }, (_, index) => said(ben, ana, { at: index })))).toBe("invalid_request");
    expect(await send([sized(ben, ana, EVIDENCE_LIMITS.itemBytes)])).toBe("kept");
    expect(await send([sized(ben, ana, EVIDENCE_LIMITS.itemBytes + 1)])).toBe("invalid_request");
    // 17 items of the most bytes and one more: 1048576 together, then a byte past.
    const seventeen = Array.from({ length: 17 }, () => sized(ben, ana, EVIDENCE_LIMITS.itemBytes));
    const rest = EVIDENCE_LIMITS.bytes - 17 * EVIDENCE_LIMITS.itemBytes;
    expect(await send([...seventeen, sized(ben, ana, rest + 1)])).toBe("invalid_request");
    const before = await stored(backend);
    expect(await send([...seventeen, sized(ben, ana, rest)])).toBe("kept");
    expect((await stored(backend)) - before).toBe(18);
  });
});

describe("evidence that isn't between the two accounts", () => {
  it("refuses the whole report, evidence_invalid, and stores nothing of it", async () => {
    const backend = await started({ feedbackPerDay: 1 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const cy = await person(backend, "dev-c");
    const good = said(ben, ana);
    const refusals: Record<string, readonly Uint8Array[]> = {
      "no item at all": [new TextEncoder().encode("not an item")],
      "an item the core refuses to decode": [said(ben, ana, { undecodable: "invalid_object" })],
      "from a third account": [said(cy, ana)],
      "to a third account": [said(ben, cy)],
      "from the reporter to a third account": [said(ana, cy)],
      "between two other accounts": [said(ben, cy), said(cy, ben)],
      "one bad item among good ones": [good, said(ana, ben), said(cy, ana), good],
      "the last of 21": [...Array.from({ length: 20 }, () => good), said(cy, ana)],
    };
    for (const [name, items] of Object.entries(refusals)) {
      const answer = await report(backend, ana, withEvidence(ben, items, { note: "kept nothing" }));
      expect([answer.status, answer.json], name).toEqual([400, { error: "evidence_invalid" }]);
    }
    for (const table of ["person_reports", "person_report_entries", "person_report_evidence"]) {
      expect(await rowsOf(backend, table, ana.user), table).toBe(0);
    }
    // Either way round is between the two.
    const both = await report(backend, ana, withEvidence(ben, [said(ben, ana), said(ana, ben)]));
    expect([both.status, both.json?.evidence]).toEqual([200, "kept"]);
    expect((await evidenceOf(backend, both.json?.id))[0]?.items.map((item) => item.mine)).toEqual([false, true]);
  });

  it("is told after the reporter's own account and before the day's limit, and a refused report counts toward no limit", async () => {
    const backend = await started({ feedbackPerDay: 1 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const cy = await person(backend, "dev-c");
    const foreign = [said(cy, ana)];
    // The reporter's own account first: an item can't be between an account and itself.
    expect((await report(backend, ana, withEvidence(ana, foreign))).json).toEqual({ error: "own_account" });
    // Refused evidence used up nothing of the day's one report.
    expect((await report(backend, ana, withEvidence(ben, foreign))).json).toEqual({ error: "evidence_invalid" });
    expect((await report(backend, ana, withEvidence(ben, [said(ben, ana)]))).status).toBe(200);
    // Past the day's limit, evidence_invalid still comes first: it reads nothing stored.
    expect((await report(backend, ana, withEvidence(ben, foreign))).json).toEqual({ error: "evidence_invalid" });
    expect((await report(backend, ana, withEvidence(ben, [said(ben, ana)]))).json).toEqual({ error: "rate_limited" });
    expect(await stored(backend)).toBe(1);
  });

  it("says the same whether or not the backend holds the reported account, which it never reads to decide", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const nobody = encodeBase64url(new Uint8Array(32).fill(0xee));
    const other = encodeBase64url(new Uint8Array(32).fill(0xdd));
    expect((await report(backend, ana, withEvidence(nobody, [said(other, ana)]))).json).toEqual({ error: "evidence_invalid" });
    const answer = await report(backend, ana, withEvidence(nobody, [said(nobody, ana), said(ana, nobody)]));
    expect([answer.status, answer.json?.evidence]).toEqual([200, "kept"]);
    // Nothing of an account the backend doesn't hold can be checked; the reporter's own item is checked against their own history.
    expect((await evidenceOf(backend, answer.json?.id))[0]?.items.map((item) => [item.check, item.mine])).toEqual([
      ["unchecked", false],
      ["unchecked", true],
    ]);
  });
});

describe("each item's check", () => {
  it("is current, earlier, rotated or restarted by what the history says of the card that verifies it, with when it was replaced", async () => {
    const backend = await started({ feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const [turned, rotated, restarted] = [START - 5 * DAY_MS, START - 3 * DAY_MS, START - 2 * DAY_MS];
    await held(backend, ben, { epoch: 1, replaced: turned, by: "card" });
    await held(backend, ben, { epoch: 2, replaced: rotated, by: "rotation" });
    await held(backend, ben, { epoch: 3, replaced: restarted, by: "line" });
    await held(backend, ben, { epoch: 4, salt: "newest" });
    const items = [
      said(ben, ana, { epoch: 4, key: "newest" }),
      said(ben, ana, { epoch: 1 }),
      said(ben, ana, { epoch: 2 }),
      said(ben, ana, { epoch: 3 }),
      // No card of the epoch; a card of the epoch under another key; a key that is another epoch's.
      said(ben, ana, { epoch: 9 }),
      said(ben, ana, { epoch: 4, key: "forged" }),
      said(ben, ana, { epoch: 1, key: "newest" }),
    ];
    expect(await checksOf(backend, await report(backend, ana, withEvidence(ben, items)))).toEqual([
      "current",
      ["earlier", turned],
      ["rotated", rotated],
      ["restarted", restarted],
      "unchecked",
      "unchecked",
      "unchecked",
    ]);
  });

  it("uses the card stored last when an epoch holds several that verify, and passes over one that doesn't", async () => {
    const backend = await started({ feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const restarted = START - DAY_MS;
    // A line started over: the epoch's card published again with the same keys. The first is replaced by the line, the second is the newest.
    await held(backend, ben, { epoch: 1, replaced: restarted, by: "line" });
    await held(backend, ben, { epoch: 1 });
    expect(await checksOf(backend, await report(backend, ana, withEvidence(ben, [said(ben, ana)])))).toEqual(["current"]);
    // An epoch whose newer card names another key: an item under the earlier key is checked under the earlier card, whatever refused it before.
    await held(backend, ana, { epoch: 2, salt: "old", replaced: restarted, by: "line" });
    await held(backend, ana, { epoch: 2, salt: "new" });
    const mine = [said(ana, ben, { epoch: 2, key: "old" }), said(ana, ben, { epoch: 2, key: "new" }), said(ana, ben, { epoch: 2, key: "neither" })];
    expect(await checksOf(backend, await report(backend, ana, withEvidence(ben, mine)))).toEqual([["restarted", restarted], "current", "unchecked"]);
  });

  it("is made against the history of the account the item names as from: the reporter's own for an item they sent", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    await held(backend, ana, { salt: "ana" });
    await held(backend, ben, { salt: "ben" });
    const items = [said(ana, ben, { key: "ana" }), said(ben, ana, { key: "ben" }), said(ana, ben, { key: "ben" }), said(ben, ana, { key: "ana" })];
    const answer = await report(backend, ana, withEvidence(ben, items));
    expect((await evidenceOf(backend, answer.json?.id))[0]?.items.map((item) => [item.mine, item.check])).toEqual([
      [true, "current"],
      [false, "current"],
      [true, "unchecked"],
      [false, "unchecked"],
    ]);
  });

  it("is by the backend's clock when the report comes, never by the item's at, and is never made again", async () => {
    const backend = await started({ feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const turned = START - DAY_MS;
    await held(backend, ben, { epoch: 1, replaced: turned, by: "rotation" });
    await held(backend, ben, { epoch: 2 });
    // An item that says it was signed long before the rotation, and one that says a time far ahead: the mark is the history's either way.
    const items = [said(ben, ana, { at: turned - 30 * DAY_MS }), said(ben, ana, { at: START + 365 * DAY_MS }), said(ben, ana, { epoch: 2, at: 0 })];
    const first = await report(backend, ana, withEvidence(ben, items));
    expect(await checksOf(backend, first)).toEqual([["rotated", turned], ["rotated", turned], "current"]);
    // The account's keys turn again. What was stored says what was so then; the same items sent now are marked as things are now.
    backend.clock.now += DAY_MS;
    await backend.pool.query("UPDATE api.peer_cards SET replaced = $2, by = 'card' WHERE user_id = $1 AND epoch = 2", [ben.user, backend.clock.now - 1]);
    await held(backend, ben, { epoch: 3 });
    expect((await act(backend, String(first.json?.id), "dismiss")).status).toBe(200);
    const second = await report(backend, await renewed(backend, ana), withEvidence(ben, items));
    expect(second.json?.id).not.toBe(first.json?.id);
    expect(await checksOf(backend, second)).toEqual([
      ["rotated", turned],
      ["rotated", turned],
      ["earlier", backend.clock.now - 1],
    ]);
    expect((await evidenceOf(backend, first.json?.id))[0]?.items.map((item) => item.check)).toEqual(["rotated", "rotated", "current"]);
  });

  it("can't be made once the history let a card go: 90 days after it was replaced, swept or not", async () => {
    const backend = await started({ feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const kept = START - PERSON_LIMITS.keptMs + 1;
    await held(backend, ben, { epoch: 1, stored: 1, replaced: kept - 1, by: "card" });
    await held(backend, ben, { epoch: 2, stored: 2, replaced: kept, by: "card" });
    await held(backend, ben, { epoch: 3 });
    const items = [said(ben, ana, { epoch: 1 }), said(ben, ana, { epoch: 2 }), said(ben, ana, { epoch: 3 })];
    // The card replaced exactly 90 days ago is past its time though the sweep hasn't run; the one replaced a millisecond later still counts.
    expect(await checksOf(backend, await report(backend, ana, withEvidence(ben, items)))).toEqual(["unchecked", ["earlier", kept], "current"]);
    expect(await sweepPersonRecords(backend.pool, backend.clock.now)).toBe(1);
    expect(await checksOf(backend, await report(backend, ana, withEvidence(ben, items)))).toEqual(["unchecked", ["earlier", kept], "current"]);
    backend.clock.now += 1;
    expect(await sweepPersonRecords(backend.pool, backend.clock.now)).toBe(1);
    expect((await act(backend, String(reportsOf(await review(backend, "GET", "/v1/ops/reports"))[0]?.id), "dismiss")).status).toBe(200);
    expect(await checksOf(backend, await report(backend, ana, withEvidence(ben, items)))).toEqual(["unchecked", "unchecked", "current"]);
  });

  it("tries every signing key the epoch held, at most 4: an item under the oldest of 4 keys is found", async () => {
    const core = new FakeCore("local");
    const backend = await started({ core, feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const restarted = START - DAY_MS;
    // 4 keys in one epoch, the oldest first; the newest key's card republished, its last copy the newest card.
    for (const salt of ["key-0", "key-1", "key-2", "key-3", "key-3"]) {
      await held(backend, ben, { salt, replaced: restarted, by: "line" });
    }
    await held(backend, ben, { salt: "key-3" });
    const before = core.itemChecks;
    const items = [said(ben, ana, { key: "key-0" }), said(ben, ana, { key: "key-3" }), said(ben, ana, { key: "key-9" })];
    expect(await checksOf(backend, await report(backend, ana, withEvidence(ben, items)))).toEqual([["restarted", restarted], "current", "unchecked"]);
    // One card a key, the newest first: the oldest key's item takes all 4, the newest's 1, and a key the epoch never held all 4.
    expect(core.itemChecks - before).toBe(4 + 1 + 4);
  });

  it("still finds the real item when the account republished another key's card 20 times after it", async () => {
    const core = new FakeCore("local");
    const backend = await started({ core, feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const restarted = START - DAY_MS;
    await held(backend, ben, { salt: "real", stored: restarted - 1, replaced: restarted, by: "line" });
    for (let made = 0; made < 20; made += 1) {
      await held(backend, ben, { salt: "cover", stored: restarted + made, ...(made === 19 ? {} : { replaced: restarted + made + 1, by: "line" }) });
    }
    const before = core.itemChecks;
    expect(await checksOf(backend, await report(backend, ana, withEvidence(ben, [said(ben, ana, { key: "real" })])))).toEqual([["restarted", restarted]]);
    expect(core.itemChecks - before).toBe(2);
  });

  it("reads the key of a card stored before 1.74 from its bytes, and joins it to the cards of the same key stored since", async () => {
    const core = new FakeCore("local");
    const backend = await started({ core, feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const restarted = START - DAY_MS;
    await held(backend, ben, { salt: "old", replaced: restarted - 2, by: "line", before174: true });
    await held(backend, ben, { salt: "new", replaced: restarted - 1, by: "line", before174: true });
    await held(backend, ben, { salt: "new", replaced: restarted, by: "line" });
    await held(backend, ben, { salt: "newest" });
    const before = core.itemChecks;
    const items = [said(ben, ana, { key: "old" }), said(ben, ana, { key: "new" })];
    expect(await checksOf(backend, await report(backend, ana, withEvidence(ben, items)))).toEqual([
      ["restarted", restarted - 2],
      ["restarted", restarted],
    ]);
    // 3 keys: "newest", "new" (its two cards one key, the one stored last used) and "old".
    expect(core.itemChecks - before).toBe(3 + 2);
  });

  it("costs one check of an item whether or not the account or a card of its epoch exists", async () => {
    const core = new FakeCore("local");
    const backend = await started({ core, feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    await held(backend, ben, { epoch: 1 });
    const nobody = encodeBase64url(new Uint8Array(32).fill(0xee));
    const checksFor = async (about: Person | string, items: readonly Uint8Array[]) => {
      const before = core.itemChecks;
      expect((await report(backend, ana, withEvidence(about, items))).json?.evidence).toBe("kept");
      return core.itemChecks - before;
    };
    // A forged item under a card that exists, under an epoch with no card, and of an account the backend doesn't hold.
    expect(await checksFor(ben, [said(ben, ana, { key: "forged" })])).toBe(1);
    expect(await checksFor(ben, [said(ben, ana, { epoch: 7, key: "forged" })])).toBe(1);
    expect(await checksFor(nobody, [said(nobody, ana, { key: "forged" })])).toBe(1);
    expect(await checksFor(nobody, [said(nobody, ana), said(nobody, ana, { epoch: 2 }), said(ana, nobody)])).toBe(3);
  });
});

describe("folding", () => {
  it("keeps each entry's own evidence while the report's is at most 4194304 bytes together, and stores an entry past that without it", async () => {
    const core = new FakeCore("local");
    const backend = await started({ core, feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    await held(backend, ben);
    const seventeen = Array.from({ length: 17 }, () => sized(ben, ana, EVIDENCE_LIMITS.itemBytes));
    const full = [...seventeen, sized(ben, ana, EVIDENCE_LIMITS.bytes - 17 * EVIDENCE_LIMITS.itemBytes)];
    const one = said(ben, ana);
    const ids = new Set<unknown>();
    // Three entries of 1048576 bytes, then one a single small item short of the fourth, then the small item: 4194304 exactly.
    const short = [...seventeen, sized(ben, ana, (full[17]?.length ?? 0) - one.length)];
    for (const items of [full, full, full, short, [one]]) {
      backend.clock.now += 1000;
      const answer = await report(backend, ana, withEvidence(ben, items));
      expect([answer.status, answer.json?.evidence]).toEqual([200, "kept"]);
      ids.add(answer.json?.id);
    }
    expect(ids.size).toBe(1);
    const total = async () =>
      Number((await backend.pool.query("SELECT sum(octet_length(item))::int AS n FROM api.person_report_evidence WHERE user_id = $1", [ana.user])).rows[0].n);
    expect(await total()).toBe(EVIDENCE_LIMITS.reportBytes);
    // A byte past: the entry is stored, with its note, and its evidence isn't.
    backend.clock.now += 1000;
    const checked = core.itemChecks;
    const past = await report(backend, ana, withEvidence(ben, [one], { note: "one more" }));
    expect([past.status, past.json]).toEqual([200, { id: [...ids][0], at: backend.clock.now, evidence: "dropped" }]);
    // Dropped evidence is never checked.
    expect(core.itemChecks).toBe(checked);
    expect(await total()).toBe(EVIDENCE_LIMITS.reportBytes);
    const listed = reportsOf(await review(backend, "GET", "/v1/ops/reports"))[0];
    expect(listed?.entries.map((entry) => (entry as { evidence?: number }).evidence)).toEqual([18, 18, 18, 18, 1, undefined]);
    expect(listed?.entries.at(-1)).toMatchObject({ note: "one more" });
    expect((await evidenceOf(backend, past.json?.id)).map((entry) => entry.items.length)).toEqual([18, 18, 18, 18, 1]);
    // A new report, once this one is closed, has its own 4194304.
    expect((await act(backend, String(past.json?.id), "dismiss")).status).toBe(200);
    expect((await report(backend, ana, withEvidence(ben, [one]))).json?.evidence).toBe("kept");
  });

  it("drops evidence that comes with a repeat past the report's 50 entries, of which only the time is stored", async () => {
    const core = new FakeCore("local");
    const backend = await started({ core, feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const one = said(ben, ana);
    for (let sent = 0; sent < PERSON_REPORT_ENTRIES; sent += 1) {
      expect((await report(backend, ana, sent === 0 ? withEvidence(ben, [one]) : personReport(ben))).status).toBe(200);
    }
    const checked = core.itemChecks;
    const past = await report(backend, ana, withEvidence(ben, [one, one]));
    expect([past.status, past.json?.evidence]).toEqual([200, "dropped"]);
    expect(core.itemChecks).toBe(checked);
    expect(await stored(backend)).toBe(1);
    expect(await rowsOf(backend, "person_report_entries", ana.user)).toBe(PERSON_REPORT_ENTRIES + 1);
  });
});

describe("get_evidence", () => {
  it("answers a report's entries that carry evidence, in order, each item as sent with its check, mine and replaced", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const turned = START - DAY_MS;
    await held(backend, ben, { epoch: 1, replaced: turned, by: "card" });
    await held(backend, ben, { epoch: 2 });
    const first = [said(ben, ana, { epoch: 2, words: "one" }), said(ana, ben, { words: "two" }), said(ben, ana, { words: "three" })];
    const id = (await report(backend, ana, withEvidence(ben, first))).json?.id;
    backend.clock.now += 5000;
    expect((await report(backend, ana, personReport(ben, { note: "no evidence this time" }))).json).toEqual({ id, at: START + 5000 });
    backend.clock.now += 5000;
    // The same item again is stored again: the backend counts none.
    const again = [first[0] ?? new Uint8Array(), first[0] ?? new Uint8Array()];
    expect((await report(backend, ana, withEvidence(ben, again))).json).toEqual({ id, at: START + 10_000, evidence: "kept" });
    const answer = await review(backend, "GET", `/v1/ops/reports/${String(id)}/evidence?reviewer=${READER}`);
    expect([answer.status, answer.json]).toEqual([
      200,
      {
        entries: [
          {
            at: START,
            items: [
              { item: encodeBase64url(first[0] ?? new Uint8Array()), check: "current", mine: false },
              { item: encodeBase64url(first[1] ?? new Uint8Array()), check: "unchecked", mine: true },
              { item: encodeBase64url(first[2] ?? new Uint8Array()), check: "earlier", mine: false, replaced: turned },
            ],
          },
          {
            at: START + 10_000,
            items: again.map((item) => ({ item: encodeBase64url(item), check: "current", mine: false })),
          },
        ],
      },
    ]);
    // The queue counts an entry's items and holds none of them.
    const listed = await review(backend, "GET", "/v1/ops/reports");
    expect(reportsOf(listed)[0]?.entries).toEqual([
      { target: "person", reason: "harassment", at: START, evidence: 3 },
      { target: "person", reason: "harassment", note: "no evidence this time", at: START + 5000 },
      { target: "person", reason: "harassment", at: START + 10_000, evidence: 2 },
    ]);
    expect(JSON.stringify(listed.json)).not.toContain(encodeBase64url(first[0] ?? new Uint8Array()));
  });

  it("is the review page's alone, and no other route serves evidence", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const id = String((await report(backend, ana, withEvidence(ben, [said(ben, ana)]))).json?.id);
    const target = `/v1/ops/reports/${id}/evidence?reviewer=${READER}`;
    for (const who of [ana, ben]) {
      const answer = await backend.send({ method: "GET", target, headers: [bearer(who.token)] });
      expect([answer.status, answer.json]).toEqual([403, { error: "caller_not_allowed" }]);
    }
    for (const key of ["edge-1", "keyrelease-1"]) {
      const answer = await backend.send(serviceRequest(backend, { method: "GET", target, account: ana.account, key }));
      expect([answer.status, answer.json], key).toEqual([403, { error: "caller_not_allowed" }]);
    }
    expect((await review(backend, "GET", target)).status).toBe(200);
    expect((await review(backend, "GET", `${target}&limit=1`)).json).toEqual({ error: "invalid_request" });
    // The reviewer is required, as b64u of their address: none, and the address as it is, are refused before anything is read.
    expect((await review(backend, "GET", `/v1/ops/reports/${id}/evidence`)).json).toEqual({ error: "invalid_request" });
    expect((await review(backend, "GET", `/v1/ops/reports/${id}/evidence?reviewer=reviewer`)).json).toEqual({ error: "invalid_request" });
    expect(await reads(backend)).toHaveLength(1);
    expect((await review(backend, "POST", target, {})).json).toEqual({ error: "not_found" });
  });

  it("records each read with the reviewer, the report, its account and the time, and nothing of the evidence", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const item = said(ben, ana, { words: "a line nobody should find in a record" });
    const id = String((await report(backend, ana, withEvidence(ben, [item]))).json?.id);
    backend.clock.now += 7000;
    expect((await review(backend, "GET", `/v1/ops/reports/${id}/evidence?reviewer=${READER}`)).status).toBe(200);
    const records = await backend.pool.query("SELECT * FROM api.review_records");
    expect(records.rows).toEqual([
      {
        report: id,
        account: Buffer.from(ben.account),
        action: "read",
        reason: null,
        reviewer: "reviewer@example.com",
        note: null,
        at: START + 7000,
        closing: null,
      },
    ]);
    const recorded = JSON.stringify(records.rows, (_, value) => (value?.type === "Buffer" ? Buffer.from(value.data).toString("base64url") : value));
    expect(recorded).not.toContain("a line nobody");
    expect(recorded).not.toContain(encodeBase64url(item));
    // A report the backend doesn't keep records no read.
    expect((await review(backend, "GET", `/v1/ops/reports/AAAAAAAAAAAAAAAAAAAAAA/evidence?reviewer=${READER}`)).status).toBe(404);
    expect(await reads(backend)).toHaveLength(1);
  });

  it("answers report_not_found for a report that isn't a person report or isn't kept, and serves a closed one until it is deleted", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const evidence = (of: unknown) => review(backend, "GET", `/v1/ops/reports/${String(of)}/evidence?reviewer=${READER}`);
    const missing = [404, { error: "report_not_found" }];
    const unknown = await evidence("AAAAAAAAAAAAAAAAAAAAAA");
    expect([unknown.status, unknown.json]).toEqual(missing);
    // A report to the team has an id of the same form, and is no person report.
    const reply = await report(backend, ana, { kind: "reply", reason: "other", reply: "Hi" });
    const toTeam = await evidence(reply.json?.id);
    expect([toTeam.status, toTeam.json]).toEqual(missing);
    // A person report with no evidence answers no entries.
    const bare = await report(backend, ben, personReport(ana));
    expect((await evidence(bare.json?.id)).json).toEqual({ entries: [] });
    const id = (await report(backend, ana, withEvidence(ben, [said(ben, ana)]))).json?.id;
    expect((await act(backend, String(id), "warn")).status).toBe(200);
    expect((await evidence(id)).json?.entries).toHaveLength(1);
    // 90 days after its newest entry the report goes, and its evidence with it.
    backend.clock.now += PERSON_REPORT_KEEP_MS;
    expect(await sweepPersonReports(backend.pool, backend.clock.now)).toBe(0);
    expect(await stored(backend)).toBe(1);
    backend.clock.now += 1;
    await sweepPeople(backend.pool, backend.clock.now);
    expect(await stored(backend)).toBe(0);
    const gone = await evidence(id);
    expect([gone.status, gone.json]).toEqual(missing);
  });
});

describe("evidence and a deleted account (rule 121)", () => {
  const purge = async (backend: TestBackend, who: Person) => {
    await backend.pool.query(
      "INSERT INTO api.deletions (user_id, proof, device, requested, due) VALUES ($1, '\\x01', '\\x00000000000000000000000000000001', $2, $2)",
      [who.user, backend.clock.now],
    );
    expect((await backend.purge()).purged).toBe(1);
  };

  it("goes with the reporter, and stays with the report when the reported account is deleted", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const cy = await person(backend, "dev-c");
    await held(backend, ben);
    const fromAna = String((await report(backend, ana, withEvidence(ben, [said(ben, ana)]))).json?.id);
    const fromCy = String((await report(backend, cy, withEvidence(ben, [said(ben, cy), said(cy, ben)]))).json?.id);
    expect(await stored(backend)).toBe(3);
    // The reported account is deleted: the reports about it are the reporters', and keep their evidence and the checks made then.
    await purge(backend, ben);
    expect(await stored(backend)).toBe(3);
    expect((await evidenceOf(backend, fromAna))[0]?.items.map((item) => item.check)).toEqual(["current"]);
    // Its cards went with it, so nothing of it can be checked from now on.
    backend.clock.now += 1000;
    expect((await report(backend, ana, withEvidence(ben, [said(ben, ana)]))).json?.evidence).toBe("kept");
    expect((await evidenceOf(backend, fromAna)).map((entry) => entry.items.map((item) => item.check))).toEqual([["current"], ["unchecked"]]);
    // A reporter is deleted: their reports and the evidence in them go, and nobody else's.
    await purge(backend, ana);
    expect(await rowsOf(backend, "person_report_evidence", ana.user)).toBe(0);
    expect(await rowsOf(backend, "person_report_evidence", cy.user)).toBe(2);
    expect((await review(backend, "GET", `/v1/ops/reports/${fromAna}/evidence?reviewer=${READER}`)).json).toEqual({ error: "report_not_found" });
    expect(await evidenceOf(backend, fromCy)).toHaveLength(1);
  });
});

describe("what is said of evidence outside the review page", () => {
  it("is nothing: no log line and no notice holds an item, a check, or that a report carried any", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    await held(backend, ben);
    const items = [said(ben, ana), said(ana, ben, { key: "forged" })];
    const kept = await report(backend, ana, withEvidence(ben, items, { note: "see what they sent" }));
    expect(kept.json?.evidence).toBe("kept");
    expect((await report(backend, ana, withEvidence(ben, [said(ana, ana)]))).json).toEqual({ error: "evidence_invalid" });
    expect((await review(backend, "GET", `/v1/ops/reports/${String(kept.json?.id)}/evidence?reviewer=${READER}`)).status).toBe(200);
    // A request line names its route and its code, as every request line does (rule 190): `get_evidence` and `evidence_invalid` are names.
    // Nothing else may say the word.
    const outside = JSON.stringify({ mail: backend.emails, logged: backend.logged }).replaceAll(/"(get_evidence|evidence_invalid)"/g, '""');
    for (const item of items) {
      expect(outside).not.toContain(encodeBase64url(item));
      expect(outside).not.toContain(Buffer.from(item).toString("hex"));
    }
    for (const word of [WORDS, "evidence", "unchecked", "current", "okay", "kept", "forged", ben.id, String(kept.json?.id)]) {
      expect(outside, word).not.toContain(word);
    }
    // The stored report's line is as it was before 1.74: its target, its reason and whether it has a note.
    expect(backend.logged.filter((line) => line.event === "feedback.received").map((line) => line.fields)).toEqual([
      { kind: "person", target: "person", reason: "harassment", note: true },
    ]);
    expect(backend.emails.filter((mail) => String(mail.subject).startsWith("Sylo report"))).toHaveLength(1);
  });
});
