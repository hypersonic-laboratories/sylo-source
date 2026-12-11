/** A reader of one line of the run book is handed the value it held while the book says the same of it (./run-link.ts `heldRead`). */
import { expect, test } from "vitest";

import { heldRead } from "./run-link";

type Book = { readonly going: readonly { readonly runId: string; readonly label: string }[] };
const lines = (book: Book) => book.going.filter((run) => run.runId === "run-1").map((run) => run.label);
const sameLines = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((line, i) => line === b[i]);

test("a book that moved for another task hands back the very value held, and one that moved for this task a new one", () => {
  const select = heldRead(lines, sameLines);
  const first = select({ going: [{ runId: "run-1", label: "Searching" }] });
  expect(first).toEqual(["Searching"]);
  // every step of every other task makes a new book: a reader handed the same value is not drawn again
  for (let step = 0; step < 50; step += 1) {
    expect(
      select({
        going: [
          { runId: "run-1", label: "Searching" },
          { runId: "run-2", label: `Step ${step}` },
        ],
      }),
    ).toBe(first);
  }
  const moved = select({ going: [{ runId: "run-1", label: "Booking" }] });
  expect(moved).not.toBe(first);
  expect(moved).toEqual(["Booking"]);
  expect(select({ going: [{ runId: "run-1", label: "Booking" }] })).toBe(moved);
});
