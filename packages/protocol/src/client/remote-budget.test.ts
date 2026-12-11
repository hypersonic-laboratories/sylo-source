// The chain of waits of a Remote request (remote-budget.ts): each hop gives up after the one below it, so every give-up is an answer.
import { describe, expect, it } from "vitest";

import { callBudgetMs } from "../host/ops.ts";
import { REMOTE_ASK_WAIT_MS, REMOTE_CALL_MS, REMOTE_LINE_WAIT_MS, REMOTE_TRANSIENT_CODES } from "./remote-budget.ts";

// the ops a device's frame becomes (apps/edge/src/remote.ts), on the person's own turn
const OPS = [
  "code_sessions",
  "code_session_read",
  "code_events",
  "code_session_send",
  "code_session_type",
  "code_send",
  "code_file_read",
  "code_models",
  "code_folders",
  "code_session_follow",
];

describe("the waits of a Remote request", () => {
  it("are nested: the device waits longer than your Sylo waits for the line and the computer together", () => {
    expect(REMOTE_ASK_WAIT_MS).toBeGreaterThan(REMOTE_LINE_WAIT_MS + REMOTE_CALL_MS);
  });
  it("give your Sylo less time with a call that went out than the computer has for it, so what ends first is your Sylo's `budget`, never silence", () => {
    for (const op of OPS) {
      const budget = callBudgetMs(op, "turn");
      expect(budget, op).toBeDefined();
      expect(REMOTE_CALL_MS, op).toBeLessThan(budget as number);
    }
  });
  it("count `busy` and `budget` among the misses a device does not say at once", () => {
    for (const code of ["busy", "budget", "no_answer", "failed"]) {
      expect(REMOTE_TRANSIENT_CODES.has(code)).toBe(true);
    }
    for (const code of ["offline", "not_found", "outside_folders", "folder_access", "unsupported"]) {
      expect(REMOTE_TRANSIENT_CODES.has(code)).toBe(false);
    }
  });
});
