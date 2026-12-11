// No surface draws a model-written label raw. A task's label, its question, its steps, and what it found or told the person are written by a model, which
// puts a mouse, a bell or a bold mark in them now and then (the Tasks sheet once drew "On amazon.com · 🖱️ MX Master 3S prices"). They enter the app in one
// place, the run book (./runs.ts, `shownWords`), and every reader that builds a row, a header line, a sheet or a Hub row washes what it reads again through
// `plainLine`.
//
// The guard is structural, not a list of cases: `FIELDS` names each place a model's words can arrive in, and each is dirtied ALONE (every other field of
// the run left clean or absent) and run through every reader in `SURFACES`. One dirty field per run is what makes a missing wash fail: with several dirty
// at once, a reader that skips one is shadowed by the field it does read (a label hides the steps behind it). Each surface also says which fields it draws
// and must show their words, so a reader that read nothing cannot pass for one that washed. The second half holds the list of files that read a run's
// words, so a new reader fails until it is looked at and given a surface.
import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import type { ChatSnapshot } from "../../core/chat/store";
import { readFileSync } from "../../ui/headlessChrome";
import { doingTasks } from "../chat/doing";
import { presenceOf } from "../chat/thread-map";
import { type JournalLink, LiveJournal } from "../sylo/journal/live";
import { activityOf, liveThings } from "./live-model";
import { EMPTY_BOOK, heard, type RunBook, restored, seen } from "./runs";

const AT = 1_760_000_000_000;
const ONLINE = { isOpen: true, isSynced: true };
const PICTOGRAPH = /\p{Extended_Pictographic}|[*_`#]{2}/u;

/** A model's words with a mouse, a bell and bold marks in them. */
const dirty = (words: string) => `🖱️ **${words}** 🔔`;
const step = (stepId: string, state: "running" | "done", label: string) => ({ stepId, state, label, at: AT - 1000 });

/** A run whose every word is clean; a field is dirtied by passing it in `more`. */
const run = (runId: string, more: Partial<Run> = {}): Run => ({
  runId,
  title: "Compare prices",
  state: "running",
  startedAt: AT - 60_000,
  steps: [],
  ...more,
});

/** Every string a reader built from `value`, however deep. */
function strings(value: unknown, into: string[] = []): string[] {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const each of value) strings(each, into);
  else if (value !== null && typeof value === "object") for (const each of Object.values(value)) strings(each, into);
  return into;
}

const clean = (value: unknown) => strings(value).filter((text) => PICTOGRAPH.test(text));
const shows = (value: unknown, word: string) => strings(value).some((text) => text.includes(word));

/**
 * The places a model's words enter a run, each with the word it carries (a reader that draws it must show that word, washed) and how it makes the run:
 * `make` the run with that place dirty and no other; `end` what the run's end or its read-back says (the run's title is washed by the loop, not a label).
 */
type Field = { readonly word: string; readonly make: (words: string) => Run; readonly end?: "summary" | "debrief" };
const FIELDS: readonly Field[] = [
  { word: "Lanternfish", make: (w) => run("a", { label: w }) },
  { word: "Marmoset", make: (w) => run("a", { state: "waiting", handover: true, question: w }) },
  { word: "Nautilus", make: (w) => run("a", { steps: [step("s1", "done", "Opened the shop"), step("s2", "running", w)] }) },
  { word: "Ocelot", make: (w) => run("a", { steps: [step("s1", "done", w)] }) },
  { word: "Pangolin", make: () => run("a"), end: "summary" },
  { word: "Quokka", make: () => run("a"), end: "debrief" },
];

/** The run books a field makes: the run going, or ended with its words and read back after a restart. */
function booksOf(field: Field): RunBook[] {
  const words = dirty(field.word);
  const going = seen(EMPTY_BOOK, [field.make(words)], ONLINE, AT);
  if (field.end === undefined) return [going];
  const told = { [field.end]: words };
  return [
    heard(going, { kind: "run_end", run: field.make(words), outcome: "done", at: AT, ...told }, AT),
    restored(EMPTY_BOOK, [{ runId: "c", title: "Compare prices", startedAt: AT - 60_000, outcome: "failed", endedAt: AT, ...told }]),
  ];
}

/** The chat's own connection, reduced to what the journal reads: it answers a run's detail with `detail`. */
function journalOf(detail: Record<string, unknown>) {
  const heardBy = new Set<(event: never) => void>();
  const chat = {
    takesJournal: true,
    journal: undefined,
    getSnapshot: () => ({ isOpen: true }),
    subscribe: () => () => {},
    onJournal: (listener: (event: never) => void) => (heardBy.add(listener), () => heardBy.delete(listener)),
    listJournal: () => true,
    readJournalDay: () => true,
    readRunDetail: (opId: string) => {
      for (const listener of heardBy) listener({ kind: "run_detail", opId, detail: { type: "run_detail", opId, ...detail } } as never);
      return true;
    },
  };
  const live = new LiveJournal({ newId: () => "op1" });
  live.link(chat as unknown as JournalLink);
  return live;
}

/** The chat snapshot the header's hedgehog reads: the raw protocol runs and turn steps, with the presence naming the work. */
function chatOf(state: "thinking" | "working" | "making", runs: readonly Run[], steps: readonly unknown[] = [], label?: string) {
  return {
    isOpen: true,
    status: { kind: "open" },
    presence: { type: "presence", state, since: AT, ...(label === undefined ? null : { label }) },
    runs,
    steps,
    items: [],
    cards: [],
  } as unknown as ChatSnapshot;
}

/** A reader of a run's words that builds something a person sees: `reads` the fields it draws, `read` what it builds from one field's books. */
type Surface = {
  readonly reads: readonly string[];
  readonly read: (field: Field, books: readonly RunBook[]) => unknown | Promise<unknown>;
};

const NO_NEEDS = { asks: 0, rows: false };

/** Every reader, by the file it lives in. */
const SURFACES: Record<string, Surface> = {
  "features/things/live-model.ts: the Tasks rows and every run's activity": {
    reads: ["Lanternfish", "Marmoset", "Nautilus", "Ocelot", "Pangolin"],
    read: (_field, books) =>
      books.flatMap((book) => [
        liveThings(book, new Map(), "Sylo").map((row) => ({ line: row.line, doing: row.doing, steps: row.steps, receipt: row.receipt })),
        [...book.going, ...book.ended].map((each) => activityOf(each, [], "Sylo")),
      ]),
  },
  "features/chat/doing.ts: the chat header's task line": {
    reads: ["Lanternfish", "Nautilus", "Ocelot"],
    read: (_field, books) => books.map((book) => doingTasks(book, null)),
  },
  "features/chat/thread-map.ts: the hedgehog's presence line": {
    reads: ["Lanternfish", "Nautilus"],
    read: (field) => {
      const made = field.make(dirty(field.word));
      return [
        presenceOf(chatOf("working", [made]), NO_NEEDS),
        presenceOf(
          chatOf(
            "thinking",
            [],
            made.steps?.map((each) => ({ ...each, id: each.stepId })),
          ),
          NO_NEEDS,
        ),
        presenceOf(chatOf("making", [], [], dirty(field.word)), NO_NEEDS),
      ];
    },
  },
  "features/sylo/journal/live.ts: a run's sheet": {
    reads: ["Nautilus", "Ocelot", "Pangolin", "Quokka"],
    read: async (field) => {
      const made = field.make(dirty(field.word));
      const reading = journalOf({
        runId: "r1",
        title: "Compare prices",
        steps: (made.steps ?? []).map((each) => ({ stepId: each.stepId, state: each.state, label: each.label, at: each.at })),
        startedAt: 1,
        ...(field.end === undefined ? null : { [field.end]: dirty(field.word) }),
      }).run("r1");
      await Promise.resolve();
      return reading;
    },
  },
};

describe("a model's emoji and marks in a run's words reach no reader", () => {
  test("every field is dirtied alone, and no run book keeps it", () => {
    for (const field of FIELDS) {
      for (const book of booksOf(field)) {
        const kept = [...book.going, ...book.ended].flatMap(({ steps: _steps, brief: _brief, ...words }) => clean(words));
        expect(kept, field.word).toEqual([]);
      }
    }
  });

  for (const [surface, { reads, read }] of Object.entries(SURFACES)) {
    test(`${surface} draws none of them, and draws the words it reads`, async () => {
      for (const field of FIELDS) {
        const out = await read(field, booksOf(field));
        expect(clean(out), `${field.word} through ${surface}`).toEqual([]);
        // the words are there, washed: a reader that read nothing would pass the check above for the wrong reason
        if (reads.includes(field.word)) expect(shows(out, field.word), `${surface} draws ${field.word}`).toBe(true);
      }
    });
  }
});

// the app's tests have no Node types: the few Node modules this needs, typed here (the convention of ui/headlessChrome.ts)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readdirSync(path: string): string[]; statSync(path: string): { isDirectory(): boolean } };

describe("the files that read a run's words are the ones that wash them", () => {
  const root = filePathOf(new URL("../../", import.meta.url));
  const join = (...parts: string[]) => parts.join("/").replace(/\/\/+/g, "/");
  const relative = (from: string, to: string) => to.slice(from.length);

  /** Every file that names the run book's or the protocol's run types, and whether it washes what it reads (through `plainLine`, `shownWords` or `washedLine`). */
  const READERS: readonly string[] = [
    "features/apps/building.ts",
    "features/background/model.ts",
    "features/background/task.ts",
    // reads a run step's kind and label only to tell a picture's shape, and draws none of its words (the place's title is "")
    "features/chat/cards/artifacts/picture-making.ts",
    "features/chat/dev/app-card.ts",
    "features/chat/doing.ts",
    "features/chat/needs/select.ts",
    "features/chat/started.ts",
    "features/sylo/journal/live.ts",
    "features/sylo/journal/runView.ts",
    "features/sylo/journal/sample.ts",
    "features/sylo/journal/task-read.ts",
    "features/sylo/journal/types.ts",
    "features/things/dev-runs.ts",
    "features/things/in-flight.ts",
    "features/things/kept-runs.ts",
    "features/things/live-model.ts",
    "features/things/restore.ts",
    "features/things/run-link.ts",
    "features/things/runs.ts",
  ];

  function sources(dir: string, into: string[] = []): string[] {
    for (const name of fs.readdirSync(dir)) {
      const path = join(dir, name);
      if (fs.statSync(path).isDirectory()) sources(path, into);
      else if (/\.(ts|tsx)$/.test(name) && !/\.(test|fixtures)\./.test(name)) into.push(path);
    }
    return into;
  }

  test("a new file that reads the run book's types is added here only once it washes what it draws", () => {
    const found = sources(root)
      .filter((path) => /\b(GoingRun|EndedRun|RunBook|RunDetail|RunStep)\b/.test(readFileSync(path, "utf8")))
      .map((path) => relative(root, path))
      .sort();
    expect(found).toEqual([...READERS].sort());
  });

  // per file, not per field: it catches a reader whose wash import was deleted whole. The behaviour above, one field at a time, is what catches a skipped field.
  test("the readers that draw a run's label, question, summary or step still call a wash", () => {
    const WASHED = /\b(plainLine|shownWords|washedTitle|titleWords|stepWords)\(/;
    for (const file of [
      "features/apps/building.ts",
      "features/chat/doing.ts",
      "features/things/live-model.ts",
      "features/sylo/journal/live.ts",
      "features/sylo/journal/words.ts",
      "features/chat/thread-map.ts",
    ]) {
      expect(WASHED.test(readFileSync(join(root, file), "utf8")), file).toBe(true);
    }
  });
});
