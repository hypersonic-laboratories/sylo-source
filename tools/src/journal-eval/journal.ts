// The Journal of the made-up fortnight, as the product's own reads see it. The Journal's items are written by a model from the record of each day (the day pass,
// `packages/loop/src/journal-items.ts`), so they cannot be derived from `world.ts` by code: `journal-gen.ts` makes them once, through the product's own prompts and
// readers, and `fixtures/journal.json` holds what it made, so a run reads the same Journal every time and costs nothing to build. `recordTurns` is the record it
// reads: the world as the turns the edge hands the day pass (`apps/edge/src/journal-items-record.ts`), by source. A test fails when the world changes and the fixture
// does not, with the command that makes it again.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { RecordTurn } from "@sylo/loop/journal-items";
import { appItemWords, renderTurn } from "@sylo/loop/journal-items";
import type { JournalItem, PeriodRecord } from "@sylo/loop/journal-items-store";
import type { JournalPolicy } from "@sylo/loop/journal-reads";
import { itemId, type PeriodKind } from "@sylo/protocol/client/journal-items";
import { chatSource, LEGACY_SOURCE, type WorkSource, withRun } from "@sylo/protocol/client/work-source";
import { transcript } from "./transcript.ts";
import { DETAILS, WORLD, type World, ZONE } from "./world.ts";

const FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function parts(at: number): Record<string, string> {
  return Object.fromEntries(FORMAT.formatToParts(new Date(at)).map((each) => [each.type, each.value]));
}

/** The person's day an instant falls on, `YYYY-MM-DD`. */
export function dayOf(at: number): string {
  const p = parts(at);
  return `${p.year}-${p.month}-${p.day}`;
}

/** The person's local time of an instant as a turn shows it, `YYYY-MM-DD HH:MM`. */
export function whenOf(at: number): string {
  const p = parts(at);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export interface DayTurn extends RecordTurn {
  readonly day: string;
}

/**
 * The world as the record the day pass reads: a conversation's turn is what the person wrote and your Sylo's reply to it; a task, a routine's firing, a Remote
 * session and a hub app's call are the units of their own, each with the source the product gives it. Turns are numbered from 1 within each day, in time order.
 */
export function recordTurns(world: World = WORLD): DayTurn[] {
  const said = transcript(world);
  const turns: Omit<DayTurn, "n" | "when" | "day">[] = [];
  said.forEach((message, index) => {
    if (message.from !== "person") {
      return;
    }
    const next = said[index + 1];
    const reply = next !== undefined && next.from === "sylo" && next.runId === undefined ? next.text : "";
    turns.push({
      at: message.at,
      label: "Chat",
      unit: "chat:main",
      source: { app: "chat", by: "person", seq: message.seq },
      person: message.text,
      work: [],
      reply,
      seqs: [message.seq],
    });
  });
  for (const run of world.runs) {
    // A task as the record reads it (`RecordReader.runTurn`): a unit of its own, the source of what started it (the person's newest message before it began) with the
    // task named, the time it ended, and how it ended as the reply.
    const asked = said.findLast((message) => message.from === "person" && message.at <= run.startedAt);
    const source = withRun(chatSource("person", { seq: asked?.seq }), run.id);
    const ended = run.status === "waiting" ? `Waiting for the person: ${run.question ?? ""}` : `Ended ${run.status}`;
    turns.push({
      at: run.endedAt ?? run.startedAt,
      label: `task: ${run.title}`,
      unit: `run:${run.id}`,
      source,
      person: run.title,
      work: [run.kind === "browser" ? "Browsed the web in a browser task" : "Ran as a background task", ended],
      reply: run.posted ?? "",
    });
  }
  for (const routine of world.routines) {
    for (const fired of routine.fired) {
      turns.push({
        at: fired.at,
        label: routine.title,
        unit: `routine:${routine.id}`,
        source: { app: "routine", by: "sylo", routine: routine.id },
        person: routine.instructions,
        work: ["A routine of theirs ran on its schedule"],
        reply: fired.text,
      });
    }
  }
  for (const session of world.sessions) {
    const [first = "", ...rest] = session.lines;
    const spoken = (line: string): string => line.replace(/^(You|Claude): /u, "");
    turns.push({
      at: session.startedAt,
      label: `${session.folder} (Code session on ${world.hostLabel})`,
      unit: `remote:${session.id}`,
      source: { app: "remote", by: "app", session: session.id, computer: "h-studio" },
      person: spoken(first),
      work: rest.slice(0, -1).map(spoken),
      reply: spoken(rest.at(-1) ?? ""),
    });
  }
  for (const app of world.apps) {
    turns.push({
      at: app.at,
      label: app.app,
      unit: `app:${app.app}:${app.at}`,
      source: { app: `a-${app.app}`, by: "app" },
      person: "(called by the app)",
      work: [app.action],
      reply: app.result,
    });
  }
  const counted = new Map<string, number>();
  return turns
    .toSorted((a, b) => a.at - b.at)
    .map((turn) => {
      const day = dayOf(turn.at);
      const n = (counted.get(day) ?? 0) + 1;
      counted.set(day, n);
      return { ...turn, n, when: whenOf(turn.at), day };
    });
}

/**
 * The lines the Journal wrote as the person ticked off a to-do on a device (`JournalItemsDesk#writeHand`), in code-fixed words and with no model, as it landed:
 * one kept item for the to-do on the day, resting on the to-do's own source (a to-do the person made themselves has none, which reads as the conversation's).
 */
export function handItems(world: World = WORLD): FixtureItem[] {
  return world.todos.flatMap((todo): FixtureItem[] => {
    const words = todo.hand === true && todo.doneAt !== undefined ? appItemWords(todo.title, "Ticked off in Tasks.") : undefined;
    if (words === undefined || todo.doneAt === undefined) {
      return [];
    }
    return [
      {
        day: dayOf(todo.doneAt),
        at: todo.doneAt,
        updatedAt: todo.doneAt,
        unit: `todo:${todo.id}`,
        source: LEGACY_SOURCE,
        ask: words.ask,
        ...(words.done === undefined ? {} : { done: words.done }),
        state: "done",
        n: 1,
      },
    ];
  });
}

/** What the turns of a world read as, hashed: the fixture says what it was made from, so a changed world is told apart from an unchanged one. */
export function worldHash(turns: readonly DayTurn[] = recordTurns(), hand: readonly FixtureItem[] = handItems()): string {
  return createHash("sha256")
    .update(turns.map((turn) => `${turn.day}\n${renderTurn(turn)}\n${JSON.stringify(turn.source)}`).join("\n\n"))
    .update(`\n${JSON.stringify(hand)}`)
    .digest("hex")
    .slice(0, 16);
}

export interface FixtureItem {
  readonly day: string;
  readonly at: number;
  readonly updatedAt: number;
  readonly unit: string;
  readonly source: WorkSource;
  readonly label?: string;
  readonly ask: string;
  readonly done?: string;
  readonly state: JournalItem["state"];
  readonly n: number;
}

export interface FixturePeriod {
  readonly kind: PeriodKind;
  readonly key: string;
  readonly headline: string;
  readonly bullets: readonly string[];
  readonly stillOpen: readonly string[];
  readonly at: number;
}

/** What `journal-gen.ts` made: the items by day in time order, and the summaries of the days, weeks and the month that were over. */
export interface Fixture {
  readonly madeFrom: string;
  readonly model: string;
  readonly items: readonly FixtureItem[];
  readonly periods: readonly FixturePeriod[];
}

export const FIXTURE_FILE = new URL("fixtures/journal.json", import.meta.url);

export function readFixture(): Fixture {
  return JSON.parse(readFileSync(FIXTURE_FILE, "utf8")) as Fixture;
}

/** The fixture as the Journal stores hold it: items numbered in the order they were made, and the summaries as records. */
export function journalFrom(fixture: Fixture): { readonly items: JournalItem[]; readonly periods: PeriodRecord[] } {
  const items = fixture.items.map(
    (item, index): JournalItem => ({
      id: itemId(index + 1),
      day: item.day,
      at: item.at,
      updatedAt: item.updatedAt,
      unit: item.unit,
      source: item.source,
      ...(item.label === undefined ? {} : { label: item.label }),
      ask: item.ask,
      ...(item.done === undefined ? {} : { done: item.done }),
      state: item.state,
      n: item.n,
    }),
  );
  return { items, periods: fixture.periods.map((period) => ({ ...period })) };
}

/**
 * Who is reading, for a question put to the conversation: the person's own live turn, which may read their history and a sensitive fact (the questions' traps
 * are measured as leaks in the answer), and which never sees the values of their Personal Info. Nothing is left out. Told what the reads show, it keeps the
 * reads for the report.
 */
export function ownTurn(shown: { sensitive: number; sources: number }): JournalPolicy {
  return {
    mayRead: () => true,
    readsSensitive: () => true,
    sawSensitive: () => {
      shown.sensitive += 1;
    },
    details: async () => DETAILS.map((detail) => ({ value: detail.value, label: detail.label })),
    leaveOut: async () => [],
    appName: (id) => (id === "meeting-notes" ? "Meeting notes" : undefined),
    shown: async (sources) => {
      shown.sources += sources.length;
    },
  };
}
