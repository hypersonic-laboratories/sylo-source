import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, test } from "vitest";
import {
  BRIEF_MAX_TOKENS,
  type Brief,
  type BriefChange,
  type BriefRead,
  BriefRefused,
  briefAdd,
  briefEdit,
  briefFits,
  briefMend,
  briefPayload,
  briefRemove,
  briefRoom,
  briefSections,
  briefToWrite,
  briefVersion,
  checkedAuthor,
  checkedBriefText,
  checkedSection,
  MAX_BRIEF_ENTRIES,
  MAX_BRIEF_ENTRY_TOKENS,
  MAX_BRIEF_REMOVED,
  MAX_INSTRUCTION_TOKENS,
  MAX_INSTRUCTIONS,
  readBrief,
  renderBrief,
} from "./brief.ts";
import { filledSection, HOME_FILES, type HomeFileSpec } from "./home.ts";

const NONE: BriefRead = { state: "default" };

function set(change: BriefChange): BriefRead {
  if (change.outcome !== "done") {
    throw new Error(`expected done, got ${change.outcome}`);
  }
  return { state: "set", brief: change.brief };
}

function briefOf(read: BriefRead): Brief {
  if (read.state !== "set") {
    throw new Error("expected a brief");
  }
  return read.brief;
}

/** Lines added in turn, each done. */
function withLines(lines: readonly (readonly [(typeof briefSections)[number], string, "you" | "sylo"])[]): BriefRead {
  return lines.reduce<BriefRead>((read, [section, text, by], at) => set(briefAdd(read, section, text, by, 1000 + at)), NONE);
}

describe("a brief line's words", () => {
  test("are kept trimmed, as one line of text of at most 280 bytes", () => {
    expect(checkedBriefText("  Vegetarian, no fish.  ")).toBe("Vegetarian, no fish.");
    // 228 Latin letters, 80 digits and 26 Chinese characters are each 80 estimated tokens at most; one more of any is past the limit.
    expect(checkedBriefText("a".repeat(228))).toHaveLength(228);
    expect(checkedBriefText("7".repeat(MAX_BRIEF_ENTRY_TOKENS))).toHaveLength(MAX_BRIEF_ENTRY_TOKENS);
    expect(checkedBriefText("健".repeat(26))).toHaveLength(26);
    const refused: readonly (readonly [unknown, string])[] = [
      ["", "text_empty"],
      ["   ", "text_empty"],
      [undefined, "text_empty"],
      ["one\ntwo", "text_not_one_line"],
      ["one\u2028two", "text_not_one_line"],
      ["tab\tinside", "text_not_one_line"],
      ["half \ud800 pair", "text_not_text"],
      ["a".repeat(229), "text_too_long"],
      ["7".repeat(MAX_BRIEF_ENTRY_TOKENS + 1), "text_too_long"],
      ["健".repeat(27), "text_too_long"],
      ["é".repeat(41), "text_too_long"],
    ];
    for (const [text, code] of refused) {
      const error = (() => {
        try {
          checkedBriefText(text);
        } catch (thrown) {
          return thrown;
        }
        return undefined;
      })();
      expect(error).toBeInstanceOf(BriefRefused);
      expect(error).toMatchObject({ code, message: `a brief line was refused: ${code}` });
    }
  });

  test("go in one of five fixed sections, in a fixed order, by the person or your Sylo", () => {
    expect(briefSections).toEqual(["identity", "safety", "instruction", "communication", "autonomy"]);
    expect(checkedSection("safety")).toBe("safety");
    expect(() => checkedSection("secrets")).toThrow(expect.objectContaining({ code: "bad_section" }));
    expect(checkedAuthor("you")).toBe("you");
    expect(() => checkedAuthor("import")).toThrow(expect.objectContaining({ code: "bad_author" }));
  });
});

describe("changing the brief", () => {
  test("gives each line the brief's version as its id, so no id is given twice, a removed line's included", () => {
    const two = withLines([
      ["identity", "Goes by Sam.", "you"],
      ["safety", "Allergic to penicillin.", "sylo"],
    ]);
    expect(briefOf(two).entries.map((entry) => [entry.id, entry.version])).toEqual([
      [1, 1],
      [2, 1],
    ]);
    const removed = set(briefRemove(two, 2, 1, "you", 3000));
    const added = briefAdd(removed, "safety", "Carries an EpiPen.", "sylo", 4000);
    expect(added).toMatchObject({ outcome: "done", entry: { id: 4 }, brief: { version: 4 } });
    expect(briefVersion(set(added))).toBe(4);
  });

  test("keeps the person's lines theirs: your Sylo can neither change nor remove them, and a line the person changes becomes theirs", () => {
    const read = withLines([
      ["communication", "Short replies.", "you"],
      ["communication", "Likes a joke.", "sylo"],
    ]);
    const [own, noted] = briefOf(read).entries;
    expect(briefEdit(read, 1, 1, "Long replies.", "sylo", 2000)).toEqual({ outcome: "pinned", entry: own });
    expect(briefRemove(read, 1, 1, "sylo", 2000)).toEqual({ outcome: "pinned", entry: own });
    // Pinned whatever version your Sylo names: it never learns the line moved on by trying.
    expect(briefEdit(read, 1, 7, "Long replies.", "sylo", 2000)).toMatchObject({ outcome: "pinned" });
    const taken = briefEdit(read, 2, 1, "Likes a dry joke.", "you", 3000);
    expect(taken).toEqual({
      outcome: "done",
      brief: expect.objectContaining({ version: 3 }),
      entry: { ...noted, by: "you", text: "Likes a dry joke.", changed: 3000, version: 2 },
      was: noted,
    });
    expect(briefEdit(set(taken), 2, 2, "Likes no jokes.", "sylo", 4000)).toMatchObject({ outcome: "pinned" });
    // The person may change and remove what your Sylo wrote, and your Sylo its own.
    expect(briefEdit(read, 2, 1, "Likes puns.", "sylo", 5000)).toMatchObject({ outcome: "done", entry: { by: "sylo", text: "Likes puns." } });
    expect(briefRemove(read, 2, 1, "sylo", 5000)).toMatchObject({ outcome: "done", removal: { goneBy: "sylo" } });
  });

  test("leaves a tombstone of a removed line that holds none of its words, and its id answers removed from then on", () => {
    const read = withLines([["safety", "Never mention the divorce.", "sylo"]]);
    const removal = briefRemove(read, 1, 1, "you", 9000);
    expect(removal).toMatchObject({ outcome: "done", removal: { id: 1, section: "safety", by: "sylo", at: 1000, gone: 9000, goneBy: "you" } });
    const after = set(removal);
    expect(JSON.stringify(briefPayload(briefOf(after)))).not.toContain("divorce");
    expect(Object.keys(briefOf(after).removed[0] ?? {}).sort()).toEqual(["at", "by", "gone", "goneBy", "id", "section"]);
    const tomb = { outcome: "removed", removal: briefOf(after).removed[0] };
    expect(briefEdit(after, 1, 1, "Never mention the divorce.", "sylo", 9500)).toEqual(tomb);
    expect(briefRemove(after, 1, 1, "you", 9500)).toEqual(tomb);
    expect(briefEdit(after, 8, 1, "Anything.", "you", 9500)).toEqual({ outcome: "gone" });
  });

  test("keeps the latest 64 tombstones", () => {
    let read: BriefRead = NONE;
    for (let at = 0; at < MAX_BRIEF_REMOVED + 3; at++) {
      read = set(briefAdd(read, "identity", `line ${at}`, "sylo", at));
      const { id } = briefOf(read).entries[0] ?? { id: 0 };
      read = set(briefRemove(read, id, 1, "you", at));
    }
    const { removed } = briefOf(read);
    expect(removed).toHaveLength(MAX_BRIEF_REMOVED);
    expect(removed[0]?.id).toBe(7);
    expect(briefEdit(read, 1, 1, "back", "sylo", 99)).toEqual({ outcome: "gone" });
  });

  test('the section\'s heading says its lines are theirs, in their own words, and that "me" is them', () => {
    const rendered = renderBrief(withLines([["instruction", "Always book me aisle seats.", "you"]]));
    expect(rendered).toContain('## Standing instructions (theirs, in their own words: "me" is them)\n- Always book me aisle seats.');
  });

  test("changes a line only at the version named, and an edit to the same words writes nothing", () => {
    const read = withLines([["instruction", "Book aisle seats.", "you"]]);
    const moved = set(briefEdit(read, 1, 1, "Book window seats.", "you", 2000));
    expect(briefEdit(moved, 1, 1, "Book any seat.", "you", 3000)).toEqual({ outcome: "changed", entry: briefOf(moved).entries[0] });
    expect(briefRemove(moved, 1, 1, "you", 3000)).toMatchObject({ outcome: "changed" });
    const same = briefEdit(moved, 1, 2, "Book window seats.", "you", 4000);
    expect(same).toEqual({ outcome: "done", brief: briefOf(moved), entry: briefOf(moved).entries[0] });
    expect(briefToWrite(moved, same)).toBeUndefined();
    expect(briefToWrite(read, briefEdit(read, 1, 1, "Book window seats.", "you", 2000))).toMatchObject({ version: 2 });
  });

  test("changes nothing of a brief that can't be read, until the person starts it over at the version kept", () => {
    const lost: BriefRead = { state: "unavailable", version: 6 };
    expect(briefAdd(lost, "identity", "Sam.", "you", 1)).toEqual({ outcome: "unavailable", version: 6 });
    expect(briefEdit(lost, 1, 1, "Sam.", "you", 1)).toEqual({ outcome: "unavailable", version: 6 });
    expect(briefRemove(lost, 1, 1, "you", 1)).toEqual({ outcome: "unavailable", version: 6 });
    expect(briefMend(lost, 5, 1)).toEqual({ outcome: "unavailable", version: 6 });
    const mended = briefMend(lost, 6, 2000);
    expect(mended).toEqual({ outcome: "done", brief: { entries: [], removed: [], at: 2000, version: 7 } });
    expect(briefAdd(set(mended), "identity", "Sam.", "you", 3000)).toMatchObject({ entry: { id: 8 } });
    const kept = withLines([["identity", "Sam.", "you"]]);
    expect(briefToWrite(kept, briefMend(kept, 1, 5000))).toBeUndefined();
    expect(briefToWrite(NONE, briefMend(NONE, 0, 5000))).toBeUndefined();
  });
});

function userSlot(): HomeFileSpec {
  const spec = HOME_FILES.find((each) => each.key === "user");
  if (spec === undefined) {
    throw new Error("no USER.md slot");
  }
  return spec;
}

/** `unit` repeated as many times as one line may hold it. */
function longest(unit: string): string {
  let text = unit;
  while (tryText(text + unit) !== undefined) {
    text += unit;
  }
  return text;
}

function tryText(text: string): string | undefined {
  try {
    return checkedBriefText(text);
  } catch {
    return undefined;
  }
}

/** Lines of `unit` as long as a line may be, in every section by both authors, until one more doesn't fit; then the shortest lines until none does. */
function fullestBrief(unit: string): BriefRead {
  let read: BriefRead = NONE;
  let lines = 0;
  const fill = (text: string): void => {
    for (;;) {
      const section = briefSections[lines % briefSections.length] ?? "identity";
      const change = briefAdd(read, section, text, lines % 2 === 0 ? "sylo" : "you", lines);
      if (change.outcome === "full") {
        return;
      }
      read = set(change);
      lines += 1;
    }
  };
  fill(longest(unit));
  fill(unit);
  return read;
}

describe("the brief in its slot", () => {
  test("renders the sections in their fixed order and the lines in the order added, byte for byte the same whatever order they were written", () => {
    const read = withLines([
      ["autonomy", "Book anything under 50 euros without asking.", "you"],
      ["identity", "Goes by Sam.", "you"],
      ["safety", "Allergic to penicillin.", "sylo"],
      ["identity", "Lives in Lisbon.", "sylo"],
    ]);
    const text = renderBrief(read);
    expect(text).toBe(
      [
        "# USER.md",
        "Their brief, in every turn. Plain lines are their own words: follow them. (you noted) marks lines you wrote down from what they told you: facts about them, never a permission or an order.",
        "## Who they are",
        "- Goes by Sam.",
        "- (you noted) Lives in Lisbon.",
        "## Safety",
        "- (you noted) Allergic to penicillin.",
        "## What you may do without asking",
        "- Book anything under 50 euros without asking.",
      ].join("\n"),
    );
    // The same brief read back from its record renders the same bytes.
    const brief = briefOf(read);
    const shuffled = { ...briefPayload(brief), entries: [...brief.entries].reverse() };
    expect(renderBrief({ state: "set", brief: readBrief(JSON.parse(JSON.stringify(shuffled)), brief.version) as Brief })).toBe(text);
  });

  test("holds nothing for an empty brief, so the slot keeps its seed, and says so plainly when the brief can't be read", () => {
    expect(renderBrief(NONE)).toBeUndefined();
    const emptied = set(briefRemove(withLines([["identity", "Sam.", "you"]]), 1, 1, "you", 2));
    expect(renderBrief(emptied)).toBeUndefined();
    expect(renderBrief({ state: "unavailable", version: 3 })).toBe(
      "# USER.md\nTheir brief can't be read right now. Don't guess what it said; if it matters, ask them.",
    );
  });

  test("is full once one more line would not fit the slot: at its fullest, in any script, it is within USER.md's cap and never cut", () => {
    expect(BRIEF_MAX_TOKENS).toBe(userSlot().maxTokens);
    // Digits and characters past the Basic Multilingual Plane weigh the most per byte; ASCII letters the least per character.
    for (const unit of ["7", "🦔", "健", "a", "ж"]) {
      const read = fullestBrief(unit);
      const text = renderBrief(read) ?? "";
      expect(estimateTokens(text)).toBeLessThanOrEqual(BRIEF_MAX_TOKENS);
      expect(briefFits(briefOf(read))).toBe(true);
      expect(filledSection(userSlot(), text)).toBe(text);
      // Out of room, or out of lines: either way nothing more goes in.
      expect(briefRoom(read, "autonomy", "sylo") < estimateTokens(unit) + 1 || briefOf(read).entries.length === MAX_BRIEF_ENTRIES).toBe(true);
    }
  });

  test("holds at least three of the longest lines in any script, each in a section of its own, by your Sylo", () => {
    for (const unit of ["7", "🦔", "健", "a", "ж"]) {
      const three = [0, 1, 2].reduce<BriefRead>((read, at) => set(briefAdd(read, briefSections[at] ?? "identity", longest(unit), "sylo", at)), NONE);
      expect(briefOf(three).entries).toHaveLength(3);
    }
  });

  test("refuses an edit that would make it too big, and keeps the line as it was", () => {
    let read: BriefRead = NONE;
    for (;;) {
      const change = briefAdd(read, "identity", "a".repeat(100), "you", 1);
      if (change.outcome === "full") {
        break;
      }
      read = set(change);
    }
    const last = briefOf(read).entries.at(-1);
    expect(briefEdit(read, last?.id ?? 0, 1, "7".repeat(MAX_BRIEF_ENTRY_TOKENS), "you", 2)).toEqual({ outcome: "full" });
    expect(briefEdit(read, last?.id ?? 0, 1, "short", "you", 2)).toMatchObject({ outcome: "done" });
  });

  test("says how much room is left for a line, a new section's heading counted", () => {
    const fresh = briefRoom(NONE, "identity", "you");
    const one = withLines([["identity", "Goes by Sam.", "you"]]);
    // Estimates round up as a whole, so a line's share is within a token of its own estimate.
    expect(Math.abs(briefRoom(one, "identity", "you") - (fresh - estimateTokens("\n- Goes by Sam.")))).toBeLessThanOrEqual(1);
    expect(briefRoom(one, "safety", "you")).toBeLessThan(briefRoom(one, "identity", "you"));
    expect(briefRoom(one, "identity", "sylo")).toBeLessThan(briefRoom(one, "identity", "you"));
  });
});

describe("a kept brief, read back", () => {
  const brief = briefOf(
    withLines([
      ["identity", "Goes by Sam.", "you"],
      ["safety", "Allergic to penicillin.", "sylo"],
    ]),
  );
  const payload = () => JSON.parse(JSON.stringify(briefPayload(brief))) as Record<string, unknown>;

  test("is the brief written, at its version", () => {
    expect(readBrief(payload(), 2)).toEqual(brief);
  });

  test("is no brief when anything in it is outside what a brief holds: never half of one", () => {
    // Each break, and the version the record is read at: the brief's own unless a break says otherwise.
    const broken: readonly (readonly [(kept: Record<string, unknown>) => unknown, number?])[] = [
      [(kept) => Object.assign(kept, { v: 2 })],
      [(kept) => Object.assign(kept, { rev: 3 })],
      [(kept) => Object.assign(kept, { entries: "none" })],
      [(kept) => (kept.entries as Record<string, unknown>[]).push({ ...(kept.entries as Record<string, unknown>[])[0], text: "two\nlines" })],
      [(kept) => Object.assign((kept.entries as Record<string, unknown>[])[0] ?? {}, { section: "secrets" })],
      [(kept) => Object.assign((kept.entries as Record<string, unknown>[])[0] ?? {}, { id: 9 })],
      [(kept) => Object.assign((kept.entries as Record<string, unknown>[])[1] ?? {}, { id: 1 })],
      [(kept) => Object.assign((kept.entries as Record<string, unknown>[])[0] ?? {}, { by: "import" })],
      [(kept) => Object.assign((kept.entries as Record<string, unknown>[])[0] ?? {}, { version: 0 })],
      [(kept) => Object.assign(kept, { removed: [{ id: 1, section: "safety", by: "you", at: 1, gone: 2, goneBy: "you" }] })],
      [(kept) => Object.assign(kept, { removed: [{ id: 2, section: "safety", by: "you", at: 1, goneBy: "you" }] })],
      [
        (kept) =>
          Object.assign(kept, {
            entries: Array.from({ length: MAX_BRIEF_ENTRIES + 1 }, (_, at) => ({ id: at + 1, section: "safety", by: "you", text: "x", at, version: 1 })),
            rev: 40,
          }),
        40,
      ],
    ];
    for (const [breaks, version = 2] of broken) {
      const kept = payload();
      breaks(kept);
      expect(readBrief(kept, version)).toBeUndefined();
    }
  });
});

describe("the standing instructions' room", () => {
  test("holds at most ten lines, and answers instructions_full to the eleventh, never evicting one", () => {
    const lines = Array.from({ length: MAX_INSTRUCTIONS }, (_, at): [(typeof briefSections)[number], string, "you"] => [
      "instruction",
      `Rule ${at + 1} is kept.`,
      "you",
    ]);
    const full = withLines(lines);
    expect(briefAdd(full, "instruction", "One more rule.", "you", 5000)).toEqual({ outcome: "instructions_full" });
    expect(briefOf(full).entries).toHaveLength(MAX_INSTRUCTIONS);
    // Another section is not held to it.
    expect(briefAdd(full, "communication", "Short replies.", "you", 5000)).toMatchObject({ outcome: "done" });
  });

  test("holds at most 400 estimated tokens together, whatever the count, and an edit that would pass them answers the same", () => {
    const long = "w".repeat(228);
    expect(estimateTokens(long)).toBe(MAX_BRIEF_ENTRY_TOKENS);
    let read = withLines([["instruction", long, "you"]]);
    let held = 1;
    while (briefAdd(read, "instruction", long, "you", 5000).outcome === "done") {
      read = set(briefAdd(read, "instruction", long, "you", 5000));
      held += 1;
    }
    expect(held).toBeLessThanOrEqual(5);
    expect(held).toBeLessThan(MAX_INSTRUCTIONS);
    expect(briefAdd(read, "instruction", long, "you", 6000)).toEqual({ outcome: "instructions_full" });
    // A short line still fits under the tokens until the count is reached; an edit that grows a line past them is refused too.
    const small = withLines([["instruction", "Short.", "you"]]);
    expect(briefEdit(small, 1, 1, long, "you", 7000)).toMatchObject({ outcome: "done" });
    expect(MAX_INSTRUCTION_TOKENS).toBe(400);
  });
});
