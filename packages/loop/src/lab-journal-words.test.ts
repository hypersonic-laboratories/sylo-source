// What lab's core prompt tells its turn about the journal, pinned without a model (the journal eval measures that the model follows it). A question that
// lists (what is open, a recap, a day, what ran for them) was answered from a read of one or two rows in a few words: the model stopped after one page, took
// a row for the whole record, and merged or dropped rows. Lab alone says to read it all and name every row, and to look in that day's chats for what a row
// leaves out (a day pass keeps what got done, not every ask); the default loop's prompt, which production runs, carries none of it.
import { describe, expect, test } from "vitest";
import { CORE_TEXT } from "./prompt-text.ts";

/** The journal bullet of lab's core prompt. */
function journalLine(): string {
  const line = CORE_TEXT.split("\n").find((each) => each.includes("sylo journal day"));
  expect(line).toBeDefined();
  return line ?? "";
}

describe("lab's journal words", () => {
  // Reading on is the journal's own answer: a long day or span ends with "More items follow:" and the command that reads on (cli journal tests).
  test("say to read all of it and to name every row", () => {
    const line = journalLine();
    expect(line).toContain("read all of it");
    expect(line).toContain("sylo journal day --day <date>");
    expect(line).toContain("list --from <date> --to <date>");
    expect(line).toContain("name every row");
  });

  test("count a row still going or waiting on them as open, beside the to-do list", () => {
    const line = journalLine();
    expect(line).toContain("rows still going or waiting on them");
    expect(line).toContain("todo list");
  });

  test("send a day's asks and a row's details to that day's chats, with the query the search needs", () => {
    const line = journalLine();
    expect(line).toContain("a day's rows can miss an ask");
    expect(line).toContain("may predate the reply");
    expect(line).toContain('sylo note search --query "<words>" --in chats --from <date> --to <date> --limit 50');
  });

  test("keep the chat search away from a private or health row, named as the journal wrote it", () => {
    expect(journalLine()).toContain("never for a row asked as private or health: name it as the journal wrote it, no more");
  });

  test("count a row where Sylo searched, compared or booked on a site as run for them, task or not", () => {
    expect(journalLine()).toContain("every row where you searched, compared or booked on a site");
  });

  test("keep the list rule of the texting lines beside it", () => {
    expect(CORE_TEXT).toContain("A list they ask for names every row the commands gave, one short line each.");
  });
});
