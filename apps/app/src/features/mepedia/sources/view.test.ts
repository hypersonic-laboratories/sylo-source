import type { Extraction, ListedSource } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";

import { dayWords, stamp } from "../../things/time";
import { FORGOTTEN, IN_FORGOTTEN, NOT_ABOUT_YOU, READING, REPEAT, STOPPED_CARRY, STOPPED_PERSON, X25, Y8 } from "../imports/status.fixtures";
import type { WireStatus } from "../imports/status-view";
import type { NotedLine } from "../noted/source";
import {
  actWhy,
  CHIPS_WAIT_MS,
  chipRoom,
  chipsAnswered,
  chipsWaited,
  deletedNotice,
  excerptOf,
  extractionWords as extractionWordsOf,
  factSources,
  factsOfSource,
  forgetDone,
  forgetView,
  importView,
  messageTarget,
  nothingAboutYou as nothingAboutYouOf,
  offersErase,
  quoteIn,
  quotesBySource,
  rowQuote,
  sourceDetail,
  sourceDetailPieces,
  sourceEmoji,
  sourceEmojiOf,
  sourceLabel,
  sourceRow,
  sourceSections,
  sourcesNotice,
  sourceType,
  whenWords,
} from "./view";

const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);
const DAY = 24 * 60 * 60_000;
const at = (days: number) => NOW - days * DAY;
const name = "your Sylo";

const extractionWords = (e: Extraction, who: string, status?: WireStatus) => extractionWordsOf(e, who, status);
const nothingAboutYou = (s: ListedSource) => nothingAboutYouOf(s);

function source(over: Partial<ListedSource> & Pick<ListedSource, "source" | "kind">): ListedSource {
  return { at: NOW, version: 1, state: "kept", facts: 2, ...over } as ListedSource;
}

const extraction = (over: Partial<Extraction>): Extraction => ({
  state: "done",
  chunks: 8,
  done: 8,
  facts: 0,
  same: 0,
  leftOut: 0,
  dropped: 0,
  skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
  ...over,
});

describe("what a source is called", () => {
  test("a chat is the main chat, or a side chat by its name; the guide is the Sylo guide and setting up is Getting started", () => {
    expect(sourceLabel(source({ source: "a", kind: "message" }))).toBe("Main chat");
    expect(sourceLabel(source({ source: "a", kind: "message", anchor: { thread: "side", seq: 4 } }))).toBe("Side chat");
    expect(sourceLabel(source({ source: "a", kind: "message", anchor: { thread: "side", seq: 4 } }), () => "Lisbon trip")).toBe("Side chat · Lisbon trip");
    expect(sourceLabel(source({ source: "a", kind: "conversation", at: at(1), facts: 1 }))).toBe("Main chat");
    expect(sourceLabel(source({ source: "a", kind: "conversation", anchor: { thread: "side", from: 1, to: 4 } }), () => "Lisbon trip")).toBe(
      "Side chat · Lisbon trip",
    );
    expect(sourceLabel(source({ source: "a", kind: "document", title: "About Sylo" }))).toBe("Sylo guide");
    expect(sourceLabel(source({ source: "a", kind: "document", title: "Setting up your Sylo" }))).toBe("Getting started");
    expect(sourceLabel(source({ source: "a", kind: "document" }))).toBe("Sylo guide");
  });

  test("a fact the person wrote is no source of its own: it rests on the main chat, and nothing is called 'added in Mepedia' or 'built in'", () => {
    expect(sourceLabel(source({ source: "a", kind: "entry" }))).toBe("Main chat");
    const kinds = ["import", "message", "conversation", "file", "email", "entry", "document", "attachment", "whatever"];
    for (const kind of kinds) {
      const label = sourceLabel(source({ source: "a", kind, title: "x" }));
      expect(label).not.toMatch(/added in mepedia|built in|your message|from a chat|from earlier chats/i);
    }
  });

  test("the other kinds keep their plain names", () => {
    // an import is called what the server calls it, on every screen; before it has said, by its kind
    expect(sourceLabel(source({ source: "a", kind: "import", from: "chatgpt", status: { ...X25, title: "Imported from ChatGPT" } }))).toBe(
      "Imported from ChatGPT",
    );
    expect(sourceLabel(source({ source: "a", kind: "import", from: "muse", status: { ...X25, title: "Imported from Muse" } }))).toBe("Imported from Muse");
    expect(sourceLabel(source({ source: "a", kind: "import", from: "unknown" }))).toBe("Import");
    expect(sourceLabel(source({ source: "a", kind: "file", title: "notes.txt" }))).toBe("notes.txt");
    expect(sourceLabel(source({ source: "a", kind: "file", title: "lease.pdf", mime: "application/pdf" }))).toBe("PDF · lease.pdf");
    expect(sourceLabel(source({ source: "a", kind: "email" }))).toBe("An email");
    expect(sourceLabel(source({ source: "a", kind: "conversation", at: at(0), anchor: { seq: 12 }, title: "Plan the Dallas trip" }))).toBe(
      "Task · Plan the Dallas trip",
    );
  });

  test("a deleted source says it was deleted, whatever it was", () => {
    const gone = (kind: string) => source({ source: "a", kind, state: "deleted", deletedAt: at(0) });
    expect(sourceLabel(gone("message"))).toBe("Deleted message");
    expect(sourceLabel(gone("conversation"))).toBe("Deleted chat");
    expect(sourceLabel(gone("import"))).toBe("Deleted import");
    expect(sourceLabel(gone("anything"))).toBe("Deleted source");
  });

  test("a chat is 💬 and an article 📄, the same in every list; any other kind has one of its own, and an unknown one a paperclip", () => {
    for (const kind of ["message", "conversation", "entry"]) expect(sourceEmojiOf(source({ source: "a", kind }))).toBe("💬");
    expect(sourceEmojiOf(source({ source: "a", kind: "message", anchor: { thread: "t", seq: 1 } }))).toBe("💬");
    expect(sourceEmojiOf(source({ source: "a", kind: "document" }))).toBe("📄");
    // a deleted one keeps its kind's emoji: the row says it was deleted
    expect(sourceEmojiOf(source({ source: "a", kind: "message", state: "deleted", deletedAt: at(0) }))).toBe("💬");
    expect(sourceEmoji("import")).toBe("📥");
    for (const kind of ["voice_memo", "constructor", "__proto__"]) {
      expect(sourceLabel(source({ source: "a", kind }))).toBe("Source");
      expect(sourceEmoji(kind)).toBe(sourceEmoji("another"));
    }
  });

  test("each kind says what type it is", () => {
    const type = (kind: string, more: Partial<ListedSource> = {}) => sourceType(source({ source: "a", kind, ...more }));
    expect([type("message"), type("conversation"), type("entry"), type("document"), type("import"), type("file"), type("email")]).toEqual([
      "Message",
      "Chat",
      "Chat",
      "Article",
      "Import",
      "File",
      "Email",
    ]);
    expect(type("file", { mime: "application/pdf" })).toBe("PDF");
    expect(type("something-new")).toBe("Source");
  });
});

describe("when and how many", () => {
  test("a day reads as a person says it", () => {
    expect(whenWords(NOW, NOW)).toBe("Today");
    expect(whenWords(at(1), NOW)).toBe("Yesterday");
    expect(whenWords(at(3), NOW)).toMatch(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/);
    expect(whenWords(Date.UTC(2026, 9, 2, 12), NOW)).toBe("Oct\u00A02");
    expect(whenWords(Date.UTC(2025, 9, 2, 12), NOW)).toBe("Oct\u00A02, 2025");
  });

  test("a row says what type it is, when and how many facts", () => {
    expect(sourceDetail(source({ source: "a", kind: "message", at: at(1), facts: 1 }), NOW)).toBe(`Message · Yesterday, ${stamp(at(1))} · 1 fact`);
    expect(sourceDetail(source({ source: "a", kind: "message", at: at(1), facts: 0 }), NOW)).toBe(`Message · Yesterday, ${stamp(at(1))} · No facts`);
    expect(sourceDetail(source({ source: "a", kind: "message", state: "deleted", deletedAt: at(0), facts: 3 }), NOW)).toBe(
      "Message · Deleted Today · 3 facts kept",
    );
  });

  test("the pieces of a row's line are the type, the day, the count last", () => {
    const kept = source({ source: "a", kind: "message", at: at(1), facts: 2 });
    expect(sourceDetailPieces(kept, NOW)).toEqual(["Message", `Yesterday, ${stamp(at(1))}`, "2 facts"]);
    expect(sourceDetailPieces(kept, NOW, null)).toEqual(["Message", `Yesterday, ${stamp(at(1))}`]);
    // an article that comes with Sylo says the day it came into this Mepedia, not the hour
    expect(sourceDetailPieces(source({ source: "d", kind: "document", at: at(1), facts: 2 }), NOW)).toEqual(["Article", "Yesterday", "2 facts"]);
    const gone = sourceRow(source({ source: "a", kind: "message", state: "deleted", deletedAt: at(0), facts: 3 }), NOW);
    expect(gone.pieces).toEqual(["Message", "Deleted Today", "3 facts kept"]);
    expect(gone.pieces.join(" · ")).toBe(gone.detail);
  });
});

describe("the list", () => {
  test("is grouped into the last week, then by month, newest first", () => {
    const sections = sourceSections(
      [
        source({ source: "a", kind: "message", at: at(0) }),
        source({ source: "b", kind: "message", at: at(2) }),
        source({ source: "c", kind: "import", at: at(20) }),
      ],
      NOW,
    );
    expect(sections.map((section) => [section.title, section.rows.map((row) => row.id)])).toEqual([
      ["This week", ["a", "b"]],
      ["September", ["c"]],
    ]);
  });

  test("every row is the same: the emoji and what it is called, then the type, the day and the facts", () => {
    const row = sourceRow(source({ source: "a", kind: "message", at: at(1), facts: 1 }), NOW);
    expect(row.emoji).toBe("💬");
    expect(row.title).toBe("Main chat");
    expect(row.detail).toBe(`Message · Yesterday, ${stamp(at(1))} · 1 fact`);
    expect(row.label).toBe(`Main chat. Message · Yesterday, ${stamp(at(1))} · 1 fact`);
    const side = sourceRow(source({ source: "a", kind: "message", at: at(1), anchor: { thread: "t", seq: 3 } }), NOW, { threadTitle: () => "Lisbon trip" });
    expect(side.title).toBe("Side chat · Lisbon trip");
    expect(side.emoji).toBe("💬");
    const guide = sourceRow(source({ source: "g", kind: "document", title: "About Sylo", facts: 18 }), NOW);
    expect([guide.emoji, guide.title, guide.detail]).toEqual(["📄", "Sylo guide", "Article · Today · 18 facts"]);
    // the facts of setting up are not the guide: their own name, kind and mark
    const setup = sourceRow(source({ source: "s", kind: "document", title: "Setting up your Sylo", facts: 5 }), NOW);
    expect([setup.emoji, setup.title, setup.detail]).toEqual(["🌱", "Getting started", "Setup · Today · 5 facts"]);
  });

  test("two messages of a day tell apart by their time as well as their words", () => {
    const first = sourceRow(source({ source: "z", kind: "message", at: at(1), facts: 2 }), NOW);
    expect(first.title).toBe("Main chat");
    expect(first.pieces).toEqual(["Message", `Yesterday, ${stamp(at(1))}`, "2 facts"]);
    const second = sourceRow(source({ source: "y", kind: "message", at: at(1) + 5 * 60_000, facts: 1 }), NOW);
    expect(second.detail).not.toBe(first.detail);
  });

  test("a message leads with what the person said, then what it is called, then the kind, the day and the facts", () => {
    const quotes = new Map([["a", "I'm allergic to penicillin, and my sister Ana moved to Porto last spring"]]);
    const row = sourceRow(source({ source: "a", kind: "message", at: at(1), facts: 2 }), NOW, { quotes });
    expect(row.quote).toBe("I'm allergic to penicillin, and my sister Ana moved to Porto last spring");
    // what it is called and the second line are the row's own, quote or none
    expect(row.title).toBe("Main chat");
    expect(row.pieces).toEqual(["Message", `Yesterday, ${stamp(at(1))}`, "2 facts"]);
    expect(row.label).toBe(
      `I'm allergic to penicillin, and my sister Ana moved to Porto last spring. Main chat. Message · Yesterday, ${stamp(at(1))} · 2 facts`,
    );
    const side = sourceRow(source({ source: "a", kind: "message", at: at(1), anchor: { thread: "t", seq: 3 } }), NOW, {
      quotes,
      threadTitle: () => "Lisbon trip",
    });
    expect([side.quote === undefined, side.title]).toEqual([false, "Side chat · Lisbon trip"]);
  });

  test("a long message is cut at a word with an ellipsis, and its row says so only in what it draws, never in what is read aloud", () => {
    const long = `${"I have been meaning to tell you that my sister Ana moved to Porto last spring ".repeat(5)}`.trim();
    const row = sourceRow(source({ source: "a", kind: "message", facts: 1 }), NOW, { quotes: new Map([["a", long]]) });
    expect(row.quote?.endsWith("…")).toBe(true);
    expect((row.quote ?? "").length).toBeLessThanOrEqual(161);
    expect(row.label.startsWith(row.quote?.replace(/…$/, "") ?? "?")).toBe(true);
  });

  test("only a message of the person's has words to lead with: an import, the guide, a file or a deleted message leads with its name", () => {
    const quotes = new Map([
      ["m", "my words"],
      ["i", "an imported line"],
      ["g", "a line of the guide"],
      ["f", "a line of a file"],
      ["d", "a deleted message's words"],
      ["c", "a chat's own words"],
      ["t", "plan the trip"],
    ]);
    const lead = (over: Partial<ListedSource> & Pick<ListedSource, "source" | "kind">) => rowQuote(source(over), quotes);
    expect(lead({ source: "m", kind: "message" })).toBe("my words");
    expect(lead({ source: "m", kind: "entry" })).toBe("my words");
    expect(lead({ source: "i", kind: "import" })).toBeUndefined();
    expect(lead({ source: "g", kind: "document", title: "About Sylo" })).toBeUndefined();
    expect(lead({ source: "f", kind: "file" })).toBeUndefined();
    expect(lead({ source: "d", kind: "message", state: "deleted", deletedAt: at(0) })).toBeUndefined();
    // a stretch of a conversation is no message of theirs; a task's is called by what it was and leads with the message that began it
    expect(lead({ source: "c", kind: "conversation" })).toBeUndefined();
    expect(lead({ source: "t", kind: "conversation", title: "Plan the Dallas trip", anchor: { seq: 4 } })).toBe("plan the trip");
    expect(rowQuote(source({ source: "m", kind: "message" }), undefined)).toBeUndefined();
    expect(rowQuote(source({ source: "m", kind: "message" }), new Map([["m", "   "]]))).toBeUndefined();
  });

  test("a deleted source says it was deleted and when, with the facts it left", () => {
    const row = sourceRow(source({ source: "a", kind: "message", state: "deleted", deletedAt: at(0), facts: 2 }), NOW);
    expect(row.title).toBe("Deleted message");
    expect(row.detail).toBe("Message · Deleted Today · 2 facts kept");
    expect(row.deleted).toBe(true);
    expect(row.emoji).toBe("💬");
  });

  test("a page counts its own facts of a source, and says where", () => {
    const row = sourceRow(source({ source: "i", kind: "document", facts: 40 }), NOW, { count: { facts: 3, where: " here" } });
    expect(row.pieces.at(-1)).toBe("3 facts here");
    // an import's row says what the server says of it, never a count the page holds
    const imported = sourceRow(source({ source: "i", kind: "import", from: "claude", facts: 40, status: X25 }), NOW, { count: { facts: 3, where: " here" } });
    expect(imported.pieces.at(-1)).toBe("25 new facts");
  });

  test("an excerpt is one line cut at a word", () => {
    expect(excerptOf("short words")).toBe("short words");
    expect(excerptOf("  spread\n over   lines ")).toBe("spread over lines");
    expect(excerptOf("I have been meaning to tell you that my sister Ana moved to Porto last spring")).toBe("I have been meaning to tell you…");
    expect(excerptOf("x".repeat(80))).toBe(`${"x".repeat(36)}…`);
  });

  test("the first quote of each source is the one the list shows", () => {
    const line = (id: string, refs: { source: string; quote?: string }[]) => ({ id, sources: refs }) as unknown as NotedLine;
    const quotes = quotesBySource([line("1", [{ source: "a" }, { source: "b", quote: "first" }]), line("2", [{ source: "b", quote: "second" }])]);
    expect(quotes.get("b")).toBe("first");
    expect(quotes.has("a")).toBe(false);
  });

  test("says why there is nothing to draw, and nothing while a list is held", () => {
    expect(sourcesNotice("unavailable", 0, name)?.kind).toBe("unavailable");
    expect(sourcesNotice("offline", 0, name)?.kind).toBe("offline");
    expect(sourcesNotice("offline", 3, name)).toBeUndefined();
    expect(sourcesNotice("ready", 0, name)?.kind).toBe("empty");
    expect(sourcesNotice("ready", 2, name)).toBeUndefined();
    expect(sourcesNotice("loading", 0, name)).toBeUndefined();
  });
});

describe("a deleted source", () => {
  test("says so plainly, with the day and the count", () => {
    const deletedOn = Date.UTC(2026, 9, 12, 12);
    expect(deletedNotice(source({ source: "a", kind: "message", state: "deleted", deletedAt: deletedOn, facts: 3 }), NOW)).toBe(
      "This message was deleted on Oct\u00A012. 3 facts came from it.",
    );
    expect(
      deletedNotice(source({ source: "a", kind: "message", anchor: { thread: "s", seq: 1 }, state: "deleted", deletedAt: deletedOn, facts: 1 }), NOW),
    ).toBe("This message was deleted on Oct\u00A012. 1 fact came from it.");
    expect(deletedNotice(source({ source: "a", kind: "import", state: "deleted", deletedAt: deletedOn, facts: 5 }), NOW)).toBe(
      "The pasted words were deleted on Oct\u00A012. 5 facts came from them.",
    );
    expect(deletedNotice(source({ source: "a", kind: "message" }), NOW)).toBeUndefined();
  });
});

describe("how far reading an import got", () => {
  test("is the server's line and quiet line, word for word, and nothing before it has said (C2, C7)", () => {
    expect(extractionWords(extraction({ state: "reading", done: 2 }), name)).toEqual([]);
    expect(extractionWords(extraction({ state: "reading", done: 2 }), name, READING)).toEqual([READING.line, READING.detail]);
    expect(extractionWords(extraction({}), name, X25)).toEqual(["25 new facts"]);
    expect(extractionWords(extraction({}), name, Y8)).toEqual(["8 new facts", Y8.detail]);
    expect(extractionWords(extraction({}), name, REPEAT)).toEqual([REPEAT.line]);
    expect(extractionWords(extraction({}), name, NOT_ABOUT_YOU)).toEqual(["Nothing here was about you"]);
  });

  test("a reading cut short says what the server says of it, and nothing of its own", () => {
    expect(extractionWords(extraction({ state: "stopped", done: 3, facts: 5, cut: "spend" }), name, STOPPED_CARRY)).toEqual([STOPPED_CARRY.line]);
    expect(extractionWords(extraction({ state: "stopped", done: 3, cut: "person" }), name, STOPPED_PERSON)).toEqual(["Stopped reading"]);
    expect(extractionWords(extraction({ state: "stopped", done: 3, cut: "spend" }), name)).toEqual([]);
  });

  test("counts of what was held back and skipped", () => {
    const lines = extractionWords(extraction({ facts: 3, leftOut: 2, skipped: { not_about_you: 4, instruction: 1, question: 0, chatter: 1 } }), name);
    expect(lines).toContain("2 held back: a topic you told your Sylo to leave out, or remembering was off");
    expect(lines).toContain("6 lines weren’t facts about you");
  });

  test("offers the paste as a message only for a kept body that found nothing", () => {
    const base = { source: "a", kind: "import", hasBody: true } as const;
    const none = { status: NOT_ABOUT_YOU };
    expect(nothingAboutYou(source({ ...base, ...none, extraction: extraction({}) }))).toBe(true);
    expect(nothingAboutYou(source({ ...base, ...none, extraction: extraction({ chunks: 150, done: 150 }) }))).toBe(false);
    // the server's phase says so; the extraction's own counts do not (C7)
    expect(nothingAboutYou(source({ ...base, extraction: extraction({}) }))).toBe(false);
    expect(nothingAboutYou(source({ ...base, status: X25, extraction: extraction({}) }))).toBe(false);
    expect(nothingAboutYou(source({ ...base, ...none, extraction: extraction({ state: "reading", done: 1 }) }))).toBe(false);
    expect(nothingAboutYou(source({ source: "a", kind: "import", ...none, extraction: extraction({}) }))).toBe(false);
  });

  test("an import with no body says the text wasn't kept", () => {
    expect(importView(source({ source: "a", kind: "import", from: "claude", status: { ...X25, title: "Imported from Claude" } }), NOW, name)).toMatchObject({
      title: "Imported from Claude",
      body: "unkept",
      bodyLine: "The pasted text wasn’t kept.",
    });
    expect(importView(source({ source: "a", kind: "import", hasBody: true }), NOW, name).body).toBe("kept");
    expect(importView(source({ source: "a", kind: "import", state: "deleted", deletedAt: at(1) }), NOW, name).body).toBe("deleted");
  });
});

describe("forgetting everything from a source", () => {
  test("asks for the count the person sees", () => {
    expect(forgetView(source({ source: "a", kind: "message", facts: 3 })).lead).toBe(
      "A fact that also came from somewhere else stays. The rest are forgotten for good.",
    );
    expect(forgetView(source({ source: "a", kind: "message", facts: 1 })).label).toBe("Hold to forget 1 fact");
  });

  test("an import promises only the facts that only it brought (G2)", () => {
    // five facts cite it; three also cite an older source, so Forget removes two: the server counted that (facts 2, again 3)
    const counted = (facts: number, again: number): WireStatus => ({ ...X25, counts: { ...X25.counts, facts, again } });
    const view = forgetView(source({ source: "a", kind: "import", facts: 5, status: counted(2, 3) }));
    expect(view).toMatchObject({ label: "Hold to forget 2 new facts", action: "Forget this import" });
    expect(view.lead).toBe("Forgets the facts this import brought. 3 you already had stay.");
    expect(forgetView(source({ source: "a", kind: "import", facts: 3, status: counted(1, 2) })).label).toBe("Hold to forget 1 new fact");
    // the hold names the same number the record and the Journal say: the server's, whatever the notes held say (C2)
    expect(forgetView(source({ source: "a", kind: "import", facts: 25, status: X25 })).label).toBe("Hold to forget 25 new facts");
    // the server is still asked about every fact that cites it (rule 367: the "changed" check), whatever the words say
    expect(source({ source: "a", kind: "import", facts: 5 }).facts).toBe(5);
  });

  test("a repeat import, every fact already there, forgets nothing and says so (G1, G2)", () => {
    const there: WireStatus = {
      phase: "already_there",
      title: X25.title,
      line: "Nothing new. It was all there already.",
      counts: { facts: 0, again: 3, pagesNew: 0, pagesUpdated: 0 },
    };
    const repeat = source({ source: "a", kind: "import", facts: 3, status: there, extraction: extraction({ facts: 0, same: 3 }) });
    const view = forgetView(repeat);
    expect(view.label).toBe("Hold to remove this import");
    expect(view.lead).toBe("Every fact here was already there, so they all stay. Only this import goes.");
    expect(`${view.label} ${view.lead} ${view.hint} ${view.action}`).not.toMatch(/\(3|3 facts/);
    expect(forgetDone(0, 3, true)).toBe("Removed this import. Its facts were already there, so they stay.");
    // a history all brought in before read nothing again: the one hold removes it
    expect(forgetView(source({ source: "a", kind: "import", facts: 0, status: REPEAT })).label).toBe("Hold to remove this import");
  });

  test("an import the server has not counted yet does not promise a count", () => {
    const view = forgetView(source({ source: "a", kind: "import", facts: 50 }));
    expect(view.label).toBe("Hold to forget this import");
    expect(view.label).not.toMatch(/\d/);
  });

  test("other sources keep their words", () => {
    expect(forgetView(source({ source: "a", kind: "message", facts: 12 })).label).toBe("Hold to forget 12 facts");
  });

  test("reports your Sylo's own count, and says when the facts stay", () => {
    expect(forgetDone(3, 3)).toBe("Forgot 3 facts.");
    expect(forgetDone(1, 2)).toBe("Forgot 1 fact.");
    expect(forgetDone(0, 2)).toContain("Nothing was forgotten");
    expect(forgetDone(2, 2, true)).toBe("Forgot 2 facts.");
  });

  test("a refusal says nothing changed", () => {
    expect(actWhy("changed", name)).toContain("Nothing changed");
    expect(actWhy("offline", name)).toContain("Nothing changed");
  });
});

describe("a fact's sources", () => {
  const line = (sources: NotedLine["sources"]): NotedLine => ({ id: "1", text: "My dog is Biscuit", at: NOW, by: "sylo", ...(sources ? { sources } : {}) });
  const held = new Map([["m", source({ source: "m", kind: "message", at: at(1) })]]);

  test("lists each citation, naming those it can and calling the rest Source", () => {
    const views = factSources(line([{ source: "m", quote: "my dog is Biscuit" }, { source: "x" }]), (id) => held.get(id), NOW);
    expect(views.map((view) => [view.id, view.name, view.quote])).toEqual([
      ["m", "Main chat", "my dog is Biscuit"],
      ["x", "Source", undefined],
    ]);
    // the words a fact rests on are said as every date is: month first, the year only when it isn't this year's
    const said = factSources(line([{ source: "m", quote: "my passport expires 5 Jan 2029, renewed 20 October 2026" }]), (id) => held.get(id), NOW);
    expect(said[0]?.quote).toBe("my passport expires Jan 5, 2029, renewed Oct 20");
  });

  test("says the same line as the source's own row: its type, when it was learned, and how many facts rest on it", () => {
    const views = factSources(line([{ source: "m" }]), (id) => held.get(id), NOW);
    expect(views[0]).toMatchObject({ name: "Main chat", emoji: "💬", detail: `Message · Yesterday, ${stamp(at(1))} · 2 facts` });
  });

  test("a side chat is named by its title where the device holds it", () => {
    const side = new Map([["s", source({ source: "s", kind: "message", at: at(1), anchor: { thread: "t", seq: 2 } })]]);
    const [view] = factSources(
      line([{ source: "s" }]),
      (id) => side.get(id),
      NOW,
      undefined,
      () => "Lisbon trip",
    );
    expect(view?.name).toBe("Side chat · Lisbon trip");
  });

  test("says a task's fact by the task and the fact's own day, and a fact on the source shared by many days by that fact's own day, not the source's", () => {
    const own = [
      ["task", source({ source: "task", kind: "conversation", at: at(0), anchor: { seq: 12 }, title: "Plan the Dallas trip", facts: 3 })],
      ["old", source({ source: "old", kind: "conversation", at: at(6), facts: 9 })],
    ] as const;
    const found = new Map<string, ListedSource>(own);
    const fact = (source: string, at: number): NotedLine => ({ id: "1", text: "x", at, by: "sylo", sources: [{ source }] });
    const [task] = factSources(fact("task", at(0)), (id) => found.get(id), NOW);
    expect(task).toMatchObject({ name: "Task · Plan the Dallas trip", detail: `Chat · Today, ${stamp(at(0))} · 3 facts` });
    const [shared] = factSources(fact("old", at(0)), (id) => found.get(id), NOW);
    expect(shared).toMatchObject({ name: "Main chat", detail: `Chat · Today, ${stamp(at(0))} · 9 facts` });
    expect(shared?.detail).not.toContain(dayWords(at(6), NOW));
  });

  test("a source of facts from many days has no day of its own, and a task's has its own", () => {
    const lump = source({ source: "old", kind: "conversation", at: at(6), facts: 9 });
    expect(sourceLabel(lump)).toBe("Main chat");
    expect(sourceDetail(lump, NOW)).toBe("Chat · 9 facts");
    const task = source({ source: "task", kind: "conversation", at: at(0), anchor: { seq: 12 }, title: "Plan the Dallas trip", facts: 3 });
    expect(sourceLabel(task)).toBe("Task · Plan the Dallas trip");
    expect(sourceDetail(task, NOW)).toBe(`Chat · Today, ${stamp(at(0))} · 3 facts`);
    expect(sourceRow(task, NOW).title).toBe("Task · Plan the Dallas trip");
  });

  test("a fact's quote on a task's conversation is your Sylo's own words and is never the person's", () => {
    const task = source({ source: "task", kind: "conversation", at: at(0), anchor: { seq: 12 }, title: "Plan the Dallas trip", facts: 2 });
    const lines = [
      {
        id: "1",
        text: "x",
        at: at(0),
        by: "sylo",
        sources: [
          { source: "task", quote: "booked a table" },
          { source: "m", quote: "I moved" },
        ],
      },
    ] as NotedLine[];
    const message = source({ source: "m", kind: "message", anchor: { seq: 3 } });
    expect([...quotesBySource(lines, [task, message])]).toEqual([["m", "I moved"]]);
    // a stretch of a conversation holds the person's words throughout: its quote stays
    const stretch = source({ source: "s", kind: "conversation", anchor: { from: 3, to: 9 } });
    const kept = [{ id: "2", text: "y", at: at(0), by: "sylo", sources: [{ source: "s", quote: "I moved" }] }] as NotedLine[];
    expect([...quotesBySource(kept, [stretch])]).toEqual([["s", "I moved"]]);
  });

  test("finds the facts that rest on a source and the words each rests on", () => {
    const lines = [line([{ source: "m", quote: "q" }]), { ...line([{ source: "n" }]), id: "2" }, { ...line(undefined), id: "3" }];
    expect(factsOfSource(lines, "m").map((each) => each.id)).toEqual(["1"]);
    expect(quoteIn(lines[0], "m")).toBe("q");
    expect(quoteIn(lines[1], "m")).toBeUndefined();
  });

  test("draws a fact once however many times it cites a source, and once for each stored fact: the same words stored twice are two facts", () => {
    // one stored fact citing the same source twice is one row
    const twice = [
      line([
        { source: "m", quote: "a" },
        { source: "m", quote: "b" },
      ]),
    ];
    expect(factsOfSource(twice, "m")).toHaveLength(1);
    // two stored facts with the same words are two rows: a data duplicate the list shows as it is, never a second drawing of one fact
    const stored = [line([{ source: "m" }]), { ...line([{ source: "m" }]), id: "2" }];
    expect(factsOfSource(stored, "m").map((each) => [each.id, each.text])).toEqual([
      ["1", stored[0].text],
      ["2", stored[0].text],
    ]);
  });
});

describe("opening the message", () => {
  test("a message opens at its seq in its thread, a stretch at its first", () => {
    expect(messageTarget(source({ source: "a", kind: "message", anchor: { seq: 41 } }))).toEqual({ seq: 41 });
    expect(messageTarget(source({ source: "a", kind: "message", anchor: { thread: "side-1", seq: 7 } }))).toEqual({ seq: 7, thread: "side-1" });
    expect(messageTarget(source({ source: "a", kind: "conversation", anchor: { thread: "side-1", from: 3, to: 9 } }))).toEqual({ seq: 3, thread: "side-1" });
  });

  test("a deleted source, or one with no anchor, opens nothing", () => {
    expect(messageTarget(source({ source: "a", kind: "message", anchor: { seq: 41 }, state: "deleted", deletedAt: NOW }))).toBeUndefined();
    expect(messageTarget(source({ source: "a", kind: "message" }))).toBeUndefined();
  });
});

describe("chipRoom", () => {
  const ON_ITS_WAY = ["idle", "loading", "stale", "busy"] as const;
  const NO_ANSWER = ["offline", "locked", "unavailable"] as const;

  test("keeps a place while the list is on its way, until the wait is over", () => {
    for (const status of ON_ITS_WAY) {
      expect(chipRoom(status, false, false)).toBe(true);
      expect(chipRoom(status, true, false)).toBe(true);
      expect(chipRoom(status, true, true)).toBe(false);
      expect(chipRoom(status, false, true)).toBe(false);
    }
  });

  test("keeps nothing for a ready list, a place held included", () => {
    for (const held of [false, true]) for (const waited of [false, true]) expect(chipRoom("ready", held, waited)).toBe(false);
  });

  test("never takes a held place away when the list answers it can't come, and holds no new one", () => {
    for (const status of NO_ANSWER) {
      expect(chipRoom(status, true, false)).toBe(true);
      expect(chipRoom(status, true, true)).toBe(true);
      expect(chipRoom(status, false, false)).toBe(false);
      expect(chipRoom(status, false, true)).toBe(false);
    }
  });

  test("a list that never answers loses the places once the wait is over", () => {
    expect(chipsWaited(undefined, 10_000)).toBe(false);
    expect(chipsWaited(1000, 1000 + CHIPS_WAIT_MS - 1)).toBe(false);
    expect(chipsWaited(1000, 1000 + CHIPS_WAIT_MS)).toBe(true);
    expect(CHIPS_WAIT_MS).toBeGreaterThanOrEqual(3000);
    expect(CHIPS_WAIT_MS).toBeLessThanOrEqual(8000);
  });

  test("only an answered list has no wait to run out", () => {
    for (const status of [...NO_ANSWER, "ready"] as const) expect(chipsAnswered(status)).toBe(true);
    for (const status of ON_ITS_WAY) expect(chipsAnswered(status)).toBe(false);
  });
});

describe("an import says how it really came in", () => {
  const history = (over: Partial<NonNullable<Extraction["history"]>> = {}): NonNullable<Extraction["history"]> => ({
    phase: "reading",
    from: "2024-07-01",
    to: "2024-08-02",
    day: "2024-07-09",
    messages: 218,
    read: 120,
    ...over,
  });
  const words = (view: ReturnType<typeof importView>): string =>
    [view.record, view.title, view.bodyLine, view.words?.title, view.words?.show, view.erase.label, view.erase.action, view.erase.hint, view.erase.stay].join(
      " | ",
    );

  test("a history is a history, a file is a file and only text pasted is a paste", () => {
    const wayOf = (over: Partial<ListedSource>) => importView(source({ source: "a", kind: "import", ...over }), NOW, name).way;
    expect(wayOf({ from: "chatgpt", extraction: extraction({ history: history() }) })).toBe("history");
    expect(wayOf({ from: "file" })).toBe("file");
    expect(wayOf({ from: "claude" })).toBe("paste");
    expect(wayOf({})).toBe("paste");
  });

  test("no line of a history or a file says paste, and a history has no words to show again", () => {
    const base = { source: "a", kind: "import", hasBody: true } as const;
    const viewOf = (over: Partial<ListedSource>) => importView(source({ ...base, ...over }), NOW, name);
    const deep = viewOf({ from: "chatgpt", status: X25, extraction: extraction({ chunks: 30, done: 20, history: history() }) });
    const file = viewOf({ from: "file", status: { ...X25, title: "Imported from a file" }, extraction: extraction({}) });
    for (const view of [deep, file]) expect(words(view)).not.toMatch(/past/i);
    expect(deep).toMatchObject({ way: "history", record: "The import", title: "Imported your ChatGPT history", words: undefined });
    expect(deep.bodyLine).toBe("Your history is kept here, sealed, so your Sylo can carry on if it stops.");
    expect(file).toMatchObject({ way: "file", record: "The file", title: "Imported from a file" });
    expect(file.words?.show).toBe("Show the file’s words");
    // text pasted keeps its own words
    expect(words(viewOf({ from: "claude", extraction: extraction({}) }))).toContain("The pasted words");
    // forgotten for good: the notice follows the same
    const gone = {
      state: "deleted",
      deletedAt: at(1),
      facts: 2,
      from: "chatgpt",
      extraction: extraction({ chunks: 3, done: 3, history: history({ phase: "done" }) }),
    } as const;
    expect(deletedNotice(source({ source: "a", kind: "import", ...gone }), NOW)).toBe("Your history was deleted yesterday. 2 facts came from it.");
    expect(deletedNotice(source({ source: "a", kind: "import", state: "deleted", deletedAt: at(1), facts: 2, from: "file" }), NOW)).toBe(
      "The file’s words were deleted yesterday. 2 facts came from them.",
    );
  });

  test("a history is not offered back as a message: its words can't be read again", () => {
    const base = { source: "a", kind: "import", hasBody: true } as const;
    expect(nothingAboutYou(source({ ...base, extraction: extraction({ chunks: 1, done: 1, history: history({ phase: "done" }) }) }))).toBe(false);
  });

  test("the source list's row says the server's line, not every fact that cites it, and nothing before the server has said (C2, C7)", () => {
    const row = (status: WireStatus | undefined) =>
      sourceDetailPieces(source({ source: "a", kind: "import", facts: 9, ...(status === undefined ? {} : { status }) }), NOW).at(-1);
    expect(row(X25)).toBe("25 new facts");
    expect(row(REPEAT)).toBe(REPEAT.line);
    expect(row(READING)).toBe(READING.line);
    expect(row(FORGOTTEN)).toBe(FORGOTTEN.line);
    expect(row(IN_FORGOTTEN)).toBe(IN_FORGOTTEN.line);
    for (const status of [X25, REPEAT]) expect(row(status)).not.toMatch(/\b9\b/);
    // no status: the row is its type and its day, with no count and no state
    expect(row(undefined)).toMatch(/^Today/u);
    expect(row(undefined)).not.toMatch(/\d+ (new )?facts?|Reading/u);
  });
});

describe("the holds on an import's record", () => {
  const history = (over: Record<string, unknown> = {}) =>
    ({ phase: "done", from: "2024-03-01", to: "2024-09-01", messages: 20, read: 20, ...over }) as NonNullable<Extraction["history"]>;
  const first = source({ source: "a", kind: "import", from: "chatgpt", status: X25, extraction: extraction({ history: history() }) });
  const repeat = source({
    source: "a",
    kind: "import",
    from: "chatgpt",
    facts: 0,
    status: REPEAT,
    extraction: extraction({ history: history({ messages: 20, read: 20, known: 20 }) }),
  });

  test("an import whose words are kept offers deleting them beside forgetting it, and a repeat offers only removing it (never two red holds)", () => {
    expect(offersErase(first, "kept", true)).toBe(true);
    expect(offersErase(repeat, "kept", true)).toBe(false);
    expect(offersErase(first, "kept", false)).toBe(false);
    expect(offersErase(first, "deleted", true)).toBe(false);
  });
});
