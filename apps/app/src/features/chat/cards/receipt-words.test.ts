// The receipts' vocabulary, held in one place: whatever a card or a step leaves in the thread, its mark and its words agree. A check or a lock is
// something that went through; a dash is nothing done (not now, ran out, stopped); a spinner is still going; the red mark is something that failed.
import { describe, expect, it } from "vitest";

import { liveReceipts } from "../approval/live";
import { confirmReceipts, confirmWhat } from "../confirm/words";
import { handoffReceipts } from "./browser/handoff-outcome";
import type { ReceiptSpec } from "./CardShell";
import { signInReceipts } from "./requests/sign-in-receipts";

const FAILURE = /couldn’t|didn’t|failed|moved on before|no longer|nothing was typed|may not have gone|may have gone/i;

function agree(label: string, receipts: Record<string, Pick<ReceiptSpec, "mark" | "text">>) {
  for (const [state, { mark, text }] of Object.entries(receipts)) {
    const at = `${label} ${state}`;
    // a spinner's words are the work going on; the rest are over
    if (mark === "working") expect(text, at).toMatch(/…$/);
    else expect(text, at).not.toMatch(/…$/);
    // a check or a lock never sits by a failure; the red mark always says what failed
    if (mark === "done" || mark === "lock") expect(text, at).not.toMatch(FAILURE);
    if (mark === "failed") expect(text, at).toMatch(FAILURE);
    // a dash is "nothing happened", never a failure
    if (mark === "neutral") expect(text, at).not.toMatch(/couldn’t|failed/i);
  }
}

describe("every receipt's mark and words", () => {
  it("agree on a sign-in's, for a password's field and a code's", () => {
    agree("sign-in password", signInReceipts({ site: "github.com", name: "Max", field: "password" }));
    agree("sign-in code", signInReceipts({ site: "github.com", name: "Max", field: "code" }));
  });

  it("agree on a confirm card's, where the work in flight is a spinner", () => {
    const receipts = confirmReceipts("Max", confirmWhat({ what: "routine" } as Parameters<typeof confirmWhat>[0]));
    agree("confirm", receipts);
    expect(receipts.allowing.mark).toBe("working");
    expect(receipts.declining.mark).toBe("working");
    expect(receipts.confirmed.mark).toBe("done");
  });

  it("agree on a hand-over's", () => {
    agree("hand-over", handoffReceipts("Max", undefined));
  });

  it("agree on an approval's, where a yes on its way is a spinner and one that did not go through is the red mark", () => {
    const receipts = liveReceipts("Max", "Nothing is sent.", 30, () => {});
    agree("approval", receipts);
    expect(receipts.approving.mark).toBe("working");
    expect(receipts.declining.mark).toBe("working");
    expect(receipts.failed.mark).toBe("failed");
    expect(receipts.interrupted.mark).toBe("failed");
  });
});
