// Rule 242 against the real backend with the fake core: the review action `close`, naming the group the reviewer saw, for a report with a kept entry of
// that group's evidence holding a message from the reported person; the group kept on its resolution record; the edge asked once the action has
// committed, without the answer waiting for it, and then at growing gaps until it answers that the group is closed or that chats aren't open there, and
// the name kept only until then; and no word of the group outside the record. The edge is a stand-in that answers as it is told (edge-close.test.ts has
// the call itself).
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Closed, EdgeClose } from "../edge-close.ts";
import { emailSignIn, START, startBackend, type TestBackend } from "../test/backend.ts";
import { type FakeTalkCard, fakeChatMessage, fakeDirectChat, fakeStatement, fakeStatementId, fakeTalkCard } from "../test/fake-core.ts";
import { deviceId, enroll } from "../test/fake-requests.ts";
import { act, type Person, person, personReport, report } from "../test/people.ts";
import { tryFalls } from "./group-close.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const groupOf = (fill: number): string => `g.${encodeBase64url(new Uint8Array(16).fill(fill))}`;
const GROUP = groupOf(5);
const OTHER_GROUP = groupOf(6);

/** A stand-in for the edge's `edge_close`: each group it was asked for, at the test's clock, answered with the next of `answers`, then `{}`. */
function standIn(backend: () => TestBackend, answers: (Closed | (() => Promise<Closed>))[] = []) {
  const asked: { readonly chat: string; readonly at: number }[] = [];
  const close: EdgeClose = async (chat) => {
    asked.push({ chat, at: backend().clock.now });
    const next = answers.shift() ?? { ok: true, answer: "closed" };
    return typeof next === "function" ? next() : next;
  };
  return { asked, close };
}

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b", "dev-c"], feedbackPerDay: 100, ...options });
  backends.push(backend);
  return backend;
}

/**
 * A signed-in person with a line the backend holds, one statement at 0 rotations: the identity that signs their talk cards, so a message under one of
 * their cards is marked `now` (rule 240).
 */
async function lined(backend: TestBackend, name: string): Promise<Person> {
  const who = await person(backend, name);
  const statement = fakeStatement({ account: who.id, n: 0, step: "first", seq: 0, at: START - DAY_MS, rotations: 0 });
  await backend.pool.query("INSERT INTO api.peer_lines (user_id, gen, n, id, statement, stored, replaced) VALUES ($1, 1, 0, $2, $3, $4, NULL)", [
    who.user,
    Buffer.from(fakeStatementId(statement)),
    Buffer.from(statement),
    START - DAY_MS,
  ]);
  return who;
}

/**
 * Ana's report about Ben, carrying a message of `chat` from `from` (Ben unless said) with its card: a group's unless a direct chat's name is given. The
 * card is the sender's own unless `card` says otherwise.
 */
async function reportFrom(backend: TestBackend, ana: Person, ben: Person, chat = GROUP, from: Person = ben, card: Partial<FakeTalkCard> = {}): Promise<string> {
  const message = fakeChatMessage({ chat, from: from.id, words: "you will regret this" });
  const body = personReport(ben, {
    chat: {
      name: chat,
      messages: [{ message: encodeBase64url(message), seq: 1 }],
      cards: [encodeBase64url(fakeTalkCard({ account: from.id, n: 1, ...card }))],
    },
    okay: true,
  });
  const answer = await report(backend, ana, body);
  expect([answer.status, answer.json?.evidence]).toEqual([200, "kept"]);
  return String(answer.json?.id);
}

/** A reviewer's close of the report, naming the group they saw. */
const closeOf = (backend: TestBackend, id: string, chat: string = GROUP) => act(backend, id, "close", "harassment", { chat });

async function recordsOf(backend: TestBackend) {
  const { rows } = await backend.pool.query("SELECT report, action, reason, reviewer, closing FROM api.review_records ORDER BY at, ctid");
  return rows;
}

async function closingOf(backend: TestBackend): Promise<readonly (string | null)[]> {
  return (await recordsOf(backend)).map((each) => each.closing);
}

async function closedOf(backend: TestBackend, id: string) {
  const { rows } = await backend.pool.query("SELECT closed, closed_at FROM api.person_reports WHERE id = $1", [id]);
  return rows[0];
}

const closeLines = (backend: TestBackend) => backend.logged.filter((each) => each.event === "review.close").map((each) => each.fields);

describe("tryFalls", () => {
  it("counts the tries after the action's own at gaps of 1, 2, 4, 8, 16 and 32 minutes, then hourly", () => {
    const tries: number[] = [];
    for (let minute = 1; minute <= 250; minute += 1) {
      if (tryFalls((minute - 1) * MINUTE_MS, minute * MINUTE_MS)) {
        tries.push(minute);
      }
    }
    expect(tries).toEqual([1, 3, 7, 15, 31, 63, 123, 183, 243]);
    expect(tryFalls(-MINUTE_MS, 0)).toBe(false);
    expect(tryFalls(2 * MINUTE_MS, 2 * MINUTE_MS + 59_999)).toBe(false);
    // A pass held back past a try asks once, whenever it runs.
    expect(tryFalls(4 * MINUTE_MS, 20 * MINUTE_MS)).toBe(true);
    expect(tryFalls(63 * MINUTE_MS, 122 * MINUTE_MS)).toBe(false);
    expect(tryFalls(363 * MINUTE_MS, 423 * MINUTE_MS)).toBe(true);
  });
});

describe("post_review's close (rule 242)", () => {
  it("closes the report, keeps the group on its record, asks the edge once it has committed, and forgets the group when the edge closed it", async () => {
    let backend: TestBackend | undefined;
    const edge = standIn(() => backend as TestBackend);
    backend = await started({ close: edge.close });
    const [ana, ben] = [await lined(backend, "dev-a"), await lined(backend, "dev-b")];
    const id = await reportFrom(backend, ana, ben);
    const answer = await act(backend, id, "close", "harassment", { chat: GROUP, note: "threats in the group" });
    expect([answer.status, answer.json]).toEqual([200, { id, action: "close", at: START }]);
    expect(await closedOf(backend, id)).toEqual({ closed: "close", closed_at: START });
    await vi.waitFor(async () => expect(await closingOf(backend as TestBackend)).toEqual([null]));
    expect(edge.asked).toEqual([{ chat: GROUP, at: START }]);
    expect(await recordsOf(backend)).toEqual([{ report: id, action: "close", reason: "harassment", reviewer: "reviewer@example.com", closing: null }]);
    // Nothing is left to ask for, and a closed report takes no other action.
    expect(await backend.closes()).toBe(0);
    expect((await closeOf(backend, id)).json).toEqual({ error: "report_closed" });
    // No line holds the group's name, the report's id or either account.
    const logged = JSON.stringify(backend.logged);
    for (const word of [GROUP, id, ana.id, ben.id]) {
      expect(logged, word).not.toContain(word);
    }
    expect(backend.logged.filter((each) => each.event.startsWith("review.")).map((each) => [each.event, each.fields])).toEqual([
      ["review.action", { action: "close", reason: "harassment" }],
      ["review.close", { outcome: "closed" }],
    ]);
  });

  it("answers without waiting for an edge that doesn't answer, and the passes carry on from there", async () => {
    let backend: TestBackend | undefined;
    let release: (closed: Closed) => void = () => undefined;
    const hanging = () => new Promise<Closed>((resolve) => (release = resolve));
    const edge = standIn(() => backend as TestBackend, [hanging]);
    backend = await started({ close: edge.close });
    const [ana, ben] = [await lined(backend, "dev-a"), await lined(backend, "dev-b")];
    const id = await reportFrom(backend, ana, ben);
    const answer = await closeOf(backend, id);
    expect([answer.status, answer.json]).toEqual([200, { id, action: "close", at: START }]);
    expect(edge.asked).toHaveLength(1);
    expect(await closingOf(backend)).toEqual([GROUP]);
    release({ ok: false, status: 0 });
    await vi.waitFor(() => expect(closeLines(backend as TestBackend)).toEqual([{ outcome: "failed", status: 0 }]));
    backend.clock.now += MINUTE_MS;
    expect(await backend.closes()).toBe(1);
    expect(await closingOf(backend)).toEqual([null]);
  });

  it("is invalid_request without a group's evidence or without naming one, after report_not_found and report_closed, and changes nothing", async () => {
    let backend: TestBackend | undefined;
    const edge = standIn(() => backend as TestBackend);
    backend = await started({ close: edge.close });
    const [ana, ben, cy] = [await lined(backend, "dev-a"), await lined(backend, "dev-b"), await lined(backend, "dev-c")];
    expect((await closeOf(backend, "A".repeat(22))).json).toEqual({ error: "report_not_found" });
    const plain = String((await report(backend, ana, personReport(ben))).json?.id);
    const direct = await reportFrom(backend, cy, ben, fakeDirectChat(Buffer.from(cy.id, "base64url"), Buffer.from(ben.id, "base64url")));
    for (const id of [plain, direct]) {
      const answer = await closeOf(backend, id);
      expect([answer.status, answer.json]).toEqual([400, { error: "invalid_request" }]);
      expect(await closedOf(backend, id)).toEqual({ closed: null, closed_at: null });
    }
    const grouped = await reportFrom(backend, ana, cy);
    for (const extra of [{}, { chat: `d.${encodeBase64url(new Uint8Array(32))}` }, { chat: GROUP.slice(0, 23) }]) {
      expect((await act(backend, grouped, "close", "harassment", extra)).json, JSON.stringify(extra)).toEqual({ error: "invalid_request" });
    }
    expect((await act(backend, grouped, "dismiss", "harassment", { chat: GROUP })).json).toEqual({ error: "invalid_request" });
    expect((await act(backend, plain, "dismiss")).status).toBe(200);
    expect((await closeOf(backend, plain)).json).toEqual({ error: "report_closed" });
    expect(await recordsOf(backend)).toHaveLength(1);
    expect(edge.asked).toEqual([]);
  });

  it("closes only the group the reviewer names, if a kept entry of it holds a message from the reported person", async () => {
    let backend: TestBackend | undefined;
    const edge = standIn(() => backend as TestBackend);
    backend = await started({ close: edge.close });
    const [ana, ben] = [await lined(backend, "dev-a"), await lined(backend, "dev-b")];
    const id = await reportFrom(backend, ana, ben, OTHER_GROUP);
    backend.clock.now += MINUTE_MS;
    // Entries the reporter adds while the reviewer reads: one of a group the reviewer didn't see, and one of the reporter's own words alone.
    expect(await reportFrom(backend, ana, ben, GROUP)).toBe(id);
    expect(await reportFrom(backend, ana, ben, groupOf(7), ana)).toBe(id);
    for (const chat of [groupOf(7), groupOf(8)]) {
      const answer = await closeOf(backend, id, chat);
      expect([answer.status, answer.json], chat).toEqual([400, { error: "invalid_request" }]);
    }
    expect((await closeOf(backend, id, OTHER_GROUP)).status).toBe(200);
    await vi.waitFor(() => expect(edge.asked.map((each) => each.chat)).toEqual([OTHER_GROUP]));
  });

  it("takes no message whose card wasn't checked against the reported person's line: a card the reporter made up, or a person with no line", async () => {
    let backend: TestBackend | undefined;
    const edge = standIn(() => backend as TestBackend);
    backend = await started({ close: edge.close });
    const [ana, ben] = [await lined(backend, "dev-a"), await lined(backend, "dev-b")];
    // Ana makes up a card for Ben's account, signed with a key of her own, and signs a message of the group with it.
    const id = await reportFrom(backend, ana, ben, GROUP, ben, { signer: "ana's own key" });
    const forged = await closeOf(backend, id);
    expect([forged.status, forged.json]).toEqual([400, { error: "invalid_request" }]);
    expect(await closedOf(backend, id)).toEqual({ closed: null, closed_at: null });
    // A message under Ben's own card, which his line's identity signed, is taken.
    expect(await reportFrom(backend, ana, ben, GROUP)).toBe(id);
    expect((await closeOf(backend, id)).status).toBe(200);
    // Cy has no line the backend holds: nothing of his can be checked, so no group is closed on his messages.
    const cy = await person(backend, "dev-c");
    const unlined = await reportFrom(backend, ana, cy, OTHER_GROUP);
    expect((await closeOf(backend, unlined, OTHER_GROUP)).json).toEqual({ error: "invalid_request" });
    await vi.waitFor(() => expect(edge.asked.map((each) => each.chat)).toEqual([GROUP]));
  });

  it("asks again at growing gaps while the edge doesn't answer, and ends at not_available", async () => {
    let backend: TestBackend | undefined;
    const failing = (count: number): Closed[] => Array.from({ length: count }, () => ({ ok: false, status: 503 }));
    const edge = standIn(() => backend as TestBackend, [...failing(8), { ok: true, answer: "not_available" }]);
    backend = await started({ close: edge.close });
    const [ana, ben] = [await lined(backend, "dev-a"), await lined(backend, "dev-b")];
    const id = await reportFrom(backend, ana, ben);
    // The process ran a pass before the action, as the minute's sweep does.
    expect(await backend.closes()).toBe(0);
    expect((await closeOf(backend, id)).status).toBe(200);
    await vi.waitFor(() => expect(closeLines(backend as TestBackend)).toHaveLength(1));
    expect(await closingOf(backend)).toEqual([GROUP]);
    const ended: number[] = [];
    for (let minute = 1; minute <= 200; minute += 1) {
      backend.clock.now = START + minute * MINUTE_MS;
      if ((await backend.closes()) > 0) {
        ended.push(minute);
      }
    }
    expect(edge.asked.map((each) => (each.at - START) / MINUTE_MS)).toEqual([0, 1, 3, 7, 15, 31, 63, 123, 183]);
    expect(ended).toEqual([183]);
    expect(await closingOf(backend)).toEqual([null]);
    expect(closeLines(backend)).toEqual([...Array.from({ length: 8 }, () => ({ outcome: "failed", status: 503 })), { outcome: "not_available" }]);
  });

  it("asks for every kept group on a process's first pass, once for a group two reports closed, and forgets it on both records", async () => {
    let backend: TestBackend | undefined;
    const edge = standIn(
      () => backend as TestBackend,
      [
        { ok: false, status: 0 },
        { ok: false, status: 0 },
      ],
    );
    backend = await started({ close: edge.close });
    const [ana, ben, cy] = [await lined(backend, "dev-a"), await lined(backend, "dev-b"), await lined(backend, "dev-c")];
    const [first, second] = [await reportFrom(backend, ana, ben), await reportFrom(backend, cy, ben)];
    expect((await closeOf(backend, first)).status).toBe(200);
    expect((await closeOf(backend, second)).status).toBe(200);
    await vi.waitFor(() => expect(closeLines(backend as TestBackend)).toHaveLength(2));
    expect(await closingOf(backend)).toEqual([GROUP, GROUP]);
    await backend.restart();
    backend.clock.now += 10_000;
    expect(await backend.closes()).toBe(1);
    expect(edge.asked.map((each) => each.chat)).toEqual([GROUP, GROUP, GROUP]);
    expect(await closingOf(backend)).toEqual([null, null]);
  });

  it("goes on to the next group when asking for one throws, and asks for that one again at its next try", async () => {
    let backend: TestBackend | undefined;
    const asked: string[] = [];
    let phase: "action" | "throws" | "later" = "action";
    const close: EdgeClose = async (chat) => {
      asked.push(chat);
      if (phase === "action") {
        return { ok: false, status: 503 };
      }
      if (phase === "throws" && chat === GROUP) {
        throw new Error("the edge's answer broke");
      }
      return { ok: true, answer: "closed" };
    };
    backend = await started({ close });
    const [ana, ben] = [await lined(backend, "dev-a"), await lined(backend, "dev-b")];
    const [first, second] = [await reportFrom(backend, ana, ben), await reportFrom(backend, ben, ana, OTHER_GROUP)];
    expect(await backend.closes()).toBe(0);
    expect((await closeOf(backend, first)).status).toBe(200);
    expect((await closeOf(backend, second, OTHER_GROUP)).status).toBe(200);
    await vi.waitFor(() => expect(closeLines(backend as TestBackend)).toHaveLength(2));
    phase = "throws";
    backend.clock.now += MINUTE_MS;
    expect(await backend.closes()).toBe(1);
    expect(asked.slice(2).sort()).toEqual([GROUP, OTHER_GROUP].sort());
    expect(await closingOf(backend)).toEqual([GROUP, null]);
    expect(closeLines(backend).slice(2)).toEqual(expect.arrayContaining([{ outcome: "failed", status: 0 }, { outcome: "closed" }]));
    // The next try of the one that threw is 3 minutes after its action.
    phase = "later";
    backend.clock.now += MINUTE_MS;
    expect(await backend.closes()).toBe(0);
    backend.clock.now += MINUTE_MS;
    expect(await backend.closes()).toBe(1);
    expect(asked.slice(4)).toEqual([GROUP]);
    expect(await closingOf(backend)).toEqual([null, null]);
  });

  it("reads only the groups whose try is due, so many stuck ones never hold back a newer one", async () => {
    let backend: TestBackend | undefined;
    const edge = standIn(() => backend as TestBackend, [{ ok: false, status: 503 }]);
    backend = await started({ close: edge.close });
    const [ana, ben] = [await lined(backend, "dev-a"), await lined(backend, "dev-b")];
    expect(await backend.closes()).toBe(0);
    // 150 groups closed 10 days and 30 minutes ago that the edge never answered for: none of them has a try in the next minute.
    for (let n = 0; n < 150; n += 1) {
      await backend.pool.query(
        "INSERT INTO api.review_records (report, account, action, reason, reviewer, at, closing) VALUES ($1, $2, 'close', 'spam', 'r@x', $3, $4)",
        [
          encodeBase64url(new Uint8Array(16).fill(n)),
          Buffer.from(ben.account),
          START - 10 * DAY_MS - 30 * MINUTE_MS,
          `g.${encodeBase64url(Buffer.from(`stuck-group-${String(n).padStart(4, "0")}`))}`,
        ],
      );
    }
    const id = await reportFrom(backend, ana, ben);
    expect((await closeOf(backend, id)).status).toBe(200);
    await vi.waitFor(() => expect(edge.asked).toHaveLength(1));
    backend.clock.now += MINUTE_MS;
    expect(await backend.closes()).toBe(1);
    expect(edge.asked.map((each) => each.chat)).toEqual([GROUP, GROUP]);
    // Past the hour the stuck ones' hourly try comes, all 150 of them, read a page at a time.
    backend.clock.now = START + 63 * MINUTE_MS;
    expect(await backend.closes()).toBe(150);
    expect(new Set(edge.asked.slice(2).map((each) => each.chat)).size).toBe(150);
  });

  it("keeps the group while the backend has no edge to ask, and says so without naming it", async () => {
    const backend = await started();
    const [ana, ben] = [await lined(backend, "dev-a"), await lined(backend, "dev-b")];
    const id = await reportFrom(backend, ana, ben);
    expect((await closeOf(backend, id)).status).toBe(200);
    expect(await backend.closes()).toBe(0);
    expect(await closingOf(backend)).toEqual([GROUP]);
    expect(closeLines(backend)).toEqual([
      { outcome: "waiting", groups: 1, reason: "edge_unconfigured" },
      { outcome: "waiting", groups: 1, reason: "edge_unconfigured" },
    ]);
  });

  it.each(["production", "standalone"] as const)(
    "is invalid_request on a %s deployment, where no chat is open, whatever a report holds",
    async (deployment) => {
      let backend: TestBackend | undefined;
      const edge = standIn(() => backend as TestBackend);
      backend = await started({ deployment, close: edge.close });
      const signedIn = async (name: string, address: string): Promise<Person> => {
        const signed = await emailSignIn(backend as TestBackend, address);
        const device = deviceId(name === "ana" ? 201 : 202);
        const account = await enroll(backend as TestBackend, signed, [device], name);
        return { ...signed, name, device, account, id: encodeBase64url(account) };
      };
      const [ana, ben] = [await signedIn("ana", "ana@example.com"), await signedIn("ben", "ben@example.com")];
      const id = String((await report(backend, ana, personReport(ben))).json?.id);
      // A group's evidence no request can store here, written straight to the table, still closes nothing.
      const evidence = encodeBase64url(new Uint8Array(16).fill(1));
      await backend.pool.query("UPDATE api.person_report_entries SET evidence = $2 WHERE report = $1", [id, evidence]);
      await backend.pool.query(
        "INSERT INTO api.person_report_chat_evidence (entry, n, report, user_id, chat, message, seq, card, checked, line, known, mine) " +
          "VALUES ($1, 0, $2, $3, $4, '\\x01', 1, '\\x01', 'current', 'now', true, false)",
        [evidence, id, ana.user, GROUP],
      );
      const answer = await closeOf(backend, id);
      expect([answer.status, answer.json]).toEqual([400, { error: "invalid_request" }]);
      expect(edge.asked).toEqual([]);
    },
  );
});
