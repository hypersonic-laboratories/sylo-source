// The report sheet's payload: always about the person, every reason the spec lists and no other, and the note only when there is one. What
// goes on the wire is held by core/feedback/feedback.test.ts against the spec's own decoder.
import { personReasons as SPEC_REASONS } from "@sylo/protocol/api/routes";
import { describe, expect, it } from "vitest";
import { PERSON_NOTE_MAX, personReasons, personReport, REPORT_PERSON_WORDS, reportPersonProblem } from "./report";

// a made-up account id: b64u of 32 bytes
const ACCOUNT = `${"Q".repeat(42)}E`;

describe("a person's report", () => {
  it("is about the person, with the account, the reason and the trimmed note", () => {
    expect(personReport({ account: ACCOUNT, reason: "impersonation", note: "  Uses my name.  " })).toEqual({
      account: ACCOUNT,
      target: "person",
      reason: "impersonation",
      note: "Uses my name.",
    });
  });

  it("carries no note when none was written, and never evidence", () => {
    const report = personReport({ account: ACCOUNT, reason: "spam", note: " \n " });
    expect(report).toEqual({ account: ACCOUNT, target: "person", reason: "spam" });
    expect("evidence" in report).toBe(false);
  });

  it("offers every reason the spec lists, in its order, each with words", () => {
    const offered = personReasons();
    expect(offered.map((r) => r.id)).toEqual([...SPEC_REASONS]);
    for (const reason of offered) {
      expect(reason.title.length).toBeGreaterThan(0);
      expect(reason.line.length).toBeGreaterThan(0);
    }
  });

  it("keeps a note to what the backend takes", () => {
    expect(PERSON_NOTE_MAX).toBe(1000);
  });

  it("says what went wrong in the sheet's words", () => {
    expect(reportPersonProblem("network")).toBe(REPORT_PERSON_WORDS.offline());
    expect(reportPersonProblem("limited")).toBe(REPORT_PERSON_WORDS.limited());
    expect(reportPersonProblem("failed")).toBe(REPORT_PERSON_WORDS.failed());
  });
});
