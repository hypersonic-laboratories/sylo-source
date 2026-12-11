import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A wide table in a chat reply scrolls sideways under a finger, and a rightward swipe on it is the table's, not the message's reply (until it sits
// at its left edge). That is decided by the table's own pan (apps/app/src/fx/useSidewaysPan.ts), the way the document tables do it; nothing but a
// phone shows it, so this keeps the wiring from being dropped by a later edit.
const fx = (name: string) => readFileSync(fileURLToPath(new URL(`../../apps/app/src/fx/${name}`, import.meta.url)), "utf8");

describe("a reply's wide table on a phone", () => {
  it("is scrolled by the table's own pan inside the chat, and by the native scroller elsewhere", () => {
    const table = fx("StreamingText.tsx");
    expect(table).toMatch(/useSidewaysPan\(\)/);
    expect(table).toMatch(/<SwipeHold pan=\{grouped \? pan : null\}>/);
    expect(table).toMatch(/scrollEnabled=\{!grouped\}/);
    expect(table).toMatch(/<VirtualGestureDetector gesture=\{pan\}>/);
  });

  it("tells the reply and the sidebar to stand aside while a finger is on it", () => {
    const pan = fx("useSidewaysPan.ts");
    expect(pan).toMatch(/tableTouch\.set\(1\)/);
    // which way it can still go (scrolled off its start: a swipe to the right scrolls it back; room ahead: one to the left scrolls it on), both through the one helper
    expect(pan).toMatch(/tableHolds\(offset\.get\(\), farthest\.get\(\)\)/);
    expect(pan).toMatch(/tableSwipeIntent\(/);
    expect(pan).toMatch(/onFinalize/);
  });
});
