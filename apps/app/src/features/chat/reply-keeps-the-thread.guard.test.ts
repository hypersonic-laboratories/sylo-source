import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";
import { followTarget, keyboardRoom } from "./keyboard-room";

// A swipe to reply on the bottom-most message makes the composer grow (the quote over its field) and takes the keyboard up. The thread above rides both and goes
// nowhere else: on the emulator (scripts/history-stress/android-reply.sh, the history chat and Remote's sessions) its offset only grows, by the room the composer and
// the keyboard take, with no step back and no overshoot. These keep that: the ride is relative to where the list stood, replying itself scrolls nothing, and the
// composer's growth reaches the list only through the one mover that reads the pin.
describe("a reply on the bottom-most message moves the thread only by the room it takes", () => {
  it("a ride never takes a pinned list above where it stood while the keyboard comes up, nor below it while it goes down", () => {
    const start = { y: 25_000, room: keyboardRoom(0, 40, 0) };
    let at = start.y;
    for (let frame = 1; frame <= 20; frame += 1) {
      const progress = frame / 20;
      const to = followTarget(start, keyboardRoom(826 * progress, 40, progress));
      expect(to).toBeGreaterThanOrEqual(at);
      at = to;
    }
    expect(at).toBeCloseTo(start.y + keyboardRoom(826, 40, 1), 5);
    const down = { y: at, room: keyboardRoom(826, 40, 1) };
    let low = down.y;
    for (let frame = 1; frame <= 20; frame += 1) {
      const progress = 1 - frame / 20;
      const to = followTarget(down, keyboardRoom(826 * progress, 40, progress));
      expect(to).toBeLessThanOrEqual(low);
      low = to;
    }
  });

  it("replying itself scrolls nothing: it stages the quote and asks the composer for focus", () => {
    const src = readFileSync(new URL("./MessageMenu.tsx", import.meta.url), "utf8");
    const reply = src.match(/export function replyTo\([\s\S]*?\n\}/)?.[0] ?? "";
    expect(reply).not.toBe("");
    expect(reply).not.toMatch(/scroll/i);
    expect(reply).toMatch(/setReference\(/);
  });

  it("the composer growing under a pinned list reaches it through endMoved, which reads the pin", () => {
    const src = readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/if \(grew && hasRows && !sendWin\.current\) settledAtEnd\(\);/);
    expect(src).toMatch(/const settledAtEnd = \(\) => requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => endMoved\(/);
  });
});
