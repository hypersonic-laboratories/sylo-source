import { describe, expect, test } from "vitest";

import { REPORT_FAILED, REPORT_LIMITED, REPORT_OFFLINE, REPORT_SENDS_REPLY, replyReport, reportProblem, reportReasons } from "./report";

describe("replyReport", () => {
  test("names the reason and carries the reply's words, with the person's note trimmed", () => {
    const r = replyReport({ reason: "harmful", note: "  it told me how to…  ", reply: "Here is how." });
    expect(r).toEqual({ reason: "harmful", reply: "Here is how.", note: "it told me how to…" });
  });

  test("a report without a note carries none", () => {
    expect(replyReport({ reason: "inaccurate", note: "   ", reply: "Paris is in Spain." })).toEqual({ reason: "inaccurate", reply: "Paris is in Spain." });
  });

  test("offers the four reasons the backend knows", () => {
    expect(reportReasons().map((r) => r.id)).toEqual(["offensive", "harmful", "inaccurate", "other"]);
  });
});

describe("what the sheet says", () => {
  test("before Send: the reply's words go with the report", () => {
    expect(REPORT_SENDS_REPLY()).toMatch(/reply’s words/);
  });

  test("when a report didn't arrive, by why", () => {
    expect([reportProblem("network"), reportProblem("limited"), reportProblem("failed")]).toEqual([REPORT_OFFLINE(), REPORT_LIMITED(), REPORT_FAILED()]);
  });
});
