import { ADDABLE, ALL_COMMAND_CAPS, browserCommandLine, type CatalogOptions, syloCommandLine } from "@sylo/cli/catalog";
import type { RunOutcome } from "@sylo/loop/agent-run";
import { sparksCategories } from "@sylo/protocol/client/frames";
import { describe, expect, expectTypeOf, it } from "vitest";
import { countsInto } from "./counts.ts";
import {
  AMOUNT_BUCKETS,
  amountBucket,
  CLIENT_KINDS,
  type CountEvent,
  clientOf,
  codeOf,
  commandOf,
  connectorOf,
  currencyOf,
  DAY_ROW,
  DURATION_BUCKETS,
  durationBucket,
  encode,
  encodeDayRow,
  MESSAGE_BANDS,
  messageBand,
  modelOf,
  type Pseudonym,
  SPEND_BANDS,
  spendBand,
  spendEvent,
  stopOf,
  TASK_BANDS,
  type TURN_OUTCOMES,
  taskBand,
} from "./events.ts";

/** A made-up pseudonym of the right form, with too little entropy to be taken for a secret. */
const PSEUDONYM = "ab".repeat(16);

const EVERY: readonly CountEvent[] = [
  { name: "message_sent", from: "person" },
  { name: "message_sent", from: "sylo" },
  { name: "task_started", kind: "browser" },
  { name: "task_ended", outcome: "failed" },
  spendEvent(0.0123, "chat"),
  { name: "connector_used", provider: connectorOf("gmail") },
  { name: "payment_made_by_sylo", amount: amountBucket(42), currency: currencyOf("EUR") },
  { name: "call_placed", under: "envelope" },
  { name: "session_ended", duration: durationBucket(90_000) },
  { name: "account_day", spendCents: 12, messages: 7, tasksStarted: 2, tasksEnded: 2, connectors: 1 },
];

describe("the counts are a closed set", () => {
  it("makes one fixed-shape point per event, whose text is only words of the set", () => {
    const words = new Set<string>([
      "unknown",
      "free",
      "person",
      "sylo",
      "browser",
      "failed",
      "chat",
      "gmail",
      "other",
      ...AMOUNT_BUCKETS,
      "EUR",
      "envelope",
      ...DURATION_BUCKETS,
      ...CLIENT_KINDS,
      ...SPEND_BANDS,
      ...MESSAGE_BANDS,
      ...TASK_BANDS,
    ]);
    for (const event of EVERY) {
      const point = encode(event, { plan: "free", client: "app" });
      expect(point, event.name).toBeDefined();
      expect(point?.indexes).toEqual([event.name]);
      expect(point?.blobs).toHaveLength(5);
      for (const blob of point?.blobs ?? []) {
        expect(blob === "" || words.has(blob), `${event.name}: ${blob}`).toBe(true);
      }
      expect(point?.doubles[0]).toBe(1);
    }
  });

  it("books a spend in hundredths of a cent, and a payment only in its bucket and currency", () => {
    expect(encode(spendEvent(0.0123, "images"))?.doubles).toEqual([1, 1.23]);
    expect(encode({ name: "payment_made_by_sylo", amount: amountBucket(199.99), currency: currencyOf("ZZZ") })?.blobs.slice(2, 4)).toEqual(["50-200", "other"]);
    expect([5, 10, 49.99, 50, 199, 200, 999, 1000].map(amountBucket)).toEqual(["<10", "10-50", "10-50", "50-200", "50-200", "200-1000", "200-1000", "1000+"]);
    expect([0, 59_999, 60_000, 300_000, 900_000, 3_600_000].map(durationBucket)).toEqual(["<1m", "<1m", "1-5m", "5-15m", "15-60m", "60m+"]);
    expect(sparksCategories).toContain("chat");
  });

  it("refuses an id, a word or a shop where an enum goes, at compile time and at run time", () => {
    // @ts-expect-error a count has no field for a user's id
    const withId: CountEvent = { name: "message_sent", from: "person", userId: "u-123" };
    // @ts-expect-error a field of an event is one of its words, never free text
    const withText: CountEvent = { name: "message_sent", from: "hello, it is me" };
    // @ts-expect-error a connector is a catalogue name made by `connectorOf`, never a bare string
    const withShop: CountEvent = { name: "connector_used", provider: "corner-shop.example.com" };
    // @ts-expect-error an unlisted event has no point
    const unlisted: CountEvent = { name: "page_opened", url: "https://example.com/private" };
    for (const hostile of [withText, withShop, unlisted]) {
      expect(encode(hostile)).toBeUndefined();
    }
    // A stray field that got past the type is left out of the point: only the fixed columns are ever read.
    expect(JSON.stringify(encode(withId))).not.toContain("u-123");
    expect(encode({ name: "spend_booked", category: "chat", cents: Number.NaN })).toBeUndefined();
    expect(encode({ name: "spend_booked", category: "email" as never, cents: 1 })).toBeUndefined();
  });

  it("takes the plan and the client only from their words", () => {
    expect(encode(EVERY[0] as CountEvent, { plan: "someone" as never, client: "x" as never })?.blobs.slice(0, 2)).toEqual(["unknown", "unknown"]);
    expect(connectorOf("unlisted.example")).toBe("other");
    expect(currencyOf("usd")).toBe("other");
    expect(["sylo-app/1.2", "sylo-app-store/1.2", "sylo-chat/0.1.0", "curl/8", undefined].map(clientOf)).toEqual([
      "app",
      "store",
      "terminal",
      "other",
      "unknown",
    ]);
  });

  it("writes one data point to the dataset, and loses a failed write quietly", () => {
    const written: unknown[] = [];
    const counts = countsInto({ writeDataPoint: (point) => void written.push(point) });
    counts.record({ name: "call_placed", under: "approval" }, { plan: "pro" });
    counts.record({ name: "call_placed", under: "bogus" as never });
    expect(written).toEqual([{ indexes: ["call_placed"], blobs: ["pro", "unknown", "approval", "", ""], doubles: [1, 0] }]);
    const broken = countsInto({
      writeDataPoint: () => {
        throw new Error("down");
      },
    });
    expect(() => broken.record({ name: "call_placed", under: "approval" })).not.toThrow();
  });

  it("puts a day's spend, messages and tasks in their bands, edges included", () => {
    expect([0, 0.4, 1, 9.99, 10, 49, 50, 199, 200, 999, 1000, 5000].map(spendBand)).toEqual([
      "0",
      "<1c",
      "1-10c",
      "1-10c",
      "10-50c",
      "10-50c",
      "50-200c",
      "50-200c",
      "200-1000c",
      "200-1000c",
      "1000c+",
      "1000c+",
    ]);
    expect([0, 1, 5, 6, 20, 21, 100, 101].map(messageBand)).toEqual(["0", "1-5", "1-5", "6-20", "6-20", "21-100", "21-100", "100+"]);
    expect([0, 1, 2, 3, 10, 11].map(taskBand)).toEqual(["0", "1-2", "1-2", "3-10", "3-10", "10+"]);
  });

  it("makes a closed day a band point and, with a pseudonym, one row under it, and nothing that names the account", () => {
    const day: CountEvent = { name: "account_day", spendCents: 12.4, messages: 7, tasksStarted: 2, tasksEnded: 1, connectors: 3 };
    expect(encode(day, { plan: "pro", client: "app" })).toEqual({
      indexes: ["account_day"],
      blobs: ["unknown", "unknown", "10-50c", "6-20", "1-2"],
      doubles: [1, 0],
    });
    expect(encodeDayRow(day)).toBeUndefined();
    const pseudonym = PSEUDONYM as Pseudonym;
    expect(encodeDayRow(day, { plan: "pro", client: "app", pseudonym })).toEqual({
      indexes: [pseudonym],
      blobs: [DAY_ROW, "", "", "", ""],
      doubles: [1, 7, 2, 1, 12, 3],
    });
    expect(encodeDayRow({ name: "call_placed", under: "approval" }, { pseudonym })).toBeUndefined();
    expect(encodeDayRow(day, { pseudonym: "user-123" as Pseudonym })).toBeUndefined();
    expect(encode({ ...day, messages: Number.NaN })).toBeUndefined();
    // @ts-expect-error a day has no field for an account, a user or a device
    const withId: CountEvent = { ...day, userId: "u-1", accountId: "a-1" };
    expect(JSON.stringify([encode(withId), encodeDayRow(withId, { pseudonym })])).not.toMatch(/u-1|a-1/);
  });

  it("writes the band point and the row for a day, and the row only with a pseudonym", () => {
    const written: { indexes: string[] }[] = [];
    const counts = countsInto({ writeDataPoint: (point) => void written.push(point as { indexes: string[] }) });
    const day: CountEvent = { name: "account_day", spendCents: 1, messages: 1, tasksStarted: 0, tasksEnded: 0, connectors: 0 };
    counts.record(day, { plan: "free" });
    counts.record(day, { plan: "free", pseudonym: PSEUDONYM as Pseudonym });
    expect(written.map((point) => point.indexes[0])).toEqual(["account_day", "account_day", PSEUDONYM]);
  });

  it("writes nothing but the bands on the point written with a pseudonym row: no plan, client or other field", () => {
    const written: { indexes: string[]; blobs: string[]; doubles: number[] }[] = [];
    const counts = countsInto({ writeDataPoint: (point) => void written.push(point as (typeof written)[number]) });
    const day: CountEvent = { name: "account_day", spendCents: 12, messages: 7, tasksStarted: 2, tasksEnded: 1, connectors: 3 };
    counts.record(day, { plan: "pro", client: "store", pseudonym: PSEUDONYM as Pseudonym });
    expect(written).toHaveLength(2);
    const bands = written.find((point) => point.indexes[0] === "account_day");
    expect(bands).toEqual({ indexes: ["account_day"], blobs: ["unknown", "unknown", "10-50c", "6-20", "1-2"], doubles: [1, 0] });
    expect(JSON.stringify(bands)).not.toMatch(/pro|store/);
  });
});

// The two signals of how a turn and a command went, for everyone: words of closed lists and buckets, never a word, a flag, an id or a model's own name.
describe("a turn's and a command's signals", () => {
  type TurnEnded = Extract<CountEvent, { name: "turn_ended" }>;
  type CommandEnded = Extract<CountEvent, { name: "command_ended" }>;
  // Made inside each test, so a helper that is missing fails that test alone.
  const turn = (): TurnEnded => ({
    name: "turn_ended",
    outcome: "done",
    stop: stopOf("stop"),
    model: modelOf("deepseek/deepseek-v4.1-flash-1017"),
    steps: 3,
    commands: 2,
    failed: 1,
    durationMs: 12_000,
    firstMs: 800,
    cents: 0.42,
  });

  // Breaks if `encode` drops `turn_ended` or reads a column out of place.
  it("writes a finished turn as one point: its outcome, stop, model and buckets, and its cost", () => {
    expect(encode(turn(), { plan: "pro", client: "app" })).toEqual({
      indexes: ["turn_ended"],
      blobs: ["pro", "app", "done", "stop", "deepseek-v4.1-flash", "2-3", "2-3", "1", "5-15s", "<1s"],
      doubles: [1, 0.42],
    });
    // A turn that showed nothing first, ran nothing and took long.
    expect(
      encode({ ...turn(), outcome: "failed", stop: stopOf(undefined), steps: 0, commands: 0, failed: 0, durationMs: 400_000, firstMs: undefined, cents: 0 })
        ?.blobs,
    ).toEqual(["unknown", "unknown", "failed", "none", "deepseek-v4.1-flash", "0", "0", "0", "5m+", "none"]);
  });

  // Breaks if a bucket's edge moves or a value falls in its neighbour.
  it("puts steps, commands, durations and the first word in their buckets, edges included", () => {
    const blobs = (fields: Partial<TurnEnded>) => encode({ ...turn(), ...fields })?.blobs ?? [];
    expect([0, 1, 2, 3, 4, 7, 8, 15, 16, 90].map((steps) => blobs({ steps })[5])).toEqual(["0", "1", "2-3", "2-3", "4-7", "4-7", "8-15", "8-15", "16+", "16+"]);
    expect([0, 1, 2, 3, 4, 7, 8, 40].map((commands) => blobs({ commands })[6])).toEqual(["0", "1", "2-3", "2-3", "4-7", "4-7", "8+", "8+"]);
    expect([0, 1, 3, 8].map((failed) => blobs({ failed })[7])).toEqual(["0", "1", "2-3", "8+"]);
    expect([0, 1_999, 2_000, 4_999, 5_000, 14_999, 15_000, 59_999, 60_000, 299_999, 300_000].map((durationMs) => blobs({ durationMs })[8])).toEqual([
      "<2s",
      "<2s",
      "2-5s",
      "2-5s",
      "5-15s",
      "5-15s",
      "15-60s",
      "15-60s",
      "1-5m",
      "1-5m",
      "5m+",
    ]);
    expect([undefined, 0, 999, 1_000, 2_999, 3_000, 9_999, 10_000].map((firstMs) => blobs({ firstMs })[9])).toEqual([
      "none",
      "<1s",
      "<1s",
      "1-3s",
      "1-3s",
      "3-10s",
      "3-10s",
      "10s+",
    ]);
  });

  // Breaks if a model id, a stop reason or an outcome outside the lists reaches a blob.
  it("names a model only by its family, and a stop reason only from pi's words", () => {
    expect(
      ["deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4.1-flash-1017", "openai/gpt-oss-120b", "anthropic/some-model", "", undefined].map(modelOf),
    ).toEqual(["deepseek-v4.1-flash", "deepseek-v4.1-flash", "gpt-oss-120b", "other", "other", "other"]);
    expect(["stop", "toolUse", "length", "error", "aborted", "something new", undefined].map(stopOf)).toEqual([
      "stop",
      "toolUse",
      "length",
      "error",
      "aborted",
      "other",
      "none",
    ]);
    expect(encode({ ...turn(), model: "own" })?.blobs[4]).toBe("own");
    expect(encode({ ...turn(), model: "uncensored" })?.blobs[4]).toBe("uncensored");
  });

  // Breaks if `command_ended` is not written, or its code is not the one the command ended with.
  it("writes a failed command as one point with its catalogue name, outcome, code and duration bucket", () => {
    expect(
      encode({ name: "command_ended", command: commandOf("note add"), outcome: "refused", code: codeOf("missing_flag"), durationMs: 40 }, { plan: "free" }),
    ).toEqual({ indexes: ["command_ended"], blobs: ["free", "unknown", "note add", "refused", "missing_flag", "<100ms"], doubles: [1, 0] });
    const ended = (durationMs: number) =>
      encode({ name: "command_ended", command: commandOf("time now"), outcome: "ran", code: codeOf(undefined), durationMs })?.blobs.slice(2);
    expect(ended(5)).toEqual(["time now", "ran", "none", "<100ms"]);
    expect([99, 100, 999, 1_000, 4_999, 5_000, 29_999, 30_000].map((ms) => ended(ms)?.[3])).toEqual([
      "<100ms",
      "100ms-1s",
      "100ms-1s",
      "1-5s",
      "1-5s",
      "5-30s",
      "5-30s",
      "30s+",
    ]);
  });

  // Breaks if `commandOf` lets through a name the catalogue does not hold (a Hub app's, a typo, a line with a flag) or `codeOf` free text.
  it("names an uncatalogued command and an unlisted code `other`", () => {
    expect(["note add", "mail send", "note", "zzz frob", "note add --text secret", "my-hub-app run", "", undefined].map(commandOf)).toEqual([
      "note add",
      "mail send",
      "note",
      "other",
      "other",
      "other",
      "other",
      "other",
    ]);
    expect(["not_found", "unknown_action", "still_running", "expired", "my handler's own words", undefined].map(codeOf)).toEqual([
      "not_found",
      "unknown_action",
      "still_running",
      "expired",
      "other",
      "none",
    ]);
  });

  // Breaks if a text field can be built for either event, or a value cast past the type reaches a point.
  it("refuses text where a word or a number goes, at compile time and at run time", () => {
    const command: CommandEnded = { name: "command_ended", command: commandOf("note add"), outcome: "ran", code: codeOf(undefined), durationMs: 1 };
    // @ts-expect-error a command is a catalogue name made by `commandOf`, never a bare string
    const bareCommand: CountEvent = { ...command, command: "note add --text my secret" };
    // @ts-expect-error a code is one of the listed codes, never a handler's words
    const freeCode: CountEvent = { ...command, code: "could not reach bob@example.com" };
    // @ts-expect-error a turn's model is a family word, never a model id
    const modelId: CountEvent = { ...turn(), model: "anthropic/some-model" };
    // @ts-expect-error a stop reason is one of pi's words
    const stopText: CountEvent = { ...turn(), stop: "the person said stop" };
    // @ts-expect-error a turn has no field for an account, a conversation or a message
    const withIds: CountEvent = { ...turn(), accountId: "a-1", conversation: "c-1", text: "hello" };
    for (const hostile of [bareCommand, freeCode, modelId, stopText]) {
      expect(encode(hostile), JSON.stringify(hostile)).toBeUndefined();
    }
    expect(JSON.stringify(encode(withIds))).not.toMatch(/a-1|c-1|hello/);
    expect(encode({ ...turn(), outcome: "maybe" as never })).toBeUndefined();
    expect(encode({ ...command, outcome: "exploded" as never })).toBeUndefined();
    for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      expect(encode({ ...turn(), steps: bad }), `steps ${bad}`).toBeUndefined();
      expect(encode({ ...turn(), cents: bad }), `cents ${bad}`).toBeUndefined();
      expect(encode({ ...turn(), firstMs: bad }), `first ${bad}`).toBeUndefined();
      expect(encode({ ...command, durationMs: bad }), `duration ${bad}`).toBeUndefined();
    }
  });

  // Breaks if `commandOf` reads a partial catalogue: a namespace or action that only some deployments, accounts or capabilities offer (music, the ledger, bundles,
  // `mac do`, the Hub in chat) would be counted as `other`. Every pair of the catalogue's switches is built as the command line builds it.
  it("names every command any command line offers by itself, whatever switches built the line", () => {
    const switches: readonly Partial<CatalogOptions>[] = [
      { hands: true },
      { sandbox: true },
      { ledger: true },
      { coreMemory: true },
      { learnedSkills: true },
      { chats: true },
      { profiles: true },
      { recallChecks: true },
      { bundles: true },
      { folders: true },
      { home: true },
      { callsSoon: true },
      { hq: true },
      { inBrowser: true },
      { apps: ADDABLE.map((each) => each.app) },
      ...[...ALL_COMMAND_CAPS].map((cap) => ({ caps: new Set([cap]) })),
    ];
    const lines = [browserCommandLine(), syloCommandLine({ testActions: true })];
    for (const [at, one] of switches.entries()) {
      for (const other of switches.slice(at + 1)) {
        const caps = new Set([...(one.caps ?? []), ...(other.caps ?? [])]);
        lines.push(syloCommandLine({ testActions: false, ...one, ...other, ...(caps.size > 0 ? { caps } : {}) }));
      }
    }
    const offered = new Set(lines.flatMap((line) => line.catalog.actions.map((action) => `${action.namespace} ${action.action}`)));
    expect(offered.size).toBeGreaterThan(200);
    const misnamed = [...offered].filter((name) => commandOf(name) !== name);
    expect(misnamed).toEqual([]);
    for (const name of ["music make", "ledger show", "bundle install", "memory review", "mac do", "hq search", "browser open"]) {
      expect(offered.has(name), name).toBe(true);
    }
  });

  it("covers every outcome a turn can end with", () => {
    // The list `encode` checks a turn's outcome against, not only the field's type: a word the loop adds and the list lacks would drop every such turn.
    expectTypeOf<(typeof TURN_OUTCOMES)[number]>().toEqualTypeOf<RunOutcome>();
  });
});
