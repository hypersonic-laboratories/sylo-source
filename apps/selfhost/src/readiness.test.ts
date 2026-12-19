import { describe, expect, it } from "vitest";
import { edgeReadiness, edgeWarnings } from "./readiness.ts";

describe("the edge's health at start", () => {
  it("is ready on 200 and still loading while nothing answers", () => {
    expect(edgeReadiness({ status: 200, body: "ok" })).toBe(true);
    expect(edgeReadiness(undefined)).toBe(false);
  });

  it.each([
    "session_keys_invalid",
    "backend_unconfigured",
    "standalone_environment_invalid",
    "server_key_invalid",
    "server_key_mismatch",
    "server_proof_unconfigured",
    "key_set_missing",
    "server_start_invalid",
    "unknown_environment",
  ])("stops the start on %s, naming it", (code) => {
    expect(edgeReadiness({ status: 503, body: code })).toBe(code);
  });

  it("names nothing but a code, and keeps waiting on any other answer", () => {
    expect(edgeReadiness({ status: 503, body: "Service Unavailable <html>" })).toBe(false);
    expect(edgeReadiness({ status: 500, body: "backend_unconfigured" })).toBe(false);
    expect(edgeReadiness({ status: 503, body: "a".repeat(80) })).toBe(false);
  });

  it("says a healthy edge's warnings in plain words and goes on, naming the person's variable and never its value", () => {
    expect(edgeWarnings("spend_day_unreadable")).toEqual([
      "Warning: SYLO_DAY_LIMIT_USD could not be read. The default of 20 dollars a day per account is in use. Use a plain number such as 5 or 12.50, or the exact word off for no ceiling.",
    ]);
    expect(edgeWarnings(" spend_day_unreadable , something_new")).toEqual([
      expect.stringContaining("SYLO_DAY_LIMIT_USD"),
      "Warning: the edge reports something_new.",
    ]);
    expect(edgeWarnings(null)).toEqual([]);
    expect(edgeWarnings("")).toEqual([]);
    expect(edgeWarnings("Not A Code <b>")).toEqual([]);
  });
});
