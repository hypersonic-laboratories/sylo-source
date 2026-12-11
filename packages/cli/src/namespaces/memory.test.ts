// biome-ignore-all lint/security/noSecrets: sample entries, not secrets.
// `sylo memory`: the flags become one batch in the order remove, patch, add; a write says what it did; and a refusal is our own fixed words with a number or a
// pattern's name, never a word of an entry.
import { describe, expect, test } from "vitest";
import type { CoreMemoryBook, CoreMemoryOp, CoreMemoryRefused, CoreMemoryTarget, CoreMemoryWritten } from "../context.ts";
import { COMMAND_LINE, MEMORY_COMMAND_LINE, session } from "./session.fixture.ts";

interface Book extends CoreMemoryBook {
  readonly writes: { target: CoreMemoryTarget; operations: readonly CoreMemoryOp[] }[];
}

const WRITTEN: CoreMemoryWritten = { usage: "2% — 28/1,375 chars", entries: 1, changed: true, removed: [], patched: [] };

function book(answer: CoreMemoryWritten | CoreMemoryRefused = WRITTEN): Book {
  const writes: Book["writes"] = [];
  return {
    writes,
    show: async () => ({
      user: { usage: "2% — 28/1,375 chars", entries: ["Has a daughter, Ivy, who is 4"] },
      memory: { usage: "0% — 0/2,200 chars", entries: [] },
    }),
    write: async (target, operations) => {
      writes.push({ target, operations });
      return answer;
    },
  };
}

const run = (held: Book, command: string): Promise<string> => session({ commandLine: MEMORY_COMMAND_LINE, coreMemory: held }).run(command);

describe("sylo memory show", () => {
  test("prints both lists with how full each is, or the one asked for", async () => {
    expect(await run(book(), "sylo memory show")).toBe("user [2% — 28/1,375 chars]\n- Has a daughter, Ivy, who is 4\n\nmemory [0% — 0/2,200 chars]\n(empty)");
    expect(await run(book(), "sylo memory show --target memory")).toBe("memory [0% — 0/2,200 chars]\n(empty)");
  });
});

describe("sylo memory write", () => {
  test("adds an entry and says the update is complete", async () => {
    const held = book();
    expect(await run(held, 'sylo memory write --target user --add "Has a daughter, Ivy, who is 4"')).toBe(
      "Saved to user: 2% — 28/1,375 chars, 1 entry. This update is complete: do not repeat it.",
    );
    expect(held.writes).toEqual([{ target: "user", operations: [{ action: "add", content: "Has a daughter, Ivy, who is 4" }] }]);
  });

  test("sends one batch for one list: its removes, then its patches each with its new text, then its adds", async () => {
    const held = book({ ...WRITTEN, entries: 3, removed: ["Old printer on floor 1"], patched: [{ before: "Lives in Porto", after: "Lives in Lisbon" }] });
    const said = await run(
      held,
      'sylo memory write --target memory --add "New fact" --patch "Porto" --with "Lisbon" --remove "Old printer" --add "Second fact"',
    );
    expect(held.writes[0]?.operations).toEqual([
      { action: "remove", oldText: "Old printer" },
      { action: "patch", oldText: "Porto", content: "Lisbon" },
      { action: "add", content: "New fact" },
      { action: "add", content: "Second fact" },
    ]);
    expect(said).toContain("3 entries");
    expect(said).toContain("removed: Old printer on floor 1");
    expect(said).toContain("patched: Lives in Porto\n     now: Lives in Lisbon");
  });

  test("says when the entry was already held", async () => {
    expect(await run(book({ ...WRITTEN, changed: false }), 'sylo memory write --target user --add "Has a daughter, Ivy, who is 4"')).toContain(
      "Already in user",
    );
  });

  test("needs something to change, and a new text for each patch", async () => {
    expect(await run(book(), "sylo memory write --target user")).toContain("error missing_flag");
    expect(await run(book(), 'sylo memory write --target user --patch "Porto"')).toContain("Each --patch takes one --with");
    expect(await run(book(), 'sylo memory write --add "x"')).toContain("error missing_flag");
  });

  test.for([
    [{ refused: "over_budget", over: 28, usage: "1,300/1,375" }, "error memory_full: Not saved: user would be 28 characters over its limit (now 1,300/1,375)."],
    [{ refused: "over_budget", usage: "900/1,375" }, "error memory_full: Not saved: user would take more room than it has in the prompt"],
    [{ refused: "no_match", operation: 1 }, "error no_match: Not saved: the 1st --remove matched no entry."],
    [{ refused: "ambiguous", operation: 2 }, "error ambiguous: Not saved: the 1st --add matched more than one entry"],
    [
      { refused: "scan_blocked", operation: 2, pattern: "prompt_injection" },
      "error blocked: Not saved: the 1st --add reads as an injection (prompt_injection).",
    ],
    [{ refused: "would_empty" }, "error would_empty: Not saved: this would remove every entry of user."],
    [{ refused: "retry_cap" }, "error memory_skipped: Memory writes failed several times this turn. Stop retrying"],
    [{ refused: "remember_off" }, "error not_allowed: Not saved: they turned Remember off"],
    [{ refused: "left_out" }, "error not_allowed: Not saved: that is under a topic they asked you to leave out."],
    [{ refused: "secret" }, "error not_allowed: Not saved: that holds a card, account or id number"],
    [{ refused: "instruction" }, "error not_allowed: Not saved: that reads as an order, not a fact."],
    [{ refused: "not_here" }, "error not_allowed: Not done: memory is changed only in a turn their own message started"],
    [{ refused: "outside" }, "error not_allowed: Not saved: this turn has content from outside in view"],
    [{ refused: "unavailable" }, "error unavailable: Memory can't be read right now. Nothing was changed."],
  ] as const)("a refusal in fixed words: %o", async ([refused, opening]) => {
    const said = await run(book(refused), 'sylo memory write --target user --remove "the secret words of an entry" --add "another secret entry"');
    expect(said.startsWith(opening), said).toBe(true);
    expect(said).not.toContain("secret");
  });

  test("with no gates a card or credential in a write is still refused, and a write the book takes is done", async () => {
    const lab = (held: Book) => session({ commandLine: MEMORY_COMMAND_LINE, coreMemory: held });
    const refused = await lab(book({ refused: "secret" })).run('sylo memory write --target user --add "Card 4111 1111 1111 1111"');
    expect(refused.startsWith("error not_allowed: Not saved: that holds a card, account or id number"), refused).toBe(true);
    expect(refused).not.toContain("4111");
    expect(await lab(book()).run('sylo memory write --target user --add "Likes answers in Celsius"')).not.toContain("error");
  });

  test("a full list is told how to make room in one call", async () => {
    const said = await run(book({ refused: "over_budget", over: 28 }), 'sylo memory write --target user --add "x"');
    expect(said).toContain("hint: Run sylo memory show --target user, then retry as ONE sylo memory write that also gives --remove or --patch");
  });
});

describe("where there is no core memory", () => {
  test("the command line has no such namespace", async () => {
    expect(await session({ commandLine: COMMAND_LINE }).run("sylo memory show")).toContain("error unknown_namespace");
  });

  test("a line that lists it without a host behind it says it is not offered", async () => {
    expect(await session({ commandLine: MEMORY_COMMAND_LINE }).run("sylo memory show")).toBe("error unavailable: Memory isn't offered here.");
  });
});

describe("where the prompt names it", () => {
  test("the index the prompt carries gives memory no line, since core memory's own part names its commands, and sylo help still lists it", async () => {
    expect(MEMORY_COMMAND_LINE.index()).not.toContain("  memory:");
    expect(MEMORY_COMMAND_LINE.index()).toContain("  note:");
    expect(await run(book(), "sylo help")).toContain("  memory: Your memory: what you keep in view always.");
  });
});

describe("show --removed, a write with no room, and a review on request", () => {
  test("show --removed lists what the review took out, by day and list, and says how to put one back", async () => {
    const held: Book = {
      ...book(),
      show: async () => ({
        user: { usage: "2% — 28/1,375 chars", entries: ["Has a daughter, Ivy, who is 4"] },
        memory: { usage: "0% — 0/2,200 chars", entries: [] },
        removed: [
          { target: "user", text: "Lives in Porto", day: "2026-11-18" },
          { target: "memory", text: "Old printer on floor 1", day: "2026-11-19" },
        ],
      }),
    };
    const all = await run(held, "sylo memory show --removed");
    expect(all).toContain("removed by your review in the last 30 days (put one back with sylo memory write --add)");
    expect(all).toContain("- 2026-11-18 user: Lives in Porto");
    expect(all).toContain("- 2026-11-19 memory: Old printer on floor 1");
    expect(await run(held, "sylo memory show --removed --target memory")).not.toContain("Lives in Porto");
    expect(await run(held, "sylo memory show")).not.toContain("removed by your review");
    expect(await run(book(), "sylo memory show --removed")).toContain("removed by your review in the last 30 days: nothing");
  });

  test("a write the list has no room for says the list as it stands, as output, so one more call can make room", async () => {
    const full = await run(
      book({ refused: "over_budget", over: 40, usage: "98% — 1,350/1,375 chars", entries: ["Lives in Lisbon", "Likes tea"] }),
      'sylo memory write --target user --add "A new fact"',
    );
    expect(full).toContain("Not saved: user would be 40 characters over its limit (now 98% — 1,350/1,375 chars).");
    expect(full).toContain("user now:\n- Lives in Lisbon\n- Likes tea");
    expect(full).toContain("Retry as ONE sylo memory write");
    // Without the list (the cap on failed tries, a host that gives none), it is the error it was, with no entry in it.
    const bare = await run(book({ refused: "over_budget", over: 40 }), 'sylo memory write --target user --add "A new fact"');
    expect(bare).toContain("error memory_full:");
    expect(bare).not.toContain("user now:");
  });

  test("review asks the host to read the conversation soon, and says why not where it can't", async () => {
    let asked = 0;
    const held: Book = {
      ...book(),
      review: async () => {
        asked += 1;
        return { due: true };
      },
    };
    expect(await run(held, "sylo memory review")).toContain("Your review reads this conversation once it goes quiet");
    expect(asked).toBe(1);
    expect(await run({ ...book(), review: async () => ({ refused: "remember_off" }) }, "sylo memory review")).toContain("error not_allowed:");
    expect(await run({ ...book(), review: async () => ({ refused: "not_here" }) }, "sylo memory review")).toContain("only in a turn their own message started");
    expect(await run(book(), "sylo memory review")).toContain("error unavailable:");
  });
});
