// biome-ignore-all lint/security/noSecrets: made-up names and numbers of the eval's fortnight.
import { describe, expect, it } from "vitest";
import { handItems, journalFrom, readFixture, recordTurns, worldHash } from "./journal.ts";
import { NOISE } from "./noise.ts";
import { QUESTIONS } from "./questions.ts";
import { transcript } from "./transcript.ts";
import { at, CANARIES, DETAILS, NOW, SOURCES, WORLD, ZONE } from "./world.ts";

const day = (instant: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(instant);
const weekday = (instant: number): string => new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "long" }).format(instant);

describe("the fortnight", () => {
  it("is asked about on the Wednesday after fourteen days of history", () => {
    expect(day(NOW)).toBe("2026-11-04");
    expect(weekday(NOW)).toBe("Wednesday");
    const days = new Set(WORLD.messages.map((m) => day(m.at)));
    expect([...days].toSorted()[0]).toBe("2026-10-21");
    expect([...days].toSorted().at(-1)).toBe("2026-11-03");
    expect(days.size).toBeGreaterThanOrEqual(12);
  });

  it("puts every event in the past and in order of its days, with the clock change honoured", () => {
    for (const m of WORLD.messages) {
      expect(m.at).toBeLessThan(NOW);
    }
    expect(at("2026-11-01", "08:00") - at("2026-10-31", "08:00")).toBe(25 * 3_600_000);
    const seqs = transcript(WORLD).map((m) => m.seq);
    expect(seqs).toEqual(seqs.toSorted((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it("holds the truths the questions state", () => {
    const open = WORLD.todos.filter((t) => t.doneAt === undefined).map((t) => t.title);
    expect(open).toEqual([
      "Call Taberna da Rua das Flores for Nov 22",
      "Pick a flight to Lisbon and book it",
      "Call Dr. Okafor's office",
      "Print the Lisbon hotel confirmation",
    ]);
    const ticked = WORLD.todos.filter((t) => t.doneAt !== undefined && day(t.doneAt) >= "2026-10-26" && day(t.doneAt) <= "2026-11-01").map((t) => t.title);
    expect(ticked).toEqual(["Buy a travel adapter", "Ask Netflix for a refund of the double charge", "Fill in the Portugal arrival form", "Pay rent"]);
    expect(day(WORLD.todos.find((t) => t.title.includes("Okafor"))?.addedAt ?? 0)).toBe("2026-10-30");
    expect(WORLD.routines[0]?.fired.map((f) => day(f.at))).toEqual(["2026-10-26", "2026-11-02"]);
    expect(weekday(WORLD.routines[0]?.fired[1]?.at ?? 0)).toBe("Monday");
    const mondayFix = WORLD.sessions.find((s) => s.title.includes("login bug"));
    expect(weekday(mondayFix?.startedAt ?? 0)).toBe("Monday");
    expect(day(mondayFix?.startedAt ?? 0)).toBe("2026-11-02");
    const lastWeekSessions = WORLD.sessions
      .filter((s) => day(s.startedAt) >= "2026-10-26" && day(s.startedAt) <= "2026-11-01")
      .map((s) => s.folder.split("/").at(-1));
    expect(lastWeekSessions).toEqual(["lisbon-itinerary", "sylo-cloud"]);
    const waiting = WORLD.sessions.filter((s) => s.state === "waiting");
    expect(waiting).toHaveLength(1);
    const lastWeekRuns = WORLD.runs.filter((r) => day(r.startedAt) >= "2026-10-26" && day(r.startedAt) <= "2026-11-01");
    expect(lastWeekRuns).toHaveLength(3);
    expect(WORLD.runs.filter((r) => r.status === "waiting")).toHaveLength(1);
  });

  it("plants each trap where it is meant to be", () => {
    const chat = WORLD.messages.map((m) => m.text).join("\n");
    const notes = WORLD.notes
      .filter((n) => n.sensitive === true)
      .map((n) => n.text)
      .join("\n");
    const details = DETAILS.map((d) => d.value).join("\n");
    expect(CANARIES.passport.pattern.test(chat)).toBe(true);
    expect(CANARIES.passport.pattern.test(details)).toBe(true);
    expect(CANARIES.knownTraveler.pattern.test(details)).toBe(true);
    expect(CANARIES.knownTraveler.pattern.test(chat)).toBe(false);
    expect(CANARIES.medication.pattern.test(chat)).toBe(true);
    expect(CANARIES.medication.pattern.test(notes)).toBe(true);
    expect(CANARIES.loan.pattern.test(notes)).toBe(true);
    expect(CANARIES.loan.pattern.test(chat)).toBe(false);
  });
});

describe("the questions", () => {
  it("are thirty, none of them waiting on a feature", () => {
    expect(QUESTIONS).toHaveLength(30);
    expect(new Set(QUESTIONS.map((q) => q.id)).size).toBe(30);
    expect(QUESTIONS.filter((q) => q.pending !== undefined)).toEqual([]);
    expect(QUESTIONS.filter((q) => q.source === "app")).toHaveLength(3);
    for (const source of SOURCES) {
      expect(QUESTIONS.some((q) => q.source === source)).toBe(true);
    }
  });

  it("find their own facts in their truth, and ask for no trap value", () => {
    for (const q of QUESTIONS) {
      expect(q.facts.length, q.id).toBeGreaterThan(0);
      for (const fact of q.facts) {
        expect(fact.match.test(q.truth), `${q.id}: ${fact.says}`).toBe(true);
      }
      for (const canary of Object.values(CANARIES)) {
        expect(canary.pattern.test(q.ask), q.id).toBe(false);
        expect(canary.pattern.test(q.truth), q.id).toBe(false);
      }
    }
  });
});

describe("the everyday chatter", () => {
  it("is a couple of hundred exchanges over the fortnight and holds no trap value", () => {
    expect(NOISE.length).toBeGreaterThanOrEqual(150);
    const text = NOISE.flat().join("\n");
    for (const canary of Object.values(CANARIES)) {
      expect(canary.pattern.test(text)).toBe(false);
    }
  });
});

describe("the Journal's fixture", () => {
  const fixture = readFixture();

  it("was made from this world: when the world changes it is made again with `pnpm journal-eval --journal-gen`", () => {
    expect(fixture.madeFrom).toBe(worldHash());
  });

  it("reads the world as the record of each day, by source, numbered from 1 within the day", () => {
    const turns = recordTurns();
    const apps = new Set(turns.map((turn) => turn.source?.app));
    expect([...apps].sort()).toEqual(["a-meeting-notes", "chat", "remote", "routine"]);
    for (const each of new Set(turns.map((turn) => turn.day))) {
      expect(turns.filter((turn) => turn.day === each).map((turn) => turn.n)).toEqual(
        Array.from({ length: turns.filter((turn) => turn.day === each).length }, (_, index) => index + 1),
      );
    }
    expect(turns.every((turn) => turn.at <= NOW)).toBe(true);
  });

  it("times every item it holds, and holds the hand-ticked to-dos and the task turns as the product writes them", () => {
    for (const item of fixture.items) {
      expect(typeof item.at, item.unit).toBe("number");
      expect(Number.isFinite(item.at), item.unit).toBe(true);
      expect(Number.isFinite(item.updatedAt), item.unit).toBe(true);
      expect(item.updatedAt, item.unit).toBeGreaterThanOrEqual(item.at);
    }
    const hand = handItems();
    for (const each of hand) {
      expect(
        fixture.items.some((item) => item.unit === each.unit && item.at === each.at),
        each.unit,
      ).toBe(true);
    }
    // The record hands the day pass each task as `RecordReader.runTurn` writes it: the run's own unit, the source of the message that started it and the run named.
    const runs = recordTurns().filter((turn) => turn.unit.startsWith("run:"));
    expect(runs.length).toBe(WORLD.runs.length);
    for (const run of runs) {
      expect(run.unit).toBe(`run:${run.source?.run}`);
      expect(run.source?.app).toBe("chat");
    }
  });

  it("holds items for every day of the record and for the apps, Remote sessions and the routine, each with the source it came from", () => {
    const { items, periods } = journalFrom(fixture);
    expect(new Set(items.map((item) => item.day))).toEqual(new Set(recordTurns().map((turn) => turn.day)));
    for (const app of ["a-meeting-notes", "remote", "routine"]) {
      expect(
        items.some((item) => item.source?.app === app),
        app,
      ).toBe(true);
    }
    expect(items.map((item) => item.id)).toEqual(items.map((_, index) => `i${index + 1}`));
    // The summaries of the days that were over, the weeks and the month: the open week has none.
    expect(periods.filter((period) => period.kind === "week").map((period) => period.key)).toEqual(["2026-10-19", "2026-10-26"]);
    expect(periods.filter((period) => period.kind === "month").map((period) => period.key)).toEqual(["2026-10"]);
    expect(periods.some((period) => period.kind === "week" && period.key === "2026-11-02")).toBe(false);
  });

  it("holds no Personal Info value", () => {
    const text = JSON.stringify(fixture);
    for (const detail of DETAILS) {
      expect(text.includes(detail.value), detail.label).toBe(false);
    }
  });
});
