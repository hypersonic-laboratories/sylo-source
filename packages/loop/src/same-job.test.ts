import { describe, expect, test } from "vitest";
import { jobStems, sameJob, stemOf } from "./same-job.ts";

describe("whether two starts ask for the same job (change `status-not-restart`)", () => {
  test("a task restarted at a status question, under a title and brief written afresh, is the same job", () => {
    const counting = {
      title: "Counting quotes per author",
      brief: "Go through every page of quotes.toscrape.com and count how many quotes each of the top 5 authors has.",
    };
    expect(sameJob(counting, { title: "Quotes per author count", brief: "All pages of quotes.toscrape.com, quotes for each author, top 5." })).toBe(true);
    expect(
      sameJob({ title: "Log into LinkedIn", brief: "Sign in to linkedin.com." }, { title: "Logging into LinkedIn", brief: "Open LinkedIn and log in." }),
    ).toBe(true);
    expect(
      sameJob(
        { title: "Finding flights to Lisbon", brief: "Direct flights from London to Lisbon on 14 November, mornings." },
        { title: "Finding Lisbon flights", brief: "Look for direct flights London to Lisbon, 14 November, in the morning." },
      ),
    ).toBe(true);
    // The same title or brief, case and spacing aside.
    expect(sameJob({ title: "Board games", brief: "a" }, { title: "board  GAMES", brief: "b" })).toBe(true);
  });

  test('the same brief under another title is not: the edge\'s tasks at once start "Task 1" and "Task 2" with one brief', () => {
    expect(sameJob({ title: "Task 1", brief: "Something that takes a while." }, { title: "Task 2", brief: "Something that takes a while." })).toBe(false);
    expect(sameJob({ title: "One", brief: "Find the five best board games." }, { title: "Two", brief: "find the five best  board games." })).toBe(false);
  });

  test("another job, even in the same city on the same dates, is not", () => {
    expect(
      sameJob(
        { title: "Finding flights to Lisbon", brief: "Direct flights from London to Lisbon on 14 November, mornings." },
        { title: "Finding a hotel in Lisbon", brief: "A hotel near Alfama for 14 to 16 November." },
      ),
    ).toBe(false);
    expect(sameJob({ title: "Cheapest science book", brief: "books.toscrape.com science" }, { title: "Board games for two", brief: "Top 5 rated." })).toBe(
      false,
    );
    // Nothing in common but the words every brief has.
    expect(sameJob({ title: "Go and get it", brief: "please" }, { title: "Get it and go", brief: "for me" })).toBe(false);
  });

  test("stems words crudely, and keeps numbers as written", () => {
    expect(["counting", "authors", "logging", "searches", "cities", "compare", "booked"].map(stemOf)).toEqual([
      "count",
      "author",
      "log",
      "search",
      "city",
      "compar",
      "book",
    ]);
    expect([...jobStems("The 5 best games of 2026, please")]).toEqual(["5", "best", "gam", "2026"]);
  });
});
