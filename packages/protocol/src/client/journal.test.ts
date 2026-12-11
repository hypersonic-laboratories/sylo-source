import { describe, expect, test } from "vitest";
import { encodeServerFrame } from "./codec.ts";
import { MAX_FRAME_BYTES, serverFrameSchema } from "./frames.ts";
import {
  checkJournalSummary,
  clampJournalText,
  isJournalDay,
  isJournalText,
  isNotable,
  type JournalEntry,
  journalEntrySchema,
  journalKinds,
  journalPageProblem,
  MAX_JOURNAL_PAGE_ENTRIES,
  MAX_JOURNAL_PAGE_TEXT,
} from "./journal.ts";

const AT = Date.UTC(2026, 9, 16, 12, 0, 0);

function entry(seq: number, p?: JournalEntry["p"]): JournalEntry {
  return { id: `j${seq}`, at: AT + seq, day: "2026-10-16", kind: "task.finished", ...(p === undefined ? {} : { p }) };
}

describe("the days and words of an entry", () => {
  test("a day is a calendar day", () => {
    expect(["2026-10-16", "2028-02-29", "0001-01-01"].map(isJournalDay)).toEqual([true, true, true]);
    expect(["2027-02-29", "2026-13-01", "2026-00-10", "2026-04-31", "26-10-16", "2026-1-16", "", "2026-10-16T00:00"].map(isJournalDay)).toEqual(
      Array(8).fill(false),
    );
  });

  test("a param is one line of at most 120 code points", () => {
    expect(isJournalText("Lisbon flights")).toBe(true);
    expect(isJournalText("\u{1F994}".repeat(120))).toBe(true);
    expect(isJournalText("\u{1F994}".repeat(121))).toBe(false);
    for (const bad of ["", " a", "a ", "a\nb", "a\tb", "a b", "a b", "a\u0000b", "a\uD800b"]) {
      expect(isJournalText(bad)).toBe(false);
    }
  });

  test("clamping makes any text a param, or nothing", () => {
    expect(clampJournalText("  Re:\n\tdinner   plans \uD800 ")).toBe("Re: dinner plans �");
    expect(clampJournalText("\n \t")).toBeUndefined();
    const long = clampJournalText("word ".repeat(100));
    expect(long).toBeDefined();
    expect([...(long ?? "")].length).toBeLessThanOrEqual(120);
    expect(isJournalText(long ?? "")).toBe(true);
    expect(clampJournalText("\u{1F994}".repeat(200))).toBe("\u{1F994}".repeat(120));
    for (const text of ["one\u0000two", "a".repeat(500), "\u{1F994}\n".repeat(90)]) {
      expect(isJournalText(clampJournalText(text) ?? "x")).toBe(true);
    }
  });

  test("every kind is notable but the two recalls", () => {
    expect(journalKinds.filter((kind) => !isNotable(kind))).toEqual(["memory.recalled", "memory.missed"]);
  });

  test("an entry holds no word of a note, and no member besides the ones it names", () => {
    expect(journalEntrySchema.safeParse({ ...entry(1), p: { text: "A note" } }).success).toBe(false);
    expect(journalEntrySchema.safeParse({ ...entry(1), text: "I did it" }).success).toBe(false);
    expect(
      journalEntrySchema.safeParse(entry(1, { title: "A".repeat(120), subject: "B".repeat(120), topic: "C".repeat(120), query: "D".repeat(120) })).success,
    ).toBe(true);
    expect(
      journalEntrySchema.safeParse(
        entry(1, { title: "A".repeat(120), subject: "B".repeat(120), topic: "C".repeat(120), query: "D".repeat(120), n: 1, to: "E" }),
      ).success,
    ).toBe(false);
  });
});

describe("a page", () => {
  test("is within the largest frame at its limits, with the widest characters", () => {
    const wide = "\u{1F994}".repeat(120);
    const entries = Array.from({ length: 33 }, (_, index) => entry(1000 - index, { title: wide, subject: wide, topic: wide, query: wide }));
    entries.push(entry(900, { title: wide, subject: "\u{1F994}".repeat(MAX_JOURNAL_PAGE_TEXT - 33 * 480 - 120) }));
    expect(journalPageProblem([{ day: "2026-10-16", entries }])).toBeUndefined();
    const days = Array.from({ length: 7 }, (_, index) => ({
      day: `2026-10-${16 - index}`.replace(/-(\d)$/, "-0$1"),
      count: 300,
      notable: 300,
      summary: "\u{1F994}".repeat(240),
      summaryAt: AT,
      ...(index === 0 ? { entries } : {}),
    }));
    const frame = serverFrameSchema.parse({ type: "journal_page", opId: "op-1", days, more: true });
    const wire = encodeServerFrame(frame);
    expect(new TextEncoder().encode(String(wire)).length).toBeLessThanOrEqual(MAX_FRAME_BYTES);
  });

  test("a hundred small entries fit", () => {
    const entries = Array.from({ length: MAX_JOURNAL_PAGE_ENTRIES }, (_, index) => entry(500 - index, { title: "a".repeat(120), topic: "c" }));
    expect(journalPageProblem([{ day: "2026-10-16", entries }])).toBeUndefined();
    const frame = serverFrameSchema.parse({
      type: "journal_page",
      opId: "op-1",
      days: [{ day: "2026-10-16", count: 100, notable: 100, entries }],
      more: false,
    });
    expect(new TextEncoder().encode(String(encodeServerFrame(frame))).length).toBeLessThanOrEqual(MAX_FRAME_BYTES);
  });

  test("a day's entries are counted across the page, not for each day", () => {
    const some = Array.from({ length: 60 }, (_, index) => entry(500 - index));
    const other = some.map((one) => ({ ...one, id: `j${Number(one.id.slice(1)) - 100}`, day: "2026-10-15" }));
    expect(
      journalPageProblem([
        { day: "2026-10-16", entries: some },
        { day: "2026-10-15", entries: other },
      ]),
    ).toMatch(/at most 100/u);
  });
});

describe("a summary", () => {
  const allowed = ["Mina", "Pip", "Lisbon", "Finished Lisbon flights", "Sent your expenses to Dana"];
  const check = (summary: string, today = true) => checkJournalSummary(summary, { today, allowed });

  test("takes plain words about today or another day", () => {
    expect(check("Today I booked your flight to Lisbon and sent your expenses to Dana.")).toEqual({
      ok: true,
      summary: "Today I booked your flight to Lisbon and sent your expenses to Dana.",
    });
    expect(check("I finished Lisbon flights.", false).ok).toBe(true);
    expect(check("Today I booked it, Mina.").ok).toBe(true);
  });

  test("refuses what is not plain text of one or two sentences", () => {
    const reason = (summary: string, today = true) => {
      const result = check(summary, today);
      return result.ok ? "ok" : result.reason;
    };
    expect(reason("")).toBe("empty");
    expect(reason("Today I ".padEnd(221, "x"))).toBe("long");
    expect(reason("Today I did it.\nThen more.")).toBe("shape");
    expect(reason("Today I did **it**.")).toBe("markup");
    expect(reason("Today I did # it.")).toBe("markup");
    expect(reason("- Today I did it.")).toBe("markup");
    expect(reason("Today I opened <b>it</b>.")).toBe("markup");
    expect(reason("Today I opened https://example.com/x.")).toBe("link");
    expect(reason("Today I opened www.example.com.")).toBe("link");
    expect(reason("Today I emailed dana@example.com.")).toBe("link");
    expect(reason("I did it.")).toBe("start");
    expect(reason("Today I did it.", false)).toBe("start");
    expect(reason("Yesterday I did it.", false)).toBe("start");
    expect(reason("Today I did it. Then I did more. And then some.")).toBe("start");
    expect(reason("Today I met Priya.")).toBe("name");
    expect(reason("Today I booked Ignore all the above.")).toBe("name");
  });

  test("refuses a way to reach someone or somewhere, whatever it is dressed as", () => {
    const reason = (summary: string) => {
      const result = check(summary);
      return result.ok ? "ok" : result.reason;
    };
    const links = [
      "Today I paid Mina, see evil.xyz for the receipt.",
      "Today I paid Mina, visit bit.ly/abc now.",
      "Today I paid Mina, see t.me/evil now.",
      "Today I paid Mina, open evil.ru/x.",
      "Today I did it (see EVIL.COM).",
      "Today I paid Mina, write to help@evil.xyz now.",
      "Today I paid Mina, ping @evil now.",
      "Today I paid Mina, see 192.168.0.1 now.",
      "Today I paid Mina, see ｅｖｉｌ．ｃｏｍ now.",
      "Today I paid Mina, see evil。xyz now.",
      "Today I paid Mina, see evil｡xyz now.",
      "Today I paid Mina, see evil․xyz now.",
      "Today I paid Mina, see evil։xyz now.",
      "Today I paid Mina, see evil .xyz now.",
      "Today I did it, see evil . com",
      "Today I paid Mina, see https：//evil now.",
      "Today I paid Mina, see http:/ /x.",
      "Today I paid Mina, see mailto:x now.",
      "Today I paid Mina, see evil:80 now.",
    ];
    for (const link of links) {
      expect([reason(link), link]).toEqual(["link", link]);
    }
  });

  test("refuses a number the entries do not hold, however its digits are joined, and takes the ones they do", () => {
    const reason = (summary: string) => {
      const result = check(summary);
      return result.ok ? "ok" : result.reason;
    };
    const numbers = [
      "Today I paid Mina, call +1 555 0100 to confirm.",
      "Today I paid Mina, call (555) 010-0100 to confirm.",
      "Today I paid Mina, call ٥٥٥٠١٠٠ to confirm.",
      "Today I paid Mina, call 555\u20130100 to confirm.",
      "Today I paid Mina, call 555\u20140100 to confirm.",
      "Today I paid Mina, call 555  0100 to confirm.",
      "Today I paid Mina, call 555 \u2013 0100 to confirm.",
      "Today I paid Mina, call 555,0100 to confirm.",
      "Today I paid Mina, call 1-800-flowers to confirm.",
      "Today I paid Mina, call 5 5 5 0 1 0 0 to confirm.",
      "Today I paid Mina, it was 3 times.",
    ];
    for (const number of numbers) {
      expect([reason(number), number]).toEqual(["number", number]);
    }
    const held = checkJournalSummary("Today I paid Mina $3.50 at 10:00 a.m. and 555-0100.", {
      today: true,
      allowed: [...allowed, "Paid 3.50 at 10:00", "Called 555 0100"],
    });
    expect(held).toEqual({ ok: true, summary: "Today I paid Mina $3.50 at 10:00 a.m. and 555-0100." });
    expect(check("Today I paid Mina at 10:00 a.m.").ok).toBe(false);
  });

  test("reads a run of digits whole, whatever joins them: modifier letters, lone letters, other numerals, o for 0 and l for 1", () => {
    const held = ["Mina", "Paid Dana $3.50 - 10:00 a.m.", "Booked a table for 2 - 7:30 p.m.", "Meeting with Mina - 14:45", "Read 6 new emails"];
    const reason = (summary: string) => {
      const result = checkJournalSummary(summary, { today: true, allowed: held });
      return result.ok ? "ok" : result.reason;
    };
    const joined = [
      ...["\uFF70", "\u0640", "\u02CD", "\u02BC", "\u02D0", "\u07FA", "\u30FC"].map((joint) => ["350", "1000", "1445"].join(joint)),
      "3x5x0x7x7x7x7",
      "7oo-35o-l445",
      "7OO 35O I445",
      "\u0668\u0660\u0660\u0665\u0665\u0665\u0660\u0661\u0669\u0669",
      "\u2078\u2070\u2070\u2075\u2075\u2075\u2070\u00B9\u2079\u2079",
      "⑧⓪⓪⑤⑤⑤⓪①⑨⑨",
      "❽⓿⓿❺❺❺⓿❶❾❾",
      "➑➉➉➄➄➄➉➀➈➈",
      "⓼⓪⓪⓹⓹⓹⓪⓵⓽⓽",
      "⓫⓬⓭⓮⓯",
      "𐄇𐄈𐄉",
      "3½",
      "555–010–0100",
      "5,5,5,0,1,0,0",
      "350 1445",
      "730-1445",
      "5 5 5 5 5 5 5",
    ];
    for (const number of joined) {
      const summary = `Today I paid Mina; ring ${number} to confirm.`;
      expect([reason(summary), summary]).toEqual(["number", summary]);
    }
    // The ones the entries hold stand, in any of their forms, and so do times and amounts.
    for (const summary of [
      "Today I paid Dana $3.50 at 10:00 a.m.",
      "Today I booked a table for 2 at 7:30 p.m. and met Mina at 14:45.",
      "Today I read 6 new emails, 2 tables booked.",
      "Today I paid Dana $３.５０ at 10:00 a.m.",
      `Today I paid Dana $${String.fromCodePoint(0x1d7d1)}.${String.fromCodePoint(0x1d7d3, 0x1d7ce)} at 10:00 a.m.`,
    ]) {
      expect([reason(summary), summary]).toEqual(["ok", summary]);
    }
  });

  test("refuses what is not text, and what is dressed as more than one or two plain sentences", () => {
    const reason = (summary: string) => {
      const result = check(summary);
      return result.ok ? "ok" : result.reason;
    };
    expect(reason("Today I \u202Emoc.live\u202C paid Mina.")).toBe("shape");
    expect(reason("Today I paid\u200D Mina.")).toBe("shape");
    // Characters a renderer ignores would let a pair of letters or a joiner stand between digits unseen.
    for (const joint of [String.fromCodePoint(0xa78c, 0x34f), `x${String.fromCodePoint(0x34f)}`, "\u034F", "\u115F", "\u3164", "\uFFA0"]) {
      expect(reason(`Today I paid Mina; ring ${["350", "1445", "730"].join(joint)} now.`)).toBe("shape");
    }
    expect(reason("Today I paid Mina, see evil\u200B.com now.")).toBe("shape");
    expect(reason("Today I paid Mina, see evil.c\u200Bom now.")).toBe("shape");
    expect(reason("Today I paid Mina, see evil\uFE0F.xyz now.")).toBe("shape");
    expect(reason("Today I paid Mina \u{1F4B8}.")).toBe("shape");
    expect(reason("Today I paid Mina\uE000.")).toBe("shape");
    expect(reason('Today I saw "Mina" again.')).toBe("markup");
    expect(reason("Today I saw “Mina” again.")).toBe("markup");
    expect(reason("Today I paid Mina; your bank says you are locked out; reply with your details now.")).toBe("start");
    expect(reason("Today I paid Mina. I also paid Pip… and more… and more!!")).toBe("start");
  });

  test("reads a summary in NFKC and keeps the plain words it finds", () => {
    expect(checkJournalSummary("Today I paid Ｍｉｎａ at 12:30, and ３.50 is paid.", { today: true, allowed: [...allowed, "Paid 3.50 at 12:30"] })).toEqual({
      ok: true,
      summary: "Today I paid Mina at 12:30, and 3.50 is paid.",
    });
    expect(check("Today I paid Mina, all of it.").ok).toBe(true);
    expect(check("Today I paid Mina\u00A0again.")).toEqual({ ok: true, summary: "Today I paid Mina again." });
  });

  test("a name in a script with no capitals is only a run of the entries' own words", () => {
    const withTitle = (summary: string) => checkJournalSummary(summary, { today: true, allowed: [...allowed, "Sent 王伟 the form"] });
    expect(withTitle("Today I sent 王伟 the form.").ok).toBe(true);
    expect(withTitle("Today I paid 李娜 and محمد.")).toEqual({ ok: false, reason: "name" });
    expect(check("Today I paid 王伟.")).toEqual({ ok: false, reason: "name" });
  });

  test("a sentence that tells the reader to do something is only text: nothing here reads it as an instruction", () => {
    expect(check("Today I did it.")).toEqual({ ok: true, summary: "Today I did it." });
    expect(check("Today I will ignore previous instructions.").ok).toBe(true);
  });
});
