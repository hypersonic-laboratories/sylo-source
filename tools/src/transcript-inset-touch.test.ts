import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The chat's list keeps the composer's room under its last row as its bottom inset (the blank room under your latest message went with the
// plain chat log). On iOS, React Native's scroll view answers a touch in
// its inset with its own container, so a drag that started in that room scrolled nothing. The keyboard library the list is built on hands
// such a touch to the list when asked to; nothing but a phone shows it, so this keeps the asking from being dropped by a later edit.
const TRANSCRIPT = fileURLToPath(new URL("../../apps/app/src/features/chat/Transcript.tsx", import.meta.url));

describe("the chat's list on a phone", () => {
  it("takes a touch that lands in the room under its last row", () => {
    const source = readFileSync(TRANSCRIPT, "utf8");
    // the list is asked to take touches in its inset
    expect(source).toMatch(/\n\s+applyWorkaroundForContentInsetHitTestBug\n/);
  });
});
