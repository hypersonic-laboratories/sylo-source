// The words of an approved action as the outcome sweep reads them: the kind phrase apart as a title, the result from the card's values alone.
import type { ApprovedAction } from "@sylo/cli/approval";
import { describe, expect, it } from "vitest";
import { actionOutcome } from "./outcome-words.ts";

const send: ApprovedAction = {
  kind: "send",
  connection: "conn-1",
  run: "turn-1",
  members: { to: ["ana@example.com", "bo@example.com"], subject: "Lunch on Friday", text: "BODY-CANARY the whole message" },
};

describe("an approved action's words for the outcome sweep", () => {
  it("keeps the kind phrase as the title and the values the card showed as the result, never the body", () => {
    const outcome = actionOutcome(send, "UTC");
    expect(outcome?.title).toMatch(/^sending an email/);
    expect(outcome?.text).toContain("To: ");
    expect(outcome?.text).toContain("What: Lunch on Friday.");
    expect(outcome?.text).not.toContain("BODY-CANARY");
  });

  it("holds no fixed phrase of ours in the result for a sentence to borrow as its quote: nothing of the title, nor 'approved' or 'went through'", () => {
    const text = actionOutcome(send, "UTC")?.text ?? "";
    expect(text).not.toMatch(/sending an email|approved|went through/i);
  });
});
