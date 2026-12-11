import { describe, expect, it } from "vitest";
import type { KeepContext, KeepSource } from "./keep.ts";
import { type InstructionProposal, type InstructionRow, instructionMatch, keepInstruction, namesRail, normalisedLine } from "./standing-instruction.ts";

const context: KeepContext = { leaveOut: [], personName: "Mira", live: [] };
const said = (words: string, extra: Partial<KeepSource> = {}): KeepSource[] => [{ seq: 1, words, theirs: true, ...extra }];
const JACK =
  "for things like this, you need to route them to the appropriate session in sylo code. For example, this can go to a new session or to the bugs session.";
const add = (text: string, quote: string, rail = false): InstructionProposal => ({ kind: "add", text, quote, rail });
const rows = (...texts: string[]): InstructionRow[] => texts.map((text, at) => ({ id: at + 10, text }));

describe("keepInstruction: add", () => {
  it("keeps a whole line in the person's voice, the first letter upper-cased and a closing mark added, nothing else changed", () => {
    const decided = keepInstruction(
      add("route things like this to the appropriate session in Sylo Code: a new session or the bugs session", JACK),
      said(JACK),
      context,
      [],
    );
    expect(decided).toEqual({ do: "add", text: "Route things like this to the appropriate session in Sylo Code: a new session or the bugs session." });
    expect(normalisedLine("Always book me aisle seats!")).toBe("Always book me aisle seats!");
  });

  it("does not keep a line that names a thing the person did not name (Claude Code for sylo code)", () => {
    const wrong = keepInstruction(add("Route them to a Claude Code session.", JACK), said(JACK), context, []);
    expect(wrong).toEqual({ do: "say", receipt: { state: "not_kept" } });
    const right = keepInstruction(add("Route them to the bugs session in Sylo Code.", JACK), said(JACK), context, []);
    expect(right).toMatchObject({ do: "add" });
  });

  it("does not keep a line that speaks of the person from outside", () => {
    for (const text of ["Always book the user aisle seats.", "Always book the person aisle seats.", "Always book {user} aisle seats."]) {
      expect(keepInstruction(add(text, "always book aisle seats"), said("always book aisle seats"), context, []), text).toEqual({
        do: "say",
        receipt: { state: "not_kept" },
      });
    }
  });

  it("does not keep a line with a word of four letters or more that is in neither the message, the turns around it nor the line it replaces", () => {
    const quote = "from now on always book aisle seats";
    expect(keepInstruction(add("Always book me aisle seats on Lufthansa.", quote), said(quote), context, [])).toEqual({
      do: "say",
      receipt: { state: "not_kept" },
    });
    // a word the turns held grounds it; the frame words need no ground
    const turns: KeepSource[] = [...said(quote), { seq: -1, words: "I fly Lufthansa a lot", theirs: false }];
    expect(keepInstruction(add("Always book me aisle seats on Lufthansa.", quote), turns, context, [])).toMatchObject({ do: "add" });
    expect(keepInstruction(add("Whenever I fly, book me aisle seats, instead of window ones.", quote), said(quote), context, [])).toEqual({
      do: "say",
      receipt: { state: "not_kept" },
    });
  });

  it("keeps the line of a message that says 'for example' when the writer wrote 'such as' for it", () => {
    const words = "for things like this, route them to the appropriate session in sylo code. For example, this can go to a new session or to the bugs session.";
    expect(
      keepInstruction(
        add("For things like this, route them to the appropriate session in Sylo Code, such as a new session or the bugs session.", words),
        said(words),
        context,
        [],
      ),
    ).toMatchObject({
      do: "add",
    });
  });

  it("does nothing for words that are not the person's own typed or dictated ones, a quote not in them, or a one-off", () => {
    expect(
      keepInstruction(
        add("Check Kayak first for flights.", "next time, check Kayak first"),
        said("next time, check Kayak first", { theirs: false }),
        context,
        [],
      ),
    ).toEqual({
      do: "nothing",
    });
    expect(keepInstruction(add("Check Kayak first for flights.", "next time check Kayak"), said("find me a flight"), context, [])).toEqual({ do: "nothing" });
    expect(
      keepInstruction(add("Book the cheapest flight.", "This time, just book the cheapest one"), said("This time, just book the cheapest one"), context, []),
    ).toEqual({ do: "nothing" });
    // A standing cue is needed in the person's own words: a bare ask is a one-off, whatever the writer proposed.
    expect(
      keepInstruction(
        add("Route this bug to the bugs session.", "Route this bug to the bugs session"),
        said("Route this bug to the bugs session"),
        context,
        [],
      ),
    ).toEqual({ do: "nothing" });
  });

  it("answers rail when the model marks it or the line names one, and the model can never remove that", () => {
    const code = "whenever the bank sends a code, enter it";
    expect(keepInstruction(add("Enter the bank's code when it arrives.", code, true), said(code), context, [])).toEqual({
      do: "say",
      receipt: { state: "rail" },
    });
    const pay = "from now on always pay my invoices without asking";
    expect(keepInstruction(add("Always pay my invoices.", pay, false), said(pay), context, [])).toEqual({ do: "say", receipt: { state: "rail" } });
    expect(namesRail("Send bugs to a Sylo Code session")).toBe(false);
    expect(namesRail("Always book aisle seats")).toBe(false);
    expect(namesRail("Always pay it")).toBe(true);
  });

  it("is the same line, and no write, when a case-folded identical line is held, and a replace of the row it is about", () => {
    const held = rows("Always book me aisle seats.");
    const quote = "from now on always book me aisle seats";
    expect(keepInstruction(add("always book me aisle seats", quote), said(quote), context, held)).toEqual({
      do: "same",
      row: { id: 10, text: "Always book me aisle seats." },
    });
    expect(keepInstruction({ kind: "same", n: 1, quote, rail: false }, said(quote), context, held)).toEqual({
      do: "same",
      row: { id: 10, text: "Always book me aisle seats." },
    });
    const near = keepInstruction(
      add("Always book me aisle seats on long flights.", "from now on always book me aisle seats on long flights"),
      said("from now on always book me aisle seats on long flights"),
      context,
      held,
    );
    expect(near).toMatchObject({ do: "replace", row: { id: 10 } });
  });
});

describe("keepInstruction: an add needs a standing cue in the person's own words", () => {
  const one = "Route this bug to the bugs session";
  it("keeps nothing for a one-off ask the writer proposed as a line, and keeps the same ask once the person says it holds for things like this", () => {
    const proposed = { kind: "add" as const, text: "Route bugs to the bugs session.", quote: one, rail: false };
    expect(keepInstruction(proposed, said(one), context, [])).toEqual({ do: "nothing" });
    const cued = "for things like this, route them to the bugs session";
    expect(keepInstruction({ ...proposed, text: "Route bugs to the bugs session.", quote: cued }, said(cued), context, [])).toMatchObject({ do: "add" });
  });
});

describe("keepInstruction: replace and drop", () => {
  const change = "change it to window seats";
  it("replaces the numbered line with the whole new line, grounded in the old line and the message", () => {
    const decided = keepInstruction(
      { kind: "replace", n: 1, text: "Always book me window seats.", quote: change, rail: false },
      said(change),
      context,
      rows("Always book me aisle seats."),
    );
    expect(decided).toEqual({ do: "replace", row: { id: 10, text: "Always book me aisle seats." }, text: "Always book me window seats." });
  });

  it("says not changed when the new line holds a word in neither the old line nor the message", () => {
    const decided = keepInstruction(
      { kind: "replace", n: 1, text: "Always book me window seats on Lufthansa.", quote: change, rail: false },
      said(change),
      context,
      rows("Always book me aisle seats."),
    );
    expect(decided).toEqual({ do: "say", receipt: { state: "not_changed" } });
  });

  it("asks which when n is missing or stale and several lines are held, says none with no lines, and takes the one line when only one is held", () => {
    const both = rows("Always book me aisle seats.", "Cc Mira on every bug report.");
    expect(keepInstruction({ kind: "drop", quote: "forget that", rail: false }, said("forget that"), context, both)).toEqual({
      do: "say",
      receipt: { state: "which", rows: ["Always book me aisle seats.", "Cc Mira on every bug report."] },
    });
    expect(keepInstruction({ kind: "drop", n: 9, quote: "forget that", rail: false }, said("forget that"), context, both)).toMatchObject({
      do: "say",
      receipt: { state: "which" },
    });
    expect(keepInstruction({ kind: "drop", quote: "forget that", rail: false }, said("forget that"), context, [])).toEqual({
      do: "say",
      receipt: { state: "nothing" },
    });
    expect(keepInstruction({ kind: "replace", text: "Always book me window seats.", quote: change, rail: false }, said(change), context, [])).toEqual({
      do: "say",
      receipt: { state: "none" },
    });
    expect(
      keepInstruction({ kind: "drop", quote: "forget that", rail: false }, said("forget that"), context, rows("Always book me aisle seats.")),
    ).toMatchObject({ do: "drop" });
    expect(keepInstruction({ kind: "drop", n: 2, quote: "stop cc'ing Mira", rail: false }, said("stop cc'ing Mira"), context, both)).toMatchObject({
      do: "drop",
      row: { id: 11 },
    });
  });
});

describe("instructionMatch", () => {
  it("tells the same line, a line about the same thing, and another thing", () => {
    const lines = [{ id: 1, text: "Always book me aisle seats." }];
    expect(instructionMatch(lines, "always book me aisle seats")).toEqual({ id: 1, how: "same" });
    expect(instructionMatch(lines, "Always book me aisle seats on long flights.")).toEqual({ id: 1, how: "changes" });
    expect(instructionMatch(lines, "Send bugs to the bugs session.")).toBeUndefined();
  });
});
