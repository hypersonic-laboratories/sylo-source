// A run that was in a payment request keeps no picture of its page: the last page can show the card's number and code (the pay run).
import { beforeEach, describe, expect, it } from "vitest";

import { payPlacer } from "../chat/browser/live/pays";
import { isPayRun, markPayRun, resetPayRuns } from "./pay-runs";
import { useTaskStills } from "./taskStills";
import { useTaskThumbs } from "./taskThumbs";

const still = { uri: "data:image/jpeg;base64,AA", host: "shop.example.com", at: 10, w: 800, h: 1200 };
const meta = { at: 10, w: 128, h: 256 };

describe("the pictures of a run that was in a payment request", () => {
  beforeEach(() => {
    useTaskStills.getState().reset();
    useTaskThumbs.getState().reset();
    resetPayRuns();
  });

  it("are never held once the run is marked, and an ordinary run's still is", () => {
    markPayRun("pay-run");
    useTaskStills.getState().set("pay-run", still);
    useTaskThumbs.getState().set("pay-run", "data:image/jpeg;base64,AA", meta);
    expect(useTaskStills.getState().answers["pay-run"]).toBeUndefined();
    expect(useTaskThumbs.getState().thumbs["pay-run"]).toBeUndefined();
    useTaskStills.getState().set("plain-run", still);
    useTaskThumbs.getState().set("plain-run", "data:image/jpeg;base64,AA", meta);
    expect(useTaskStills.getState().answers["plain-run"]).toBeDefined();
    expect(useTaskThumbs.getState().thumbs["plain-run"]).toBeDefined();
  });

  it("go when the request is first heard: what was held of the run is dropped", () => {
    useTaskStills.getState().set("pay-run", still);
    useTaskThumbs.getState().set("pay-run", "data:image/jpeg;base64,AA", meta);
    const card = { requestId: "pay-1", runId: "pay-run", cards: [] } as never;
    payPlacer().place([card], [], {});
    expect(isPayRun("pay-run")).toBe(true);
    expect(useTaskStills.getState().answers["pay-run"]).toBeUndefined();
    expect(useTaskThumbs.getState().thumbs["pay-run"]).toBeUndefined();
  });

  it("are forgotten with the chat", () => {
    markPayRun("pay-run");
    useTaskStills.getState().reset();
    expect(isPayRun("pay-run")).toBe(false);
  });
});
