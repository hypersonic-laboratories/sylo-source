import { describe, expect, it } from "vitest";

import { sessionSearchAnswer } from "./searchFreshness";

describe("Code session search freshness", () => {
  it("waits for the same refreshed session list on a cold device instead of showing no matches", () => {
    expect(sessionSearchAnswer([], { checking: true })).toEqual({ status: "loading" });
    expect(sessionSearchAnswer(["Ate"], { checking: false })).toEqual({ status: "ready", rows: ["Ate"] });
  });

  it("keeps cached matches and offers a retry for a miss while offline", () => {
    expect(sessionSearchAnswer(["Ate"], { checking: true, unavailable: true })).toEqual({ status: "ready", rows: ["Ate"] });
    expect(sessionSearchAnswer([], { checking: false, unavailable: true })).toEqual({ status: "failed", why: "offline" });
  });

  it("reports a true miss after a successful list refresh", () => {
    expect(sessionSearchAnswer([], { checking: false })).toEqual({ status: "ready", rows: [] });
  });
});
