// Runs the client protocol's vectors against the codec in @sylo/protocol, which the Durable Object and every client use, and the cases about
// what a client holds of its cards, of the person's notes, of its runs, of their setting for what their Sylo keeps and of the ops it sent
// against the clients' shared side of the protocol, the cases about what a left-out topic matches against the matching the server uses,
// the cases about which reply a turn's change shows with against the placing every client shares, and the cases about UI blocks against
// the reading of them every side shares.
import { readFileSync } from "node:fs";
import type { Speech } from "@sylo/protocol/client/caps";
import {
  accountGoneAnswer,
  clientFrameTypes,
  type Decoded,
  decodeClientFrame,
  decodeHostFrame,
  decodeServerFrame,
  decodeToHostFrame,
  encodeClientFrame,
  encodeHostFrame,
  encodeServerFrame,
  encodeToHostFrame,
  FrameError,
  hostFrameTypes,
  notKeptAnswer,
  type Phase,
  receiveClientFrame,
  serverFrameTypes,
  toHostFrameTypes,
  type WireMessage,
} from "@sylo/protocol/client/codec";
import {
  clientFrameSchema,
  errorCodes,
  hostFrameSchema,
  MAX_SEARCH_MARKS,
  PROTOCOL_MAJOR,
  PROTOCOL_MINOR,
  PROTOCOL_VERSION,
  type Role,
  serverFrameSchema,
  type TodoItem,
  toHostFrameSchema,
} from "@sylo/protocol/client/frames";
import { type RelayRole, relayRefusal } from "@sylo/protocol/client/home";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { findIn, searchTerms, searchWords } from "@sylo/protocol/client/search";
import { type ChatEvent, ChatSession, SESSION_MINOR, type Step } from "@sylo/protocol/client/session";
import { type ByItselfCandidate, byItselfChoice, type Near, REQUEST_OPEN_MS } from "@sylo/protocol/client/signin-by-itself";
import { deriveParents, setTodoName, setTodoState } from "@sylo/protocol/client/todos";
import { type HeldMessage, replyOf } from "@sylo/protocol/client/turns";
import { findUiBlocks, normalizeUiBlock, UI_BLOCK_CAPS, uiMessagePlainText, uiTextFor, validateUiBlock } from "@sylo/protocol/client/ui";
import { type CustomWord, nothingHeard } from "@sylo/protocol/client/voice";
import { applyWords, compileWords } from "@sylo/protocol/client/words";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("client-protocol", 1), repoRoot), "utf8"), "client-protocol", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "client protocol (TypeScript)";

describe(`client-protocol ${file.version.major}.${file.version.minor}`, () => {
  test.for(file.cases)("$id", (vector) => {
    check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(file.cases.map((vector) => vector.id));
  });

  test("round-trips every frame type of every direction", () => {
    const covered = file.cases.filter((vector) => vector.operation === "round_trip" && "expected" in vector).map(directionAndType);
    const types = [
      ...clientFrameTypes.map((type) => `client>server ${type}`),
      ...serverFrameTypes.map((type) => `server>client ${type}`),
      ...hostFrameTypes.map((type) => `host>server ${type}`),
      ...toHostFrameTypes.map((type) => `server>host ${type}`),
    ];
    expect(new Set(covered)).toEqual(new Set(types));
  });

  // the minor is one number the code and the vectors say, and the spec's header never falls behind it: the spec may run ahead for a minor that is spec-only
  // (no frame in code yet), but it names the code's minor in its changelog, so none of the three can drift alone
  test("speaks the version the spec and the vectors say", () => {
    const spec = readFileSync(new URL("docs/specs/client-protocol/v1.md", repoRoot), "utf8");
    const header = spec.split("\n").find((line) => line.startsWith("- **Version:** "));
    const [major, minor] = (header ?? "").slice("- **Version:** ".length).split(".");
    expect(Number(major)).toBe(PROTOCOL_MAJOR);
    expect(Number(minor)).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
    expect(spec).toContain(`\n| ${PROTOCOL_VERSION} | `);
    expect(`${file.version.major}.${file.version.minor}`).toBe(PROTOCOL_VERSION);
  });

  test("covers every error code", () => {
    const codes = file.cases.flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(new Set(codes)).toEqual(new Set(errorCodes));
  });
});

function check(vector: VectorCase): void {
  switch (vector.operation) {
    case "decode":
      checkDecode(vector);
      return;
    case "round_trip":
      checkRoundTrip(vector);
      return;
    case "receive":
      checkReceive(vector);
      return;
    case "open_cards":
      checkOpenCards(vector);
      return;
    case "held_notes":
      checkHeldNotes(vector);
      return;
    case "held_runs":
      checkHeldRuns(vector);
      return;
    case "held_run_steps":
      checkHeldRunSteps(vector);
      return;
    case "held_keeping":
      checkHeldKeeping(vector);
      return;
    case "held_todos":
      checkHeldTodos(vector);
      return;
    case "todo_set":
      checkTodoSet(vector);
      return;
    case "todo_name":
      checkTodoName(vector);
      return;
    case "todo_derive":
      checkTodoDerive(vector);
      return;
    case "held_journal":
      checkHeldJournal(vector);
      return;
    case "left_out":
      checkLeftOut(vector);
      return;
    case "reply_of":
      checkReplyOf(vector);
      return;
    case "kept_ops":
      checkKeptOps(vector);
      return;
    case "removed_told":
      checkRemovedTold(vector);
      return;
    case "held_pages":
      checkHeldPages(vector);
      return;
    case "held_sources":
      checkHeldSources(vector);
      return;
    case "account_gone":
      checkAccountGone(vector);
      return;
    case "not_kept":
      checkNotKept(vector);
      return;
    case "relay_answer":
      checkRelayAnswer(vector);
      return;
    case "search_match":
      checkSearchMatch(vector);
      return;
    case "words_apply":
      checkWordsApply(vector);
      return;
    case "take_heard":
      checkTakeHeard(vector);
      return;
    case "by_itself_choice":
      checkByItselfChoice(vector);
      return;
    case "ui_find":
    case "ui_read":
    case "ui_normalize":
    case "ui_plain":
      checkUi(vector);
      return;
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

function checkDecode(vector: VectorCase): void {
  const result = decode(directionOf(vector.inputs), wireOf(vector.inputs));
  if ("error" in vector) {
    expect(result).toMatchObject({ ok: false, code: vector.error });
  } else {
    expect(result).toEqual({ ok: true, frame: plain(vector.expected.get("frame")) });
  }
}

function checkRoundTrip(vector: VectorCase): void {
  const direction = directionOf(vector.inputs);
  const minor = vector.inputs.names().includes("minor") ? vector.inputs.integer("minor") : undefined;
  let text: string;
  try {
    text = encode(direction, plain(vector.inputs.get("frame")), minor === undefined ? undefined : { minor, caps: capsOf(vector.inputs) });
  } catch (error) {
    if (!(error instanceof FrameError) || !("error" in vector)) {
      throw error;
    }
    expect(error.code).toBe(vector.error);
    return;
  }
  if ("error" in vector) {
    throw new Error(`encoded a frame the case expects refused with \`${vector.error}\``);
  }
  expect(decode(direction, text)).toEqual({ ok: true, frame: plain(vector.expected.get("frame")) });
}

// The capabilities a case's connection settled, when it names any (`caps`); none otherwise, as a bare minor speaks none (rule 10).
function capsOf(inputs: VectorFields): ReadonlySet<string> {
  return new Set(inputs.names().includes("caps") ? (plain(inputs.get("caps")) as string[]) : []);
}

// A receive case names the connection's role and minor when it isn't a client's of minor 0, as every case of 1.0 is.
function checkReceive(vector: VectorCase): void {
  const phase = oneOf<Phase>(vector.inputs.text("phase"), ["hello", "host_hello", "companion", "vault", "open"]);
  const names = vector.inputs.names();
  const role = names.includes("role") ? oneOf<Role>(vector.inputs.text("role"), ["client", "host", "companion", "vault"]) : "client";
  const minor = names.includes("minor") ? vector.inputs.integer("minor") : 0;
  const result = receiveClientFrame(phase, wireOf(vector.inputs), { role, minor, caps: capsOf(vector.inputs) });
  if ("error" in vector) {
    expect(result).toMatchObject({ ok: false, code: vector.error });
  } else {
    expect(result.ok ? { phase: result.phase, type: result.frame.type } : result).toEqual(plain(vector.expected));
  }
}

// The welcome of a connection of this version's minor, which says the server's highest minor (rule 10).
const SESSION_WELCOME = Object.freeze({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR });

// A client on a connection of this version's minor, its sync over, reads the case's frames; what it then holds open is compared whole.
function checkOpenCards(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("open_cards has no errors");
  }
  const session = new ChatSession({ afterSeq: 0, newId: () => "unused" });
  session.connected();
  const frames: unknown[] = [SESSION_WELCOME, { type: "pong" }, ...vector.inputs.array("frames").map(plain)];
  for (const frame of frames) {
    session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame))));
  }
  const held = [
    ...[...session.approvals.values()].map((card) => ({ card, changed: session.changedApprovals.has(card.cardId) })),
    ...[...session.routineCards.values()].map((card) => ({ card, changed: session.changedRoutineCards.has(card.cardId) })),
  ];
  const cards = held
    .map(({ card, changed }) => (changed ? { cardId: card.cardId, signs: false } : { cardId: card.cardId, signs: true, card }))
    .sort((a, b) => (a.cardId < b.cardId ? -1 : 1));
  expect({ cards }).toEqual(plain(vector.expected));
}

// A client that shows notes on a connection of this version's minor, its sync over, asks for its list and reads the case's frames. Its ids
// for lists are `list-1`, `list-2` and so on; what it then holds (each note's id, version and subjects), and how often it listed, are
// compared whole.
function checkHeldNotes(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("held_notes has no errors");
  }
  let made = 0;
  const session = new ChatSession({
    afterSeq: 0,
    newId: () => {
      made += 1;
      return `list-${made}`;
    },
  });
  let lists = 0;
  const count = (step: Step): void => {
    lists += step.frames.filter((wire) => {
      const sent = decodeClientFrame(wire);
      return sent.ok && sent.frame.type === "notes_list";
    }).length;
  };
  session.connected();
  for (const frame of [SESSION_WELCOME, { type: "pong" }]) {
    session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame))));
  }
  count(session.listNotes());
  for (const frame of vector.inputs.array("frames").map(plain)) {
    count(session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame)))));
  }
  const held = session.notes;
  const notes = held.notes.map(({ note, version, about, sources, sensitive, importance, importanceBy, faded, seen }) => ({
    note,
    version,
    ...(about === undefined ? {} : { about }),
    ...(sources === undefined ? {} : { sources }),
    ...(sensitive === undefined ? {} : { sensitive }),
    ...(importance === undefined ? {} : { importance }),
    ...(importanceBy === undefined ? {} : { importanceBy }),
    ...(faded === undefined ? {} : { faded }),
    ...(seen === undefined ? {} : { seen }),
  }));
  expect({ notes, more: held.more, lists }).toEqual(plain(vector.expected));
}

// A client of this version's minor reads its frames after one sync, loses the connection, and reads the next connection's sync: the runs it
// then holds and the ends it learned during that sync are compared whole.
function checkHeldRuns(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("held_runs has no errors");
  }
  const session = new ChatSession({ afterSeq: 0, newId: () => "unused" });
  const read = (frames: readonly unknown[]) => frames.flatMap((frame) => session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame)))).events);
  const welcome = SESSION_WELCOME;
  session.connected();
  read([welcome, { type: "pong" }, ...vector.inputs.array("before").map(plain)]);
  session.disconnected();
  session.connected();
  const events = read([welcome, ...vector.inputs.array("sync").map(plain), { type: "pong" }]);
  const runs = [...session.runs.values()].map((run) => ({ runId: run.runId, at: run.startedAt }));
  const ended = events.flatMap((event) => (event.kind === "run_end" ? [{ runId: event.run.runId, outcome: event.outcome, at: event.at }] : []));
  expect({ runs, ended }).toEqual(plain(vector.expected));
}

/** What `held_run_steps` compares of a run besides its id, each member only when the client holds it. */
const HELD_RUN_MEMBERS = ["progress", "brief", "kind", "steps", "site", "handover", "control", "open", "parent", "question", "sparks"] as const;

// Like `held_runs`: what the client then holds of each run besides its start, its progress, brief, kind and steps (rules 277 to 281), and a
// browser task's site, hand-over and control (rules 341, 342 and 504), its `open` (rule 505), and a helper's parent, question and Sparks (rules 633 and 634).
function checkHeldRunSteps(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("held_run_steps has no errors");
  }
  const session = new ChatSession({ afterSeq: 0, newId: () => "unused" });
  const read = (frames: readonly unknown[]) => frames.flatMap((frame) => session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame)))).events);
  session.connected();
  read([SESSION_WELCOME, { type: "pong" }, ...vector.inputs.array("before").map(plain)]);
  if (vector.inputs.names().includes("sync")) {
    session.disconnected();
    session.connected();
    read([SESSION_WELCOME, ...vector.inputs.array("sync").map(plain), { type: "pong" }]);
  }
  const runs = [...session.runs.values()].map((run) => ({
    runId: run.runId,
    ...Object.fromEntries(HELD_RUN_MEMBERS.flatMap((member) => (run[member] === undefined ? [] : [[member, run[member]]]))),
  }));
  expect({ runs }).toEqual(plain(vector.expected));
}

// A client on a connection of this version's minor, its sync over, reads the case's frames (and then loses the connection, should the case
// say so); the to-do list it then holds is compared whole, none as `null` (rules 350 and 357).
function checkHeldTodos(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("held_todos has no errors");
  }
  const session = new ChatSession({ afterSeq: 0, newId: () => "unused" });
  session.connected();
  for (const frame of [SESSION_WELCOME, { type: "pong" }, ...vector.inputs.array("frames").map(plain)]) {
    session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame))));
  }
  if (vector.inputs.names().includes("closed") && vector.inputs.boolean("closed")) {
    session.disconnected();
  }
  const { todos } = session;
  expect({ todos: todos ?? null }).toEqual(plain(vector.expected));
}

// A rename on a list, the rule every side shares (rule 612): whether the item is there, whether the list changed, and the list after it.
function checkTodoName(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("todo_name has no errors");
  }
  const { inputs } = vector;
  const items = plain(inputs.get("items")) as TodoItem[];
  const name = inputs.names().includes("name") ? inputs.text("name") : undefined;
  const named = setTodoName(items, inputs.text("id"), name);
  expect({ found: named !== undefined, changed: named?.changed ?? false, items: named?.items ?? items }).toEqual(plain(vector.expected));
}

// A tick on a list, the rule every side shares (rule 352): whether the item is there, whether the list changed, and the list after it.
function checkTodoSet(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("todo_set has no errors");
  }
  const { inputs } = vector;
  const items = plain(inputs.get("items")) as TodoItem[];
  const by = oneOf(inputs.text("by"), ["hand", "chat", "fact", "already"] as const);
  const offered = inputs.names().includes("offered") ? inputs.array("offered").map((starter) => String(starter)) : undefined;
  const set = setTodoState(items, inputs.text("id"), inputs.boolean("done"), by, inputs.integer("at"), offered);
  expect({ found: set !== undefined, changed: set?.changed ?? false, items: set?.items ?? items }).toEqual(plain(vector.expected));
}

// Parents done by their children (rule 352).
function checkTodoDerive(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("todo_derive has no errors");
  }
  const { inputs } = vector;
  const offered = inputs.array("offered").map((starter) => String(starter));
  expect({ items: deriveParents(plain(inputs.get("items")) as TodoItem[], offered, inputs.integer("at")) }).toEqual(plain(vector.expected));
}

// A client on a connection of this version's minor, its sync over, reads the case's frames; what it then shows of the setting is compared whole.
function checkHeldKeeping(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("held_keeping has no errors");
  }
  const session = new ChatSession({ afterSeq: 0, newId: () => "unused" });
  session.connected();
  for (const frame of [SESSION_WELCOME, { type: "pong" }, ...vector.inputs.array("frames").map(plain)]) {
    session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame))));
  }
  const { state, version, store, setting } = session.keeping;
  expect({ keeping: { state, ...(version === undefined ? {} : { version }), ...(store === undefined ? {} : { store }), ...setting } }).toEqual(
    plain(vector.expected),
  );
}

// What a client is told of the journal, as the vectors compare it: the kind and, where it matters, the op and its outcome.
function journalTold(event: ChatEvent): readonly Record<string, unknown>[] {
  switch (event.kind) {
    case "journal":
    case "journal_entry":
    case "journal_summary":
      return [{ kind: event.kind }];
    case "journal_page":
      return [{ kind: event.kind, opId: event.opId, days: event.days.length, more: event.more }];
    case "run_detail":
      return [{ kind: event.kind, opId: event.opId }];
    case "browser_tasks":
      return [{ kind: event.kind, opId: event.opId, tasks: event.tasks.length }];
    case "journal_result":
      return [{ kind: event.kind, opId: event.opId, outcome: event.outcome, ...(event.code === undefined ? {} : { code: event.code }) }];
    case "not_sent":
      return [{ kind: event.kind, problem: event.problem }];
    default:
      return [];
  }
}

type JournalAsk = { read: string; opId: string; day?: string; before?: string | number; runId?: string };

// One of a held_journal case's reads, made as the client would make it.
function askJournal(session: ChatSession, ask: JournalAsk): Step {
  if (ask.read === "list") {
    return session.listJournal(ask.opId, typeof ask.before === "string" ? ask.before : undefined);
  }
  if (ask.read === "day") {
    return session.readJournalDay(ask.opId, String(ask.day), typeof ask.before === "number" ? ask.before : undefined);
  }
  if (ask.read === "browser_tasks") {
    return session.readBrowserTasks(ask.opId);
  }
  return session.readRunDetail(ask.opId, String(ask.runId));
}

// A client of this version's minor, its sync over, makes the case's reads, reads the case's frames and then loses its connection when `closed` is
// true: the frames it sent, the journal counts it holds and the journal events it was told of are compared whole (rules 317 and 324).
function checkHeldJournal(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("held_journal has no errors");
  }
  const session = new ChatSession({ afterSeq: 0, newId: () => "unused" });
  session.connected();
  const events: ChatEvent[] = [];
  const sent: unknown[] = [];
  const take = (step: Step): void => {
    events.push(...step.events);
    for (const wire of step.frames) {
      const frame = decodeClientFrame(wire);
      sent.push(frame.ok ? frame.frame : frame.code);
    }
  };
  for (const frame of [SESSION_WELCOME, { type: "pong" }, ...vector.inputs.array("before").map(plain)]) {
    take(session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame)))));
  }
  events.length = 0;
  for (const ask of vector.inputs.array("asks").map(plain) as readonly JournalAsk[]) {
    take(askJournal(session, ask));
  }
  for (const frame of vector.inputs.array("frames").map(plain)) {
    take(session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame)))));
  }
  if (vector.inputs.names().includes("closed") && vector.inputs.boolean("closed")) {
    take(session.disconnected());
  }
  const told = events.flatMap(journalTold);
  const held = session.journal;
  expect({ sent, journal: held === undefined ? null : held, events: told }).toEqual(plain(vector.expected));
}

// A note's words, and its label when the case gives one, matched against the case's left-out topics.
function checkLeftOut(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("left_out has no errors");
  }
  const topics = vector.inputs.array("topics").map((topic) => String(plain(topic)));
  const label = vector.inputs.names().includes("topic") ? vector.inputs.text("topic") : undefined;
  expect({ left_out: leftOutBy(topics, [vector.inputs.text("text"), label]) }).toEqual(plain(vector.expected));
}

// Searching the conversation (rules 510 and 513), by the matching the server and the sample-data build share: whether a message's text holds a
// query's words, and the excerpt and marks its hit carries.
function checkSearchMatch(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("search_match has no errors");
  }
  const found = findIn(searchWords(vector.inputs.text("text")), searchTerms(vector.inputs.text("query")), { marks: MAX_SEARCH_MARKS });
  expect(found === undefined ? { found: false } : { found: true, excerpt: found.excerpt, marks: found.marks }).toEqual(plain(vector.expected));
}

// What the person's custom words do to a transcript, by the pass the server and every client share (rule 539).
function checkWordsApply(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("words_apply has no errors");
  }
  const words = vector.inputs.array("words").map((each): CustomWord => {
    if (!(each instanceof VectorFields)) {
      throw new Error("a word is an object");
    }
    return { word: each.text("word"), ...(each.names().includes("heard") ? { heard: each.array("heard").map((form) => String(plain(form))) } : {}) };
  });
  expect({ text: applyWords(compileWords(words), vector.inputs.text("text")).text }).toEqual(plain(vector.expected));
}

// Whether a take is nothing heard (rule 531): the words alone, or with how long the take ran and, when metered, its level (0 to 100).
function checkTakeHeard(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("take_heard has no errors");
  }
  const names = vector.inputs.names();
  const signal = names.includes("durationMs")
    ? {
        durationMs: vector.inputs.integer("durationMs"),
        peak: names.includes("level") ? vector.inputs.integer("level") / 100 : 0,
        metered: names.includes("level"),
      }
    : undefined;
  expect({ nothingHeard: nothingHeard(vector.inputs.text("text"), signal) }).toEqual(plain(vector.expected));
}

// Whether a device answers a sign-in request by itself, from the level alone: no lease of any kind is an input (rule 593).
function checkByItselfChoice(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("by_itself_choice has no errors");
  }
  const origin = "https://app.example.com";
  const level = vector.inputs.object("level");
  const levelNames = level.names();
  const names = vector.inputs.names();
  const now = 1_800_000_000_000;
  // what the device's look reads as taking in the origin (rule 181), one login at a time (`loginOf`)
  const found = vector.inputs.array("logins").flatMap((each, index) => loginOf(each, `login-${index}`, origin));
  const pinned = names.includes("pinned") ? vector.inputs.text("pinned") : undefined;
  const chosen = byItselfChoice({
    request: { state: "open", expires: now + REQUEST_OPEN_MS - 5_000, runId: "run-1", origin, field: "password" },
    now,
    level: {
      state: level.text("state"),
      ...(levelNames.includes("level") ? { level: level.text("level") } : {}),
      ...(levelNames.includes("actsFirst") ? { actsFirst: level.boolean("actsFirst") } : {}),
    },
    countRead: true,
    times: [],
    run: { answers: 0, items: [] },
    look: () => ({ neverFilled: false, found, domain: "example.com", topDomain: "example.com", ...(pinned === undefined ? {} : { hints: { pinned } }) }),
  });
  let answer = "answered";
  if (typeof chosen !== "string") {
    answer = chosen.why ?? "wait";
  }
  // a case that names the item expects which login answered
  const item = vector.expected.names().includes("item") && typeof chosen === "string" ? { item: chosen } : {};
  expect({ answer, ...item }).toEqual(plain(vector.expected));
}

// One login of a `by_itself_choice` case as the device's look reads it (rule 181): a bare origin takes in that origin alone (`exact`), so one of another origin is
// not found; an object names its origin, and, when the core takes it in, how near it is (`near`, change `signin-exact-first`; none for the request's own origin is
// `exact`, and none for another is not found), when the vault wrote it (`at`) and what it says of who answers with it (`fills`, change `signin-site-asks-once`).
function loginOf(each: unknown, id: string, origin: string): ByItselfCandidate[] {
  if (!(each instanceof VectorFields)) {
    return each === origin ? [{ id, origins: [String(each)], hasPassword: true, near: "exact" }] : [];
  }
  const has = each.names();
  const saved = each.text("origin");
  let near: Near | undefined = saved === origin ? "exact" : undefined;
  if (has.includes("near")) {
    near = oneOf<Near>(each.text("near"), ["exact", "www", "site"]);
  }
  if (near === undefined) {
    return [];
  }
  const fills = has.includes("fills") ? oneOf<"ask" | "own">(each.text("fills"), ["ask", "own"]) : undefined;
  return [
    { id, origins: [saved], hasPassword: true, near, ...(has.includes("at") ? { at: each.integer("at") } : {}), ...(fills === undefined ? {} : { fills }) },
  ];
}

// Where a turn's change shows among the messages a client holds, by the placing every client shares (rule 173).
function checkReplyOf(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("reply_of has no errors");
  }
  const names = vector.inputs.names();
  const change = { turn: vector.inputs.text("turn"), ...(names.includes("thread") ? { thread: vector.inputs.text("thread") } : {}) };
  const messages = vector.inputs.array("messages").map((each): HeldMessage => {
    if (!(each instanceof VectorFields)) {
      throw new Error("a message is an object");
    }
    const has = each.names();
    return {
      id: each.text("id"),
      from: oneOf<"person" | "sylo">(each.text("from"), ["person", "sylo"]),
      whole: each.get("whole") === true,
      ...(has.includes("thread") ? { thread: each.text("thread") } : {}),
      ...(has.includes("turn") ? { turn: each.text("turn") } : {}),
      ...(has.includes("runId") ? { runId: each.text("runId") } : {}),
    };
  });
  const heard = vector.inputs.array("heard").map((name) => String(plain(name)));
  expect(replyOf(change, messages, heard, vector.inputs.get("settled") === true)).toEqual(plain(vector.expected));
}

// The marker every connection of a `kept_ops` case syncs under, and the setting's version there.
const KEPT_STORE = "store-a";
const KEPT_SYNC: readonly unknown[] = [
  { type: "notes", store: KEPT_STORE, count: 1, changed: 5 },
  { type: "keeping", version: 1, remember: true, say: true, leaveOut: [], at: 1, store: KEPT_STORE },
  { type: "pong" },
];

/** What a step sent of the ops a `kept_ops` case follows, and what it reported of them. */
function opsSent(step: Step): string[] {
  return step.frames.flatMap((wire) => {
    const frame = decodeClientFrame(wire);
    return frame.ok && (frame.frame.type === "note_restore" || frame.frame.type === "keeping_set") ? [frame.frame.opId] : [];
  });
}

function opsReported(step: Step): unknown[] {
  return step.events.flatMap((event) =>
    event.kind === "note_result" || event.kind === "keeping_result"
      ? [{ opId: event.opId, outcome: event.outcome, ...(event.code === undefined ? {} : { code: event.code }) }]
      : [],
  );
}

/** The op a `kept_ops` step makes: a put-back of note 1, or a set of the setting from version 1, as the operation defines them. */
function makeOp(session: ChatSession, op: VectorFields): Step {
  const opId = op.text("opId");
  const has = op.names();
  if (op.text("type") === "keeping_set") {
    return session.setKeeping(opId, { remember: false, say: true, leaveOut: [] }, 1, has.includes("store") ? op.text("store") : KEPT_STORE);
  }
  const words = has.includes("sensitive") ? { text: "x", sensitive: true as const } : { text: "x" };
  return session.restoreNote(opId, KEPT_STORE, 1, words, has.includes("giveUp") ? { giveUpAt: op.integer("giveUp") } : {});
}

/** One step of a `kept_ops` case, as the steps the session answered it with: an op, a frame, a connection lost or opened, or time alone. */
function keptOpsStep(session: ChatSession, each: VectorFields): Step[] {
  const read = (frame: unknown): Step => session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame))));
  const names = each.names();
  if (names.includes("op")) {
    return [makeOp(session, each.object("op"))];
  }
  if (names.includes("frame")) {
    return [read(plain(each.get("frame")))];
  }
  if (!names.includes("connection")) {
    return [session.timePassed()];
  }
  if (each.text("connection") === "lost") {
    return [session.disconnected()];
  }
  // A connection opens at this version's minor unless the step names another (rule 377).
  const minor = names.includes("minor") ? each.integer("minor") : SESSION_MINOR;
  return [session.connected(), ...[{ ...SESSION_WELCOME, minor, serverMinor: minor }, ...KEPT_SYNC].map(read)];
}

// A client of the shared side with a clock of its own makes ops, reads frames, loses and opens connections and lets time pass, in the
// case's order; what it sent, what it reported of its ops and what it still keeps are compared whole (rules 148, 174 and 176).
function checkKeptOps(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("kept_ops has no errors");
  }
  let now = 0;
  const session = new ChatSession({ afterSeq: 0, newId: () => "unused", now: () => now });
  const steps: Step[] = [];
  const opened = new VectorFields(
    new Map<string, VectorValue>([
      ["at", 0],
      ["connection", "opened"],
    ]),
  );
  for (const each of [opened, ...vector.inputs.array("steps")]) {
    if (!(each instanceof VectorFields)) {
      throw new Error("a step is an object");
    }
    now = each.integer("at");
    steps.push(...keptOpsStep(session, each));
  }
  const kept = [...session.notes.ops.keys(), ...session.keeping.ops.keys()];
  expect({ sent: steps.flatMap(opsSent), results: steps.flatMap(opsReported), kept }).toEqual(plain(vector.expected));
}

// A client that lists no notes reads the case's frames; what it was told a removal for good took is compared whole (rule 175).
function checkRemovedTold(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("removed_told has no errors");
  }
  const session = new ChatSession({ afterSeq: 0, newId: () => "unused" });
  session.connected();
  const removed: unknown[] = [];
  for (const frame of [SESSION_WELCOME, { type: "pong" }, ...vector.inputs.array("frames").map(plain)]) {
    for (const event of session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame)))).events) {
      if (event.kind === "notes" && (event.removed !== undefined || event.forgotten !== undefined)) {
        removed.push({ store: event.store, ...event.removed, ...event.forgotten });
      }
    }
  }
  expect({ removed }).toEqual(plain(vector.expected));
}

// A client that shows pages on a connection of this version's minor, its sync over, asks for its list and reads the case's frames. Its ids
// for lists are `list-1`, `list-2` and so on; what it then holds (each page's id and version), and how often it listed, are compared whole.
// A client that shows sources on a connection of this version's minor, its sync over, asks for its list (of the case's `kind` when it has
// one) and reads the case's frames. Its ids for lists are `list-1`, `list-2` and so on; what it then holds, and how often it listed, are
// compared whole.
function checkHeldSources(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("held_sources has no errors");
  }
  let made = 0;
  const session = new ChatSession({
    afterSeq: 0,
    newId: () => {
      made += 1;
      return `list-${made}`;
    },
  });
  let lists = 0;
  const count = (step: Step): void => {
    lists += step.frames.filter((wire) => {
      const sent = decodeClientFrame(wire);
      return sent.ok && sent.frame.type === "sources_list";
    }).length;
  };
  session.connected();
  for (const frame of [SESSION_WELCOME, { type: "pong" }]) {
    session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame))));
  }
  const kind = vector.inputs.names().includes("kind") ? vector.inputs.text("kind") : undefined;
  count(session.listSources(kind));
  for (const frame of vector.inputs.array("frames").map(plain)) {
    count(session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame)))));
  }
  const held = session.sources;
  expect({
    sources: held.sources.map(({ source, version, state, facts }) => ({ source, version, state, facts })),
    more: held.more,
    lists,
  }).toEqual(plain(vector.expected));
}

function checkHeldPages(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("held_pages has no errors");
  }
  let made = 0;
  const session = new ChatSession({
    afterSeq: 0,
    newId: () => {
      made += 1;
      return `list-${made}`;
    },
  });
  let lists = 0;
  const count = (step: Step): void => {
    lists += step.frames.filter((wire) => {
      const sent = decodeClientFrame(wire);
      return sent.ok && sent.frame.type === "pages_list";
    }).length;
  };
  session.connected();
  for (const frame of [SESSION_WELCOME, { type: "pong" }]) {
    session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame))));
  }
  count(session.listPages());
  for (const frame of vector.inputs.array("frames").map(plain)) {
    count(session.received(encodeServerFrame(typed(serverFrameSchema.safeParse(frame)))));
  }
  const held = session.pages;
  expect({
    pages: held.pages.map(({ page, version, importance, importanceBy }) => ({
      page,
      version,
      ...(importance === undefined ? {} : { importance }),
      ...(importanceBy === undefined ? {} : { importanceBy }),
    })),
    more: held.more,
    lists,
  }).toEqual(plain(vector.expected));
}

// The server's answer, in the codec it shares with every client, to a session or a message it can't check or store once the backend holds
// no such account (rule 262).
function checkAccountGone(vector: VectorCase): void {
  const frame = typed(clientFrameSchema.safeParse(plain(vector.inputs.get("frame"))));
  if (frame.type !== "session" && frame.type !== "send" && frame.type !== "steer") {
    throw new Error("account_gone takes a session, a send or a steer");
  }
  const answer = accountGoneAnswer(frame, vector.inputs.integer("minor"));
  if ("error" in vector) {
    const carried = frame.type === "session" ? {} : { clientMessageId: frame.clientMessageId };
    expect(answer).toEqual({ type: "error", code: vector.error, version: PROTOCOL_VERSION, ...carried });
  } else {
    expect({ answered: answer !== undefined }).toEqual(plain(vector.expected));
  }
}

function checkNotKept(vector: VectorCase): void {
  const clientMessageId = vector.inputs.text("clientMessageId");
  const speech: Speech = { minor: PROTOCOL_MINOR, caps: new Set(vector.inputs.boolean("speaks") ? ["send_not_kept"] : []) };
  const answer = notKeptAnswer(clientMessageId, vector.inputs.integer("times"), speech);
  if ("error" in vector) {
    expect(answer).toEqual({ type: "error", code: vector.error, version: PROTOCOL_VERSION, clientMessageId });
  } else {
    expect({ close: answer !== undefined && "close" in answer ? answer.close : null }).toEqual(plain(vector.expected));
  }
}

function checkRelayAnswer(vector: VectorCase): void {
  const role = oneOf<RelayRole>(vector.inputs.text("role"), ["client", "companion", "box", "host"]);
  const refused = relayRefusal(role, vector.inputs.integer("minor"), vector.inputs.text("type"));
  if ("error" in vector) {
    expect(refused).toBe(vector.error);
  } else {
    expect({ taken: refused === undefined }).toEqual(plain(vector.expected));
  }
}

type Direction = "client>server" | "server>client" | "host>server" | "server>host";

// `to` is named only for a frame from the server, and then only when it goes to a host.
function directionOf(inputs: VectorFields): Direction {
  const from = inputs.text("from");
  const to = inputs.names().includes("to") ? inputs.text("to") : undefined;
  return oneOf<Direction>(from === "server" ? `server>${to ?? "client"}` : `${from}>${to ?? "server"}`, [
    "client>server",
    "server>client",
    "host>server",
    "server>host",
  ]);
}

function decode(direction: Direction, message: WireMessage): Decoded<unknown> {
  switch (direction) {
    case "client>server":
      return decodeClientFrame(message);
    case "server>client":
      return decodeServerFrame(message);
    case "host>server":
      return decodeHostFrame(message);
    case "server>host":
      return decodeToHostFrame(message);
  }
}

// The encoders take typed frames, so a case's frame is first checked against the schemas the encoders apply.
function encode(direction: Direction, frame: unknown, speech: Speech | undefined): string {
  switch (direction) {
    case "client>server":
      return encodeClientFrame(typed(clientFrameSchema.safeParse(frame)));
    case "server>client":
      return encodeServerFrame(typed(serverFrameSchema.safeParse(frame)), speech);
    case "host>server":
      return encodeHostFrame(typed(hostFrameSchema.safeParse(frame)));
    case "server>host":
      return encodeToHostFrame(typed(toHostFrameSchema.safeParse(frame)));
  }
}

function oneOf<Value extends string>(value: string, values: readonly Value[]): Value {
  const found = values.find((known) => known === value);
  if (found === undefined) {
    throw new Error(`no \`${value}\` here`);
  }
  return found;
}

function typed<Frame>(parsed: { readonly success: true; readonly data: Frame } | { readonly success: false }): Frame {
  if (!parsed.success) {
    throw new FrameError("invalid_frame");
  }
  return parsed.data;
}

function wireOf(inputs: VectorFields): WireMessage {
  const wire = inputs.get("wire");
  const pad = inputs.names().includes("pad") ? inputs.integer("pad") : 0;
  if (wire instanceof Uint8Array) {
    return wire;
  }
  if (typeof wire !== "string") {
    throw new Error("wire is text or bytes");
  }
  return wire + " ".repeat(pad);
}

function directionAndType(vector: VectorCase): string {
  return `${directionOf(vector.inputs)} ${vector.inputs.object("frame").text("type")}`;
}

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  if (value instanceof Uint8Array) {
    throw new Error("frames hold no bytes");
  }
  return Array.isArray(value) ? value.map(plain) : value;
}

// UI blocks (rules 265 to 276), read by the module the loop, the server and every client share. None of these operations fails.
function checkUi(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error(`${vector.operation} has no errors`);
  }
  const { inputs } = vector;
  const names = inputs.names();
  switch (vector.operation) {
    case "ui_find":
      expect({ blocks: findUiBlocks(inputs.text("text")) }).toEqual(plain(vector.expected));
      return;
    case "ui_read":
      expect({ reading: validateUiBlock(inputs.text("body"), { open: names.includes("open") && inputs.boolean("open") }) }).toEqual(plain(vector.expected));
      return;
    case "ui_normalize":
      expect({ normalized: normalizeUiBlock(inputs.text("body")) }).toEqual(plain(vector.expected));
      return;
    default: {
      const text = inputs.text("text");
      expect({
        text: names.includes("minor") ? uiTextFor(text, { minor: inputs.integer("minor"), caps: new Set(UI_BLOCK_CAPS) }) : uiMessagePlainText(text),
      }).toEqual(plain(vector.expected));
    }
  }
}
