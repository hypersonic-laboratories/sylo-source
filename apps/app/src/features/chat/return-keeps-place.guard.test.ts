import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";
import { followMove } from "./follow";

// Pinned is the reader's intent: left by their input, regained by reaching the end, a send or the jump-to-latest press. Returning to the app, a reconnect, a sync or
// rows arriving never change it, and never move a list that is away (the rig's S4: the page hidden, 50 messages arrive, the page shown). Both twins send the app coming
// back to the same place as every other end mover, `endMoved`, which asks the pin and follows only a list that is pinned.
describe("coming back to the app does not move a list that is away", () => {
  it("follows nothing for any kind of change when the reader is away", () => {
    for (const live of [true, false]) {
      for (const newRow of [true, false]) {
        for (const atEnd of [true, false]) {
          expect(followMove({ away: true, dragging: false, live, gap: 3000, newRow, atEnd })).toBe("none");
        }
      }
    }
  });

  it("follows the end when the reader is pinned (the move this guard keeps for the pinned list)", () => {
    expect(followMove({ away: false, dragging: false, live: true, gap: 3000, newRow: true, atEnd: true })).not.toBe("none");
  });

  it("the web twin's app-active handler goes through endMoved, which reads the pin, and the frame it asks for reads the pin again", () => {
    const src = readFileSync(new URL("./Transcript.web.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/if \(s === "active"\) requestAnimationFrame\(\(\) => endMoved\(\{ grew: false, newRow: true, atEnd: true, forceLive: true \}\)\);/);
    expect(src).toMatch(/const away = awayRef\.current;[\s\S]{0,200}followMove\(\{\s*away,/);
    expect(src).toMatch(
      /requestAnimationFrame\(\(\) => \{\s*const l = list\(\);\s*if \(!l \|\| awayRef\.current \|\| hand\.current\) return;[\s\S]*?l\.scrollToEnd/,
    );
    // the quiet-list carry to the end is for a pinned list only
    expect(src).toMatch(/if \(!awayRef\.current\) l\.scrollToEnd\(\{ animated: false \}\);/);
  });

  it("the phone's app-active handler goes through endMoved, which reads the pin on the UI thread", () => {
    const src = readFileSync(new URL("./Transcript.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/if \(s === "active"\) settledAtEnd\(\);/);
    expect(src).toMatch(
      /const settledAtEnd = \(\) => requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => endMoved\(\{[^}]*forceLive: true \}\)\)\);/,
    );
    expect(src).toMatch(/const away = taken\(\);[\s\S]{0,200}followMove\(\{\s*away,/);
  });
});
