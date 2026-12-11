// Undo on "Added to To Do" and Try again on a task's card are silent ops (capability `task_card_ops`): neither may write a chat message in the person's name, because
// that message would be read for its wording. This reads the sources of the two buttons and of the way they reach the connection: one that falls back to words fails here.
import { describe, expect, test } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the task card's two buttons send no words", () => {
  test("Try again reaches the connection through retryLive, never a message", () => {
    const card = read("./TaskCard.tsx");
    expect(card).toContain("retryLive(runId)");
    expect(card).not.toMatch(/sendLive|steerLive/);
    const live = read("./live-chat.ts");
    const retry = live.slice(live.indexOf("export function retryLive"), live.indexOf("The person is typing in the composer"));
    expect(retry).toContain("retryRun(runId)");
    expect(retry).not.toMatch(/\.send\(|\.steer\(|sendLive/);
  });

  test("Undo on the To Do capsule is liveTodos.remove, with no message about taking it off", () => {
    const receipts = read("./noted/use-receipts.ts");
    expect(receipts).toContain("liveTodos.remove(receipt.target)");
    expect(receipts).not.toMatch(/sendLive|off my To Do/);
  });
});
