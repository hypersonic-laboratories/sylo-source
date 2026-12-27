// Rule 240 against the real backend with the fake core: a chat's messages as a person report's evidence, with the reporter's okay and never beside rule
// 208's items; a report refused whole for anything that isn't of the direct chat of the two accounts, a card of a third account or one forged for neither
// among them; each message's marks, made from what the backend holds at its clock: the check under its card, the card's line, whether it stored the card;
// `get_evidence` answering them in their place among the entries; the report's 4194304 bytes; deletion with the report and the reporter; and no word of any
// of it outside the review page. The fake core stands for the crypto core's calls (a fake message passes under a fake talk card of its sender and number
// whose `salt` is its `key`, and the card was signed by the identity its `signed` or `signer` names).
import { CHAT_EVIDENCE_LIMITS, EVIDENCE_LIMITS } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { sweepPeople } from "../backend.ts";
import { emailSignIn, START, startBackend, type TestBackend } from "../test/backend.ts";
import {
  type FakeChatMessage,
  type FakeTalkCard,
  fakeChatMessage,
  fakeDirectChat,
  fakeItem,
  fakeStatement,
  fakeStatementId,
  fakeTalkCard,
} from "../test/fake-core.ts";
import { deviceId, enroll } from "../test/fake-requests.ts";
import { type Person, person, personReport, READER, report, review, rowsOf } from "../test/people.ts";
import { PERSON_REPORT_KEEP_MS } from "./person-reports.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const DAY_MS = 86_400_000;
const WORDS = "you will regret this";

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b", "dev-c"], ...options });
  backends.push(backend);
  return backend;
}

const accountOf = (who: Person): Uint8Array => decodeBase64url(who.id) ?? new Uint8Array();
const chatOf = (one: Person, other: Person): string => fakeDirectChat(accountOf(one), accountOf(other));

/** A talk card of `who`'s: number 1 at 0 rotations unless said. */
const cardOf = (who: Person, extra: Partial<FakeTalkCard> = {}): Uint8Array => fakeTalkCard({ account: who.id, n: 1, ...extra });

/** A message `from` wrote in the chat of `from` and `to`, under their card 1 at 0 rotations unless said. */
function message(from: Person, to: Person, extra: Partial<FakeChatMessage> = {}): Uint8Array {
  return fakeChatMessage({ chat: chatOf(from, to), from: from.id, rotations: 0, n: 1, words: WORDS, ...extra });
}

interface Sent {
  readonly message: Uint8Array;
  readonly seq?: number;
}

/** The `chat` member of a report about `about` from `by`: the messages in order, numbered from 1 unless said, and the cards. */
function chatMember(by: Person, about: Person, sent: readonly (Sent | Uint8Array)[], cards: readonly Uint8Array[], name = chatOf(by, about)) {
  return {
    name,
    messages: sent.map((each, index) => {
      const one = each instanceof Uint8Array ? { message: each } : each;
      return { message: encodeBase64url(one.message), seq: one.seq ?? index + 1 };
    }),
    cards: cards.map((card) => encodeBase64url(card)),
  };
}

const withChat = (by: Person, about: Person, sent: readonly (Sent | Uint8Array)[], cards: readonly Uint8Array[], extra: Record<string, unknown> = {}) =>
  personReport(about, { chat: chatMember(by, about, sent, cards), okay: true, ...extra });

/** A talk card the backend stored for `who`: replaced when said. */
async function stored(
  backend: TestBackend,
  who: Person,
  card: Uint8Array,
  at: { readonly rotations?: number; readonly n?: number; readonly replaced?: number } = {},
) {
  const { rotations = 0, n = 1, replaced = null } = at;
  await backend.pool.query("INSERT INTO api.talk_cards (user_id, rotations, n, card, stored, replaced) VALUES ($1, $2, $3, $4, $5, $6)", [
    who.user,
    rotations,
    n,
    Buffer.from(card),
    START - DAY_MS,
    replaced,
  ]);
}

/** A line of `who`'s, one statement for each count of rotations given, stored as the line now, or as one it started over at `replaced`. */
async function line(
  backend: TestBackend,
  who: Person,
  statements: readonly { readonly rotations: number; readonly identity?: string }[],
  replaced: number | null = null,
) {
  const gen = replaced === null ? 1 : 0;
  for (const [n, each] of statements.entries()) {
    const statement = fakeStatement({ account: who.id, n, step: n === 0 ? "first" : "rotate", seq: n, at: START - DAY_MS, ...each });
    await backend.pool.query("INSERT INTO api.peer_lines (user_id, gen, n, id, statement, stored, replaced) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
      who.user,
      gen,
      n,
      Buffer.from(fakeStatementId(statement)),
      Buffer.from(statement),
      START - DAY_MS,
      replaced,
    ]);
  }
}

interface ShownMessage {
  readonly message: string;
  readonly seq: number;
  readonly card: string;
  readonly mine: boolean;
  readonly check: string;
  readonly line: string;
  readonly known: boolean;
}

interface ShownEntry {
  readonly at: number;
  readonly items?: readonly unknown[];
  readonly chat?: { readonly name: string; readonly messages: readonly ShownMessage[] };
}

async function entriesOf(backend: TestBackend, id: unknown): Promise<readonly ShownEntry[]> {
  const answer = await review(backend, "GET", `/v1/ops/reports/${String(id)}/evidence?reviewer=${READER}`);
  expect(answer.status).toBe(200);
  return (answer.json?.entries ?? []) as readonly ShownEntry[];
}

/** The marks of each message of the newest entry, in the order sent. */
async function marksOf(backend: TestBackend, id: unknown): Promise<readonly unknown[]> {
  return ((await entriesOf(backend, id)).at(-1)?.chat?.messages ?? []).map(({ check, line: by, known, mine }) => [check, by, known, mine]);
}

const kept = async (backend: TestBackend) => Number((await backend.pool.query("SELECT count(*)::int AS n FROM api.person_report_chat_evidence")).rows[0].n);

describe("a chat's messages and the okay", () => {
  it("come together, never beside rule 208's items, and an okay is true", async () => {
    const backend = await started({ feedbackPerDay: 100 });
    const [ana, ben] = [await person(backend, "dev-a"), await person(backend, "dev-b")];
    const chat = chatMember(ana, ben, [message(ben, ana)], [cardOf(ben)]);
    const item = encodeBase64url(fakeItem({ from: ben.id, to: ana.id, epoch: 1 }));
    for (const extra of [{ chat }, { chat, okay: false }, { chat, evidence: [item], okay: true }, { chat: { ...chat, extra: 1 }, okay: true }]) {
      const answer = await report(backend, ana, personReport(ben, extra));
      expect([answer.status, answer.json], JSON.stringify(Object.keys(extra))).toEqual([400, { error: "invalid_request" }]);
    }
    expect(await rowsOf(backend, "person_reports", ana.user)).toBe(0);
    const answer = await report(backend, ana, personReport(ben, { chat, okay: true }));
    expect([answer.status, answer.json]).toEqual([200, { id: expect.any(String), at: START, evidence: "kept" }]);
    expect(await kept(backend)).toBe(1);
  });

  it("holds 1 to 21 messages of at most 20480 bytes, cards of at most 2048, and 1048576 bytes together", async () => {
    const backend = await started({ feedbackPerDay: 100 });
    const [ana, ben] = [await person(backend, "dev-a"), await person(backend, "dev-b")];
    const card = cardOf(ben);
    const send = async (sent: readonly Uint8Array[], cards: readonly Uint8Array[] = [card]) => {
      const answer = await report(backend, ana, withChat(ana, ben, sent, cards));
      return answer.status === 200 ? answer.json?.evidence : answer.json?.error;
    };
    const sized = (size: number) => {
      const bare = message(ben, ana);
      return message(ben, ana, { pad: size - bare.length });
    };
    expect(await send([])).toBe("invalid_request");
    const many = (count: number) => Array.from({ length: count }, (_, index) => message(ben, ana, { words: `message ${index}` }));
    expect(await send(many(CHAT_EVIDENCE_LIMITS.messages))).toBe("kept");
    expect(await send(many(CHAT_EVIDENCE_LIMITS.messages + 1))).toBe("invalid_request");
    expect(await send([sized(CHAT_EVIDENCE_LIMITS.messageBytes)])).toBe("kept");
    expect(await send([sized(CHAT_EVIDENCE_LIMITS.messageBytes + 1)])).toBe("invalid_request");
    expect(await send([message(ben, ana)], [])).toBe("invalid_request");
    // 21 messages of the most bytes are 430080: within the 1048576, so a chat's evidence never passes it with cards of 2048.
    expect(CHAT_EVIDENCE_LIMITS.messages * CHAT_EVIDENCE_LIMITS.messageBytes + 2 * CHAT_EVIDENCE_LIMITS.cardBytes).toBeLessThan(EVIDENCE_LIMITS.bytes);
  });
});

describe("a chat's evidence that isn't of the two accounts' chat", () => {
  it("refuses the whole report, evidence_invalid, and stores nothing of it: a third account's card, a forged one, and each other way", async () => {
    const backend = await started({ feedbackPerDay: 1 });
    const [ana, ben, cy] = [await person(backend, "dev-a"), await person(backend, "dev-b"), await person(backend, "dev-c")];
    const [good, card] = [message(ben, ana), cardOf(ben)];
    const refusals: Record<string, () => Record<string, unknown>> = {
      "the chat of the reporter and a third account": () => personReport(ben, { chat: chatMember(ana, ben, [good], [card], chatOf(ana, cy)), okay: true }),
      "another chat throughout, its name and every message": () =>
        personReport(ben, { chat: chatMember(ana, ben, [fakeChatMessage({ chat: chatOf(ana, cy), from: ben.id })], [card], chatOf(ana, cy)), okay: true }),
      "a message of another chat": () => withChat(ana, ben, [message(ben, cy)], [card]),
      "a message from a third account": () => withChat(ana, ben, [fakeChatMessage({ chat: chatOf(ana, ben), from: cy.id })], [cardOf(cy)]),
      "a third account's card": () => withChat(ana, ben, [good], [card, cardOf(cy)]),
      "a card made up for nobody's account": () => withChat(ana, ben, [good], [card, fakeTalkCard({ account: "not-an-account", n: 1 })]),
      "a message whose card isn't there": () => withChat(ana, ben, [message(ben, ana, { n: 2 })], [card]),
      "one message whose card isn't there beside one whose card is": () => withChat(ana, ben, [good, message(ben, ana, { n: 2 })], [card]),
      "the same card twice": () => withChat(ana, ben, [good], [card, cardOf(ben, { salt: "other" })]),
      "a card no message names": () => withChat(ana, ben, [good], [card, cardOf(ana)]),
      "a message the core refuses to decode": () => withChat(ana, ben, [message(ben, ana, { undecodable: "invalid_object" })], [card]),
      "no message at all": () => withChat(ana, ben, [new TextEncoder().encode("not a message")], [card]),
      "a bad one among good ones": () => withChat(ana, ben, [good, message(ana, ben), message(ben, cy)], [card, cardOf(ana)]),
      "the same message twice": () => withChat(ana, ben, [good, message(ana, ben), good], [card, cardOf(ana)]),
    };
    for (const [name, body] of Object.entries(refusals)) {
      const answer = await report(backend, ana, body());
      expect([answer.status, answer.json], name).toEqual([400, { error: "evidence_invalid" }]);
    }
    for (const table of ["person_reports", "person_report_entries", "person_report_chat_evidence"]) {
      expect(await rowsOf(backend, table, ana.user), table).toBe(0);
    }
    // Refused evidence used up nothing of the day's one report, and either person's messages are of the chat.
    const both = await report(backend, ana, withChat(ana, ben, [message(ana, ben), good], [cardOf(ana), card]));
    expect([both.status, both.json?.evidence]).toEqual([200, "kept"]);
    expect((await entriesOf(backend, both.json?.id))[0]?.chat?.messages.map((each) => each.mine)).toEqual([true, false]);
    // Past the day's limit evidence_invalid still comes first: it reads nothing stored.
    expect((await report(backend, ana, withChat(ana, ben, [message(ben, cy)], [card]))).json).toEqual({ error: "evidence_invalid" });
    expect((await report(backend, ana, withChat(ana, ben, [good], [card]))).json).toEqual({ error: "rate_limited" });
  });

  it.each(["production", "standalone"] as const)("is refused on a %s deployment, where no chat is open, before the day's limit", async (deployment) => {
    const backend = await started({ deployment, feedbackPerDay: 1 });
    // neither takes a dev sign-in: its people sign in by email
    const signedIn = async (name: string, address: string): Promise<Person> => {
      const signed = await emailSignIn(backend, address);
      const device = deviceId(name === "ana" ? 201 : 202);
      const account = await enroll(backend, signed, [device], name);
      return { ...signed, name, device, account, id: encodeBase64url(account) };
    };
    const [ana, ben] = [await signedIn("ana", "ana@example.com"), await signedIn("ben", "ben@example.com")];
    expect((await report(backend, ana, withChat(ana, ben, [message(ben, ana)], [cardOf(ben)]))).json).toEqual({ error: "evidence_invalid" });
    expect(await rowsOf(backend, "person_reports", ana.user)).toBe(0);
    // a report with nothing of a chat goes as before, and the refused one used up nothing of the day's one
    expect((await report(backend, ana, personReport(ben))).status).toBe(200);
    expect((await report(backend, ana, withChat(ana, ben, [message(ben, ana)], [cardOf(ben)]))).json).toEqual({ error: "evidence_invalid" });
  });

  it("is told after the reporter's own account", async () => {
    const backend = await started();
    const [ana, ben] = [await person(backend, "dev-a"), await person(backend, "dev-b")];
    expect((await report(backend, ana, withChat(ana, ana, [message(ben, ana)], [cardOf(ben)]))).json).toEqual({ error: "own_account" });
  });
});

describe("a group's messages (rule 243)", () => {
  /** A group's name: `g.` and base64url of 16 bytes. */
  const Group = `g.${encodeBase64url(new Uint8Array(16).fill(5))}`;
  const inGroup = (from: Person, extra: Partial<FakeChatMessage> = {}): Uint8Array => fakeChatMessage({ chat: Group, from: from.id, words: WORDS, ...extra });
  const groupReport = (about: Person, sent: readonly Uint8Array[], cards: readonly Uint8Array[], name = Group) =>
    personReport(about, { chat: { ...chatMember(about, about, sent, cards), name }, okay: true });

  it("are taken from the reporter and the reported person alone, marked as a direct chat's are, and shown under the group's name", async () => {
    const backend = await started();
    const [ana, ben] = [await person(backend, "dev-a"), await person(backend, "dev-b")];
    const newest = cardOf(ben);
    await stored(backend, ben, newest);
    await line(backend, ben, [{ rotations: 0 }]);
    const sent = [inGroup(ben), inGroup(ana), inGroup(ben, { words: "leave the group" })];
    const answer = await report(backend, ana, groupReport(ben, sent, [newest, cardOf(ana)]));
    expect([answer.status, answer.json]).toEqual([200, { id: expect.any(String), at: START, evidence: "kept" }]);
    const [entry] = await entriesOf(backend, answer.json?.id);
    expect(entry?.chat?.name).toBe(Group);
    expect(entry?.chat?.messages.map((each) => each.message)).toEqual(sent.map((each) => encodeBase64url(each)));
    expect(await marksOf(backend, answer.json?.id)).toEqual([
      ["current", "now", true, false],
      ["earlier", "none", false, true],
      ["current", "now", true, false],
    ]);
  });

  it("refuse the whole report, evidence_invalid, for another member's message or card, and for a name not written one way", async () => {
    const backend = await started({ feedbackPerDay: 1 });
    const [ana, ben, cy] = [await person(backend, "dev-a"), await person(backend, "dev-b"), await person(backend, "dev-c")];
    const card = cardOf(ben);
    const refusals: Record<string, Record<string, unknown>> = {
      "a third member's message": groupReport(ben, [inGroup(ben), inGroup(cy)], [card, cardOf(cy)]),
      "a third member's message alone": groupReport(ben, [inGroup(cy)], [cardOf(cy)]),
      "a third member's card beside the two's": groupReport(ben, [inGroup(ben)], [card, cardOf(cy)]),
      "a message of another group": groupReport(ben, [inGroup(ben, { chat: `g.${encodeBase64url(new Uint8Array(16).fill(6))}` })], [card]),
      "a message of the two's direct chat under a group's name": groupReport(ben, [message(ben, ana)], [card]),
      "a group's message under the two's direct chat": personReport(ben, { chat: chatMember(ana, ben, [inGroup(ben)], [card]), okay: true }),
      "a group's name not written one way": groupReport(ben, [inGroup(ben, { chat: `${Group.slice(0, 23)}B` })], [card], `${Group.slice(0, 23)}B`),
    };
    for (const [name, body] of Object.entries(refusals)) {
      const answer = await report(backend, ana, body);
      expect([answer.status, answer.json], name).toEqual([400, { error: "evidence_invalid" }]);
    }
    for (const table of ["person_reports", "person_report_entries", "person_report_chat_evidence"]) {
      expect(await rowsOf(backend, table, ana.user), table).toBe(0);
    }
    const short = await report(backend, ana, groupReport(ben, [inGroup(ben, { chat: Group.slice(0, 23) })], [card], Group.slice(0, 23)));
    expect([short.status, short.json]).toEqual([400, { error: "invalid_request" }]);
    expect((await report(backend, ana, groupReport(ben, [inGroup(ben)], [card]))).json?.evidence).toBe("kept");
  });

  it.each(["production", "standalone"] as const)("are refused on a %s deployment, as a direct chat's are", async (deployment) => {
    const backend = await started({ deployment });
    const signedIn = async (name: string, address: string): Promise<Person> => {
      const signed = await emailSignIn(backend, address);
      const device = deviceId(name === "ana" ? 201 : 202);
      const account = await enroll(backend, signed, [device], name);
      return { ...signed, name, device, account, id: encodeBase64url(account) };
    };
    const [ana, ben] = [await signedIn("ana", "ana@example.com"), await signedIn("ben", "ben@example.com")];
    expect((await report(backend, ana, groupReport(ben, [inGroup(ben)], [cardOf(ben)]))).json).toEqual({ error: "evidence_invalid" });
    expect(await rowsOf(backend, "person_reports", ana.user)).toBe(0);
  });
});

describe("each message's marks", () => {
  it("say how its card stood, whose identity signed it by the line, and whether the backend stored it", async () => {
    const backend = await started();
    const [ana, ben] = [await person(backend, "dev-a"), await person(backend, "dev-b")];
    // Ben locked a device out once: cards 1 and 2 at 0 rotations, then card 1 at 1, the newest. His line states both counts.
    const [old, earlier, newest] = [cardOf(ben), cardOf(ben, { n: 2 }), cardOf(ben, { rotations: 1 })];
    await stored(backend, ben, old, { replaced: START - 3 * DAY_MS });
    await stored(backend, ben, earlier, { n: 2, replaced: START - 2 * DAY_MS });
    await stored(backend, ben, newest, { rotations: 1 });
    await line(backend, ben, [{ rotations: 0 }, { rotations: 1 }]);
    // A card Ben's identity never signed, which the backend never stored: anyone can make one up for his account.
    const forged = cardOf(ben, { rotations: 1, n: 2, signer: "someone else", salt: "forger" });
    const sent = [
      message(ben, ana, { rotations: 1 }),
      message(ben, ana, { rotations: 0, n: 2 }),
      message(ben, ana, { rotations: 1, n: 2, key: "forger" }),
      message(ben, ana, { rotations: 1, key: "not his key" }),
      message(ana, ben),
    ];
    const answer = await report(backend, ana, withChat(ana, ben, sent, [newest, earlier, forged, cardOf(ana)]));
    expect(answer.json?.evidence).toBe("kept");
    expect(await marksOf(backend, answer.json?.id)).toEqual([
      ["current", "now", true, false],
      ["rotated", "now", true, false],
      // a made-up card bears out what its own key signed: its line says nothing shows who wrote it
      ["earlier", "none", false, false],
      ["unchecked", "none", true, false],
      // the reporter's own, with no line or card of theirs stored
      ["earlier", "none", false, true],
    ]);
  });

  it("say `replaced` for a card only a line the account started over gives, while that line is kept, and `none` past its 90 days", async () => {
    const backend = await started();
    const [ana, ben, cy] = [await person(backend, "dev-a"), await person(backend, "dev-b"), await person(backend, "dev-c")];
    // Both started their line over: Ben a day ago, Cy a moment more than 90 days ago.
    for (const [who, replaced] of [
      [ben, START - DAY_MS],
      [cy, START - PERSON_REPORT_KEEP_MS - 1],
    ] as const) {
      await line(backend, who, [{ rotations: 0, identity: "before" }], replaced);
      await line(backend, who, [{ rotations: 0, identity: "after" }]);
    }
    const marked = async (who: Person) => {
      const [before, after] = [cardOf(who, { signer: "before", salt: "b" }), cardOf(who, { n: 2, signer: "after", salt: "a" })];
      const sent = [message(who, ana, { key: "b" }), message(who, ana, { n: 2, key: "a" })];
      const answer = await report(backend, ana, withChat(ana, who, sent, [before, after]));
      return (await marksOf(backend, answer.json?.id)).map((marks) => (marks as unknown[])[1]);
    };
    expect(await marked(ben)).toEqual(["replaced", "now"]);
    expect(await marked(cy)).toEqual(["none", "now"]);
  });

  it("are made the same for an account the backend doesn't hold, with nothing of it to read", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const gone = { id: encodeBase64url(new Uint8Array(32).fill(9)), user: "nobody" } as Person;
    const answer = await report(backend, ana, withChat(ana, gone, [message(gone, ana)], [cardOf(gone)]));
    expect(await marksOf(backend, answer.json?.id)).toEqual([["earlier", "none", false, false]]);
  });
});

describe("a chat's entries among the others", () => {
  it("are answered in their place by when they came, folded with rule 208's items, and counted in the list", async () => {
    const backend = await started();
    const [ana, ben] = [await person(backend, "dev-a"), await person(backend, "dev-b")];
    const item = fakeItem({ from: ben.id, to: ana.id, epoch: 1 });
    const first = await report(backend, ana, personReport(ben, { evidence: [encodeBase64url(item)], okay: true }));
    backend.clock.now += 1000;
    const second = await report(backend, ana, withChat(ana, ben, [message(ben, ana), message(ben, ana, { words: "and again" })], [cardOf(ben)]));
    backend.clock.now += 1000;
    const third = await report(backend, ana, personReport(ben, { evidence: [encodeBase64url(item)], okay: true }));
    expect(new Set([first.json?.id, second.json?.id, third.json?.id]).size).toBe(1);
    const entries = await entriesOf(backend, first.json?.id);
    expect(entries.map((entry) => [entry.at - START, entry.items?.length, entry.chat?.messages.length])).toEqual([
      [0, 1, undefined],
      [1000, undefined, 2],
      [2000, 1, undefined],
    ]);
    expect(entries[1]?.chat?.name).toBe(chatOf(ana, ben));
    expect(entries[1]?.chat?.messages.map((each) => each.seq)).toEqual([1, 2]);
    const listed = await review(backend, "GET", "/v1/ops/reports");
    const reports = (listed.json?.reports ?? []) as { entries: { evidence?: number }[] }[];
    const counts = reports[0]?.entries.map((entry) => entry.evidence);
    expect(counts).toEqual([1, 2, 1]);
  });

  it("keep within the report's 4194304 bytes, each card of an entry counted once, and past them the entry is stored without them", async () => {
    const backend = await started({ feedbackPerDay: 100 });
    const [ana, ben] = [await person(backend, "dev-a"), await person(backend, "dev-b")];
    const card = cardOf(ben);
    const full = (index: number) => {
      const words = `message ${String(index).padStart(2, "0")}`;
      return message(ben, ana, { words, pad: CHAT_EVIDENCE_LIMITS.messageBytes - message(ben, ana, { words }).length });
    };
    const entry = Array.from({ length: CHAT_EVIDENCE_LIMITS.messages }, (_, index) => full(index));
    const perEntry = CHAT_EVIDENCE_LIMITS.messages * CHAT_EVIDENCE_LIMITS.messageBytes + card.length;
    const fits = Math.floor(EVIDENCE_LIMITS.reportBytes / perEntry);
    const answers: unknown[] = [];
    for (let at = 0; at <= fits; at += 1) {
      answers.push((await report(backend, ana, withChat(ana, ben, entry, [card]))).json?.evidence);
    }
    expect(answers).toEqual([...Array.from({ length: fits }, () => "kept"), "dropped"]);
    expect(await kept(backend)).toBe(fits * CHAT_EVIDENCE_LIMITS.messages);
  });
});

describe("a chat's evidence, kept and gone", () => {
  it("goes with its report after 90 days and with the reporter, and no log line or notice holds a word of it", async () => {
    const backend = await started();
    const [ana, ben] = [await person(backend, "dev-a"), await person(backend, "dev-b")];
    const sent = [message(ben, ana), message(ana, ben, { words: "leave me alone" })];
    const answer = await report(backend, ana, withChat(ana, ben, sent, [cardOf(ben), cardOf(ana)], { note: "see what they sent" }));
    expect(answer.json?.evidence).toBe("kept");
    expect((await review(backend, "GET", `/v1/ops/reports/${String(answer.json?.id)}/evidence?reviewer=${READER}`)).status).toBe(200);
    const outside = JSON.stringify({ mail: backend.emails, logged: backend.logged }).replaceAll(/"(get_evidence|evidence_invalid)"/g, '""');
    for (const each of sent) {
      expect(outside).not.toContain(encodeBase64url(each));
    }
    for (const word of [WORDS, "leave me alone", "evidence", "chat", chatOf(ana, ben), ben.id, String(answer.json?.id)]) {
      expect(outside, word).not.toContain(word);
    }
    expect(backend.logged.filter((logged) => logged.event === "feedback.received").map((logged) => logged.fields)).toEqual([
      { kind: "person", target: "person", reason: "harassment", note: true },
    ]);
    // 90 days after its newest entry the report goes, and its messages with it.
    backend.clock.now += PERSON_REPORT_KEEP_MS + 1;
    await sweepPeople(backend.pool, backend.clock.now);
    expect(await kept(backend)).toBe(0);
  });

  it("goes with the reporter when they are purged", async () => {
    const backend = await started();
    const [ana, ben] = [await person(backend, "dev-a"), await person(backend, "dev-b")];
    await report(backend, ana, withChat(ana, ben, [message(ben, ana)], [cardOf(ben)]));
    expect(await rowsOf(backend, "person_report_chat_evidence", ana.user)).toBe(1);
    await backend.pool.query(
      "INSERT INTO api.deletions (user_id, proof, device, requested, due) VALUES ($1, '\\x01', '\\x00000000000000000000000000000001', $2, $2)",
      [ana.user, backend.clock.now],
    );
    expect((await backend.purge()).purged).toBe(1);
    expect(await kept(backend)).toBe(0);
  });
});
