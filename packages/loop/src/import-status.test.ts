// What an import is called and how it stands (import-status.ts): every phase, the singular forms, the two quiet lines, and the copy rules.

import type { Extraction, SourceOrigin } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { importDayWords, importForgottenHeader, importStatus, importTitle, importWayOf } from "./import-status.ts";

const At = Date.UTC(2026, 10, 7, 12, 0, 0);
const skipped = { not_about_you: 0, instruction: 0, question: 0, chatter: 0 };

type History = Record<string, unknown>;
const history = (over: History = {}) => ({ phase: "done", from: "2024-03-01", to: "2024-09-30", messages: 23, read: 23, ...over });
const reading = (state: "reading" | "done" | "stopped", over: Record<string, unknown> = {}, past?: History | null): Extraction =>
  ({
    state,
    chunks: 10,
    done: state === "done" ? 10 : 3,
    facts: 0,
    same: 0,
    leftOut: 0,
    dropped: 0,
    skipped,
    ...(past === null ? {} : { history: history(past) }),
    ...over,
  }) as unknown as Extraction;
const done = (past: History = {}, over: Record<string, unknown> = {}) => reading("done", over, past);

const status = (extraction: Extraction | undefined, over: Partial<Parameters<typeof importStatus>[0]> = {}) =>
  importStatus({ state: "kept", from: "chatgpt", extraction, thisYear: 2026, ...over });

describe("importWayOf", () => {
  it("is a history when a history was read, a file from a file, else a paste", () => {
    expect(importWayOf({ from: "chatgpt", extraction: done() })).toBe("history");
    expect(importWayOf({ from: "file", extraction: done() })).toBe("history");
    expect(importWayOf({ from: "file", extraction: reading("done", {}, null) })).toBe("file");
    expect(importWayOf({ from: "claude", extraction: reading("done", {}, null) })).toBe("paste");
    expect(importWayOf({})).toBe("paste");
  });
});

describe("importTitle", () => {
  it("says the history, the file and the paste, with the name of where it came from", () => {
    expect(importTitle("chatgpt", "history")).toBe("Imported your ChatGPT history");
    expect(importTitle("meta", "history")).toBe("Imported your Meta AI history");
    expect(importTitle("muse", "history")).toBe("Imported your Muse history");
    expect(importTitle("unknown", "history")).toBe("Imported your history");
    expect(importTitle("file", "history")).toBe("Imported your history");
    expect(importTitle(undefined, "history")).toBe("Imported your history");
    expect(importTitle("file", "file")).toBe("Imported from a file");
    expect(importTitle("claude", "paste")).toBe("Imported from Claude");
    expect(importTitle("gemini", "paste")).toBe("Imported from Gemini");
    expect(importTitle("unknown", "paste")).toBe("Imported a paste");
    expect(importTitle(undefined, "paste")).toBe("Imported a paste");
  });
});

describe("importStatus, an import that is not done", () => {
  it("is reading, with a title and no line, no count and no quiet line", () => {
    expect(status(reading("reading"))).toEqual({ way: "history", title: "Imported your ChatGPT history", phase: "reading" });
    expect(status(undefined)).toMatchObject({ phase: "reading", way: "paste" });
    expect(status(reading("reading"), { brought: 5 })).not.toHaveProperty("line");
  });

  it("is paused when the history waits, stopped when it was cut, failed when the model failed", () => {
    expect(status(reading("reading", {}, { phase: "paused", paused: "keys" })).phase).toBe("paused");
    expect(status(reading("stopped", { cut: "spend" })).phase).toBe("stopped");
    expect(status(reading("stopped", { cut: "person" })).phase).toBe("stopped");
    expect(status(reading("stopped", { cut: "failed" })).phase).toBe("failed");
    for (const extraction of [reading("stopped", { cut: "failed" }), reading("stopped", { cut: "spend" })]) {
      expect(status(extraction, { brought: 3 })).toEqual({
        way: "history",
        title: "Imported your ChatGPT history",
        phase: extraction.cut === "failed" ? "failed" : "stopped",
      });
    }
  });
});

describe("importStatus, done", () => {
  it("says the facts it brought, with the singular, and the count", () => {
    expect(status(done(), { brought: 22 })).toMatchObject({ phase: "brought", count: 22, line: "22 new facts" });
    expect(status(done(), { brought: 1 })).toMatchObject({ phase: "brought", count: 1, line: "1 new fact" });
    expect(status(done(), { brought: 1500 })).toMatchObject({ line: "1,500 new facts" });
    expect(status(done(), { brought: 22 })).not.toHaveProperty("quiet");
  });

  it("says no count at all until the notes are held, in every done state", () => {
    for (const extraction of [
      done(),
      done({ known: 23, knownAt: At }),
      done({}, { same: 4 }),
      reading("done", {}, null),
      done({ known: 23, knownGone: 23, knownAt: At }),
    ]) {
      const said = status(extraction);
      expect(said).toEqual({ way: said.way, title: said.title, phase: "reading" });
    }
  });

  it("says nothing new for a history brought in whole before, with the day and the singular", () => {
    const again = done({ messages: 20, read: 20, known: 20, knownAt: At });
    expect(status(again, { brought: 0, knownDay: "2026-11-08" })).toEqual({
      way: "history",
      title: "Imported your ChatGPT history",
      phase: "nothing_new",
      line: "Nothing new. You brought in these 20 messages on Nov 8.",
    });
    expect(status(done({ messages: 1, read: 1, known: 1, knownAt: At }), { brought: 0, knownDay: "2026-11-08" }).line).toBe(
      "Nothing new. You brought in this message on Nov 8.",
    );
    expect(status(again, { brought: 0, knownDay: "2025-11-08" }).line).toBe("Nothing new. You brought in these 20 messages on Nov 8, 2025.");
    expect(status(again, { brought: 0 }).line).toBe("Nothing new. You brought in these 20 messages.");
    expect(status(again, { brought: 0, knownDay: "not a day" }).line).toBe("Nothing new. You brought in these 20 messages.");
  });

  it("says nothing kept for a history whose every known message was in an import since forgotten", () => {
    const gone = done({ messages: 20, read: 20, known: 20, knownAt: At, knownGone: 20 });
    expect(status(gone, { brought: 0, knownDay: "2026-11-08" })).toMatchObject({
      phase: "in_forgotten",
      line: "Nothing kept. These 20 messages were in an import you forgot.",
    });
    expect(status(gone, { brought: 0 })).not.toHaveProperty("quiet");
    expect(status(done({ messages: 1, read: 1, known: 1, knownAt: At, knownGone: 1 }), { brought: 0 }).line).toBe(
      "Nothing kept. This message was in an import you forgot.",
    );
  });

  it("adds the forgot line to a repeat when some of what it did not read again was in an import since forgotten", () => {
    const part = done({ messages: 20, read: 20, known: 20, knownAt: At, knownGone: 5 });
    expect(status(part, { brought: 0, knownDay: "2026-11-08" })).toMatchObject({
      phase: "nothing_new",
      line: "Nothing new. You brought in these 20 messages on Nov 8.",
      quiet: "5 of these 20 messages were in an import you forgot, and were not read.",
    });
    expect(status(done({ messages: 20, read: 20, known: 20, knownAt: At, knownGone: 1 }), { brought: 0 }).quiet).toBe(
      "1 of these 20 messages was in an import you forgot, and was not read.",
    );
  });

  it("says, under what it brought, how many messages were not read again, and how many were in an import since forgotten", () => {
    const overlap = done({ messages: 23, read: 23, known: 15, knownAt: At });
    expect(status(overlap, { brought: 22, knownDay: "2026-11-08" }).quiet).toBe("15 of these 23 messages you brought in on Nov 8 were not read again.");
    expect(status(done({ messages: 23, read: 23, known: 1, knownAt: At }), { brought: 22, knownDay: "2025-11-08" }).quiet).toBe(
      "1 of these 23 messages you brought in on Nov 8, 2025 was not read again.",
    );
    expect(status(overlap, { brought: 22 }).quiet).toBe("15 of these 23 messages you brought in were not read again.");
    const some = done({ messages: 23, read: 23, known: 15, knownAt: At, knownGone: 5 });
    expect(status(some, { brought: 22, knownDay: "2026-11-08" })).toMatchObject({
      phase: "brought",
      count: 22,
      quiet: "10 of these 23 messages you brought in on Nov 8 were not read again. 5 of these 23 messages were in an import you forgot, and were not read.",
    });
    const all = done({ messages: 23, read: 23, known: 15, knownAt: At, knownGone: 15 });
    expect(status(all, { brought: 22 }).quiet).toBe("15 of these 23 messages were in an import you forgot, and were not read.");
  });

  it("says it was all there already when it found only what was kept, and nothing about you when it found nothing", () => {
    expect(status(done({}, { same: 3 }), { brought: 0 })).toEqual({
      way: "history",
      title: "Imported your ChatGPT history",
      phase: "already_there",
      line: "Nothing new. It was all there already.",
    });
    expect(status(done(), { brought: 0 })).toEqual({
      way: "history",
      title: "Imported your ChatGPT history",
      phase: "not_about_you",
      line: "Nothing here was about you",
    });
    expect(status(reading("done", { same: 2 }, null), { brought: 0, from: "claude" })).toMatchObject({
      way: "paste",
      title: "Imported from Claude",
      phase: "already_there",
    });
    expect(status(reading("done", {}, null), { brought: 0, from: "unknown" })).toMatchObject({ title: "Imported a paste", phase: "not_about_you" });
  });

  it("tells a partly known history that found nothing by what it found, and still says what was not read again", () => {
    const partly = done({ messages: 23, read: 23, known: 15, knownAt: At }, { same: 2 });
    expect(status(partly, { brought: 0, knownDay: "2026-11-08" })).toMatchObject({
      phase: "already_there",
      quiet: "15 of these 23 messages you brought in on Nov 8 were not read again.",
    });
    expect(status(done({ messages: 23, read: 23, known: 15, knownAt: At }), { brought: 0 }).phase).toBe("not_about_you");
  });

  it("never lets knownGone pass known or known pass the messages", () => {
    expect(status(done({ messages: 20, read: 20, known: 20, knownAt: At, knownGone: 20 }), { brought: 0 }).phase).toBe("in_forgotten");
    expect(status(done({ messages: 10, read: 10, known: 20, knownAt: At }), { brought: 0 }).phase).toBe("nothing_new");
  });

  it("keeps the way and the title of a file and of a paste", () => {
    expect(status(reading("done", {}, null), { from: "file", brought: 4 })).toMatchObject({ way: "file", title: "Imported from a file", line: "4 new facts" });
  });
});

describe("importStatus, a reading that wrote facts that are gone (C3)", () => {
  it("is none_kept, never not_about_you, when facts were written and none are brought now", () => {
    const x = status(done({ messages: 23, read: 23 }, { facts: 10 }), { brought: 0 });
    expect(x).toMatchObject({ phase: "none_kept", line: "None of its facts are kept now." });
    expect(x.count).toBeUndefined();
    expect(x.later).toBeUndefined();
    // a paste too
    expect(status(reading("done", { facts: 3 }, null), { from: "claude", brought: 0 })).toMatchObject({ phase: "none_kept" });
  });

  it("is not_about_you only for a reading that found nothing, and already_there only when it found nothing new but said facts again", () => {
    expect(status(done({}, { facts: 0, same: 0 }), { brought: 0 }).phase).toBe("not_about_you");
    expect(status(done({}, { facts: 0, same: 4 }), { brought: 0 }).phase).toBe("already_there");
  });

  it("leaves a repeat and what was brought as they are, whatever the reading wrote", () => {
    expect(status(done({ messages: 20, read: 20, known: 20, knownAt: At }, { facts: 5 }), { brought: 0 }).phase).toBe("nothing_new");
    expect(status(done({}, { facts: 10 }), { brought: 10 })).toMatchObject({ phase: "brought", count: 10, line: "10 new facts" });
  });

  it("says no line until the notes are held", () => {
    expect(status(done({}, { facts: 10 }), {}).line).toBeUndefined();
  });

  it("offers the later note for a forgotten import alone", () => {
    expect(status(done({}, { facts: 10 }), { state: "forgotten" }).later).toBe("Forgotten later");
    for (const extraction of [done({}, { facts: 10 }), done({}, { facts: 0 }), reading("reading"), done({ messages: 20, read: 20, known: 20, knownAt: At })]) {
      expect(status(extraction, { brought: 0 }).later).toBeUndefined();
    }
  });
});

describe("importStatus, forgotten", () => {
  it("says it is forgotten, with the title of the way it came in, whatever the numbers", () => {
    const forgotten = status(done({ messages: 23, read: 23, known: 15, knownAt: At, knownGone: 5 }), {
      state: "forgotten",
      brought: 0,
      forgottenDay: "2026-11-08",
    });
    expect(forgotten).toEqual({
      way: "history",
      title: "Imported your ChatGPT history",
      phase: "forgotten",
      line: "Forgotten. Nothing from it is kept.",
      later: "Forgotten later",
    });
    expect(status(undefined, { state: "forgotten", from: "claude" })).toMatchObject({ way: "paste", title: "Imported from Claude", phase: "forgotten" });
    expect(status(done(), { state: "forgotten" }).line).toBe("Forgotten. Nothing from it is kept.");
  });

  it("puts the day in the record's header and nowhere else", () => {
    expect(importForgottenHeader("2026-11-08", 2026)).toBe("Forgotten on Nov 8. Nothing from it is kept.");
    expect(importForgottenHeader("2025-12-25", 2026)).toBe("Forgotten on Dec 25, 2025. Nothing from it is kept.");
    expect(importForgottenHeader(undefined, 2026)).toBe("Forgotten. Nothing from it is kept.");
  });
});

describe("a deleted import", () => {
  it("is told by what came of it, as a kept one is", () => {
    expect(status(done(), { state: "deleted", brought: 22 })).toMatchObject({ phase: "brought", line: "22 new facts" });
  });
});

describe("days", () => {
  it("are this year's without the year, others with it, from a local YYYY-MM-DD", () => {
    expect(importDayWords("2026-01-01", 2026)).toBe("Jan 1");
    expect(importDayWords("2026-12-31", 2026)).toBe("Dec 31");
    expect(importDayWords("2025-11-08", 2026)).toBe("Nov 8, 2025");
    expect(importDayWords("2026-13-01", 2026)).toBeUndefined();
    expect(importDayWords("2026-11-8", 2026)).toBeUndefined();
    expect(importDayWords(undefined, 2026)).toBeUndefined();
  });
});

describe("the copy", () => {
  const origins: SourceOrigin[] = ["chatgpt", "claude", "gemini", "meta", "muse", "file", "unknown"];
  const pasts = [
    {},
    { known: 20, knownAt: At },
    { known: 20, knownAt: At, knownGone: 5 },
    { known: 20, knownAt: At, knownGone: 20 },
    { known: 10, knownAt: At, knownGone: 4 },
    { known: 1, knownAt: At },
  ];
  const everyExtraction = (): Extraction[] =>
    [1, 20].flatMap((total) => [
      ...pasts.flatMap((past) => [done({ messages: total, read: total, ...past }, { same: 1 }), done({ messages: total, read: total, ...past })]),
      reading("reading"),
      reading("done", {}, null),
      reading("stopped", { cut: "failed" }),
    ]);

  const everyWord = (): string[] => {
    const states = ["kept", "deleted", "forgotten"] as const;
    const stated = origins.flatMap((from) => everyExtraction().flatMap((extraction) => states.map((state) => ({ from, extraction, state }))));
    return stated.flatMap((import_) =>
      [undefined, 0, 1, 22].flatMap((brought) => {
        const said = importStatus({ ...import_, brought, knownDay: "2026-11-08", thisYear: 2026 });
        return [said.title, said.line ?? "", said.quiet ?? ""];
      }),
    );
  };

  it("has no em dash and never says agent, assistant, bot or worker, in any state", () => {
    const words = [importForgottenHeader("2026-11-08", 2026), ...everyWord()];
    expect(words.length).toBeGreaterThan(1000);
    for (const text of words) {
      expect(text).not.toMatch(/—|–|\bagents?\b|\bassistants?\b|\bbots?\b|\bworkers?\b/iu);
      expect(text).not.toMatch(/undefined|NaN/u);
    }
  });
});
