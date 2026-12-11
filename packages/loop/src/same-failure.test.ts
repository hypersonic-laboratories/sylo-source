import { describe, expect, test } from "vitest";
import { SAME_FAILURE_AFTER, SAME_FAILURE_NOTE, SameFailures } from "./same-failure.ts";

const failed = (text: string) => ({ content: [{ type: "text" as const, text }], details: { action: "web search" }, isError: true });
const worked = (text: string) => ({ content: [{ type: "text" as const, text }], details: { action: "web search" }, isError: false });
const textOf = (result: { readonly content: readonly { readonly text?: string }[] }): string => result.content[0]?.text ?? "";

describe("the note after three identical failures", () => {
  test("the first two failures of a line are returned as they were, the third and each later one gets the note", () => {
    const failures = new SameFailures();
    const results = [1, 2, 3, 4].map(() => failures.mark("web search --query hours", failed("Nothing came back.")));
    expect(results.map(textOf)).toEqual([
      "Nothing came back.",
      "Nothing came back.",
      `Nothing came back.${SAME_FAILURE_NOTE}`,
      `Nothing came back.${SAME_FAILURE_NOTE}`,
    ]);
    expect(SAME_FAILURE_AFTER).toBe(3);
  });

  test("it only adds words: the result's other fields and its error mark are the same", () => {
    const failures = new SameFailures();
    failures.mark("a", failed("No."));
    failures.mark("a", failed("No."));
    const third = failures.mark("a", failed("No."));
    expect(third).toMatchObject({ details: { action: "web search" }, isError: true });
    expect(third.content).toHaveLength(1);
  });

  test("a different error, or a different line, counts on its own", () => {
    const failures = new SameFailures();
    failures.mark("a", failed("One."));
    failures.mark("a", failed("Two."));
    expect(textOf(failures.mark("a", failed("Three.")))).toBe("Three.");
    failures.mark("b", failed("One."));
    failures.mark("b", failed("One."));
    expect(textOf(failures.mark("a", failed("One.")))).toBe("One.");
    expect(textOf(failures.mark("b", failed("One.")))).toContain(SAME_FAILURE_NOTE);
  });

  test("a success is never noted and forgets nothing, and a result with no line is left alone", () => {
    const failures = new SameFailures();
    failures.mark("a", failed("No."));
    failures.mark("a", failed("No."));
    expect(textOf(failures.mark("a", worked("Fine.")))).toBe("Fine.");
    expect(textOf(failures.mark("a", failed("No.")))).toContain(SAME_FAILURE_NOTE);
    for (const _ of [1, 2, 3, 4]) {
      expect(textOf(failures.mark(undefined, failed("No.")))).toBe("No.");
    }
  });

  test("the error's first line is what is compared: the manual the first failure carries and a later one's hint do not tell them apart", () => {
    const failures = new SameFailures();
    failures.mark("a", failed("error missing_flag: needs --query.\n\nThe manual.\nMore."));
    failures.mark("a", failed("error missing_flag: needs --query.\nhint: Usage"));
    expect(textOf(failures.mark("a", failed("error missing_flag: needs --query.\nhint: Usage")))).toContain(SAME_FAILURE_NOTE);
  });

  test("only the start of a long error line is compared", () => {
    const failures = new SameFailures();
    const long = (tail: string) => failed(`${"x".repeat(300)}${tail}`);
    failures.mark("a", long("1"));
    failures.mark("a", long("2"));
    expect(textOf(failures.mark("a", long("3")))).toContain(SAME_FAILURE_NOTE);
  });
});
