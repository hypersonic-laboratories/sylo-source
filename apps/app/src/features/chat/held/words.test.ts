// What the line above the composer says of an action held under a pre-approval, from its words and its state.
import { describe, expect, it } from "vitest";
import type { HeldView } from "@/core/chat/store";
import { heldFrom, heldSaid, heldWords, secondsLeft } from "./words";

const NOW = Date.UTC(2026, 9, 23, 12, 0, 0);
const words = { kind: "send" as const, ask: "send a message", account: "ana@example.com", rows: [] };
const held = (members: Partial<HeldView>): HeldView => ({ heldId: "h-1", state: "holding", until: NOW + 17_000, words, connection: "c-1", ...members });

describe("the held line's words", () => {
  it("counts down what goes out from which account, then says it went out pre-approved", () => {
    expect(heldWords(held({}), NOW)).toBe("Sending email in 17 s");
    expect(heldFrom(held({}))).toBe("From ana@example.com");
    expect(heldSaid(held({}), NOW)).toBe("Sending email from ana@example.com in 17 s");
    expect(heldSaid(held({}), NOW + 17_000)).toBe("Sending email from ana@example.com now");
    expect(secondsLeft(held({}), NOW + 16_100)).toBe(1);
    expect(heldWords(held({ state: "sent", outcome: "done" }), NOW)).toBe("Pre-approved: sent");
    expect(heldSaid(held({ state: "sent", outcome: "done" }), NOW)).toBe("Pre-approved: sent from ana@example.com");
    expect(heldWords(held({ state: "sent", outcome: "failed" }), NOW)).toBe("Pre-approved, but it didn’t go through");
  });

  it("says nothing was sent once cancelled or stopped, and reads an action this device can't read without an account", () => {
    expect(heldWords(held({ state: "cancelled" }), NOW)).toBe("Cancelled: nothing was sent");
    expect(heldWords(held({ state: "stopped" }), NOW)).toBe("Stopped: nothing was sent");
    expect(heldWords(held({ words: undefined }), NOW)).toBe("Acting in 17 s");
    expect(heldFrom(held({ words: undefined }))).toBeUndefined();
  });
});
