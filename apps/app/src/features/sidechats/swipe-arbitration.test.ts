import { describe, expect, it } from "vitest";

import {
  panLock,
  REPLY_PAN,
  REVEAL_PAN,
  replyMay,
  revealTravel,
  SIDEBAR_PAN,
  sidebarMove,
  swipeOwner,
  tableOwnsSwipe,
  tableSwipeIntent,
} from "./swipe-arbitration";

describe("who takes a sideways swipe on the chat", () => {
  it("a swipe that starts on a message bubble replies", () => {
    expect(swipeOwner("bubble", 60, 2)).toBe("reply");
    expect(swipeOwner("bubble", 30, -6)).toBe("reply");
  });

  it("a swipe that starts anywhere else (the header, the room beside a bubble, the empty state) opens the sidebar", () => {
    expect(swipeOwner("elsewhere", 60, 2)).toBe("sidebar");
    expect(swipeOwner("elsewhere", 30, -6)).toBe("sidebar");
  });

  it("a bubble with nothing to quote yet leaves the swipe to the sidebar", () => {
    expect(swipeOwner("bubble", 60, 2, false)).toBe("sidebar");
  });

  it("neither takes a swipe that is mostly vertical: the transcript scrolls", () => {
    expect(swipeOwner("bubble", 12, 60)).toBe("scroll");
    expect(swipeOwner("elsewhere", 12, 60)).toBe("scroll");
    expect(swipeOwner("elsewhere", 20, -40)).toBe("scroll");
  });

  it("neither takes a swipe to the left, or one that has not gone far enough", () => {
    expect(swipeOwner("bubble", -60, 0)).toBe("none");
    expect(swipeOwner("elsewhere", -60, 0)).toBe("none");
    expect(swipeOwner("elsewhere", 10, 2)).toBe("none");
  });

  it("the reply takes hold before the sidebar does, so the sidebar never steals a bubble's swipe", () => {
    expect(REPLY_PAN.activateX).toBeLessThan(SIDEBAR_PAN.activateX);
    // a bubble swipe long enough to open the sidebar is still the reply's
    expect(swipeOwner("bubble", SIDEBAR_PAN.activateX + 100, 0)).toBe("reply");
  });

  it("the sidebar gives way to a scroll no later than the reply does", () => {
    expect(SIDEBAR_PAN.failY).toBeLessThanOrEqual(REPLY_PAN.failY);
  });
});

describe("a table that can still scroll back keeps a sideways swipe", () => {
  it("owns it only when a finger is on the table and the table is scrolled off its start", () => {
    expect(tableOwnsSwipe(1, 1)).toBe(true);
    expect(tableOwnsSwipe(1, 0)).toBe(false); // at its left edge: the reply's or the sidebar's as ever
    expect(tableOwnsSwipe(0, 1)).toBe(false); // a swipe elsewhere, while some table is scrolled
    expect(tableOwnsSwipe(0, 0)).toBe(false);
  });
});

describe("whose a swipe is that starts on a sideways-scrolling table", () => {
  // columns scrolled 0..300: dx is the finger's travel (negative = left), dy down
  it("waits until the finger has moved enough to tell", () => {
    expect(tableSwipeIntent(-3, 2, 0, 300)).toBe("wait");
  });

  it("is the table's when level and the table has room that way, at any speed or length", () => {
    expect(tableSwipeIntent(-8, 0, 0, 300)).toBe("scroll");
    expect(tableSwipeIntent(-300, 4, 100, 300)).toBe("scroll");
    expect(tableSwipeIntent(120, -3, 100, 300)).toBe("scroll");
  });

  it("is still the table's up to 35 degrees off level, both ways", () => {
    const d = (deg: number) => [Math.cos((deg * Math.PI) / 180) * 50, Math.sin((deg * Math.PI) / 180) * 50] as const;
    for (const deg of [15, 30, 34]) {
      const [x, y] = d(deg);
      expect(tableSwipeIntent(-x, y, 100, 300)).toBe("scroll");
      expect(tableSwipeIntent(-x, -y, 100, 300)).toBe("scroll");
      expect(tableSwipeIntent(x, -y, 100, 300)).toBe("scroll");
    }
  });

  it("is the chat's when steeper than that", () => {
    expect(tableSwipeIntent(-30, 50, 100, 300)).toBe("chat");
    expect(tableSwipeIntent(2, -40, 0, 300)).toBe("chat");
  });

  it("hands a level swipe back when the table has no room that way: the reply's or the sidebar's", () => {
    expect(tableSwipeIntent(60, 3, 0, 300)).toBe("edge"); // right, at its left edge
    expect(tableSwipeIntent(-60, 3, 300, 300)).toBe("edge"); // left, at its far end
  });
});

describe("the order of the two swipes holds whatever the JS thread is doing", () => {
  const FRAME = 16;
  /**
   * A finger lands at x = 0 and goes right `pxPerFrame` a frame (dy = `dy`). The touch report (the bubble's touch start, then the chat's root)
   * reaches JS `lateMs` after the finger lands, and says a bubble has it when `onBubble`. Both pans run on the UI thread, a move per frame, and
   * ask the same two decisions the screens read; the first to take hold keeps the touch. `oldSidebar` is the sidebar's pan before it waited for
   * the report (it took hold at 24 pt on its own), to show the test can come out the other way.
   */
  function whoTakesHold(opts: { lateMs: number; onBubble: boolean; pxPerFrame?: number; dy?: number; oldSidebar?: boolean }) {
    const { lateMs, pxPerFrame = 8, dy = 0, oldSidebar = false } = opts;
    // the finger goes 200 pt and rests there; the pans keep being asked until the report is in and they have decided (or two seconds)
    for (let t = FRAME; t <= 2000; t += FRAME) {
      const dx = Math.min((t / FRAME) * pxPerFrame, 200);
      const reported = t >= lateMs;
      const bubble = reported && opts.onBubble ? 1 : 0;
      if (replyMay(bubble, dx, dy)) return "reply";
      const move = oldSidebar
        ? dx >= SIDEBAR_PAN.activateX && Math.abs(dy) < SIDEBAR_PAN.failY
          ? "take"
          : "wait"
        : sidebarMove(reported ? 1 : 0, bubble, dx, dy);
      if (move === "take") return "sidebar";
      if (move === "yield") return "reply";
    }
    return "none";
  }

  it("a quick swipe on a bubble replies at every delay, up to a second of stall", () => {
    for (const lateMs of [0, 16, 50, 63, 100, 250, 1000]) expect(whoTakesHold({ lateMs, onBubble: true }), `${lateMs} ms late`).toBe("reply");
    // a faster finger, and one that drifts up a little
    for (const lateMs of [50, 100]) expect(whoTakesHold({ lateMs, onBubble: true, pxPerFrame: 30, dy: -6 })).toBe("reply");
  });

  it("it would open the sidebar on a stalled thread if the sidebar did not wait for the report", () => {
    expect(whoTakesHold({ lateMs: 100, onBubble: true, oldSidebar: true })).toBe("sidebar");
    expect(whoTakesHold({ lateMs: 0, onBubble: true, oldSidebar: true })).toBe("reply");
  });

  it("a swipe that starts beside a bubble opens the sidebar, once the report is in, however late", () => {
    for (const lateMs of [0, 50, 100, 1000]) expect(whoTakesHold({ lateMs, onBubble: false }), `${lateMs} ms late`).toBe("sidebar");
  });

  it("the sidebar does not take hold at all before the report, wherever the finger has got to", () => {
    expect(sidebarMove(0, 0, 300, 0)).toBe("wait");
    expect(sidebarMove(0, 1, 300, 0)).toBe("wait");
    expect(sidebarMove(1, 0, 300, 0)).toBe("take");
  });

  it("the sidebar gives way for a bubble, and still not for a mostly vertical or short move", () => {
    expect(sidebarMove(1, 1, 30, 0)).toBe("yield");
    expect(sidebarMove(1, 0, 23, 0)).toBe("wait");
    expect(sidebarMove(1, 0, 40, SIDEBAR_PAN.failY)).toBe("wait");
  });

  it("the reply takes hold only for a bubble, at 10 pt, short of the vertical give-way", () => {
    expect(replyMay(0, 60, 0)).toBe(false);
    expect(replyMay(1, REPLY_PAN.activateX - 1, 0)).toBe(false);
    expect(replyMay(1, REPLY_PAN.activateX, REPLY_PAN.failY - 1)).toBe(true);
    expect(replyMay(1, 60, REPLY_PAN.failY)).toBe(false);
  });
});

describe("the list's one sideways pan decides by direction lock: the first 10 pt sideways say which swipe it is", () => {
  it("is the times' swipe 10 pt to the left, from a bubble or from the room beside it", () => {
    expect(panLock(1, -REVEAL_PAN.activateX, 0)).toBe("reveal");
    expect(panLock(0, -REVEAL_PAN.activateX, 0)).toBe("reveal");
    expect(panLock(1, -9, 0)).toBe("wait");
  });

  it("waits for the JS touch report before the times", () => {
    expect(panLock(0, -12, 0, 0)).toBe("wait");
    expect(panLock(1, -12, 0, 0)).toBe("wait");
    expect(panLock(1, -12, 0, 1)).toBe("reveal");
  });

  it("is the reply 10 pt to the right from a bubble, and is passed on (never left undecided) from the room beside one once the report says so", () => {
    expect(panLock(1, REPLY_PAN.activateX, 0)).toBe("reply");
    expect(panLock(1, 12, 0, 1)).toBe("reply");
    expect(panLock(0, REPLY_PAN.activateX, 0)).toBe("pass");
    expect(panLock(0, 12, 0, 1)).toBe("pass");
    // until the report for this finger has arrived the bubble may not have spoken yet
    expect(panLock(0, 12, 0, 0)).toBe("wait");
    expect(panLock(1, 9, 0)).toBe("wait");
  });

  it("is the vertical scroll's at the give-way, alone", () => {
    expect(panLock(1, 0, 14)).toBe("scroll");
  });

  it("is the scroll's when the finger goes up or down first, whichever way it then drifts", () => {
    expect(panLock(1, 3, REPLY_PAN.failY)).toBe("scroll");
    expect(panLock(1, -3, -REPLY_PAN.failY)).toBe("scroll");
    expect(panLock(0, -4, 20)).toBe("scroll");
    // a vertical start that has not gone 14 pt yet is still deciding
    expect(panLock(1, -2, 13)).toBe("wait");
  });

  it("is the first line crossed that decides: a slightly slanted swipe sideways is still the swipe, a steep one the scroll", () => {
    expect(panLock(1, -10, 13)).toBe("reveal");
    expect(panLock(1, 10, 13)).toBe("reply");
    expect(panLock(1, -10, 14)).toBe("scroll");
    expect(panLock(1, 10, -14)).toBe("scroll");
  });

  it("never decides both: no finger position is the reply and the times at once", () => {
    for (let dx = -40; dx <= 40; dx += 1) {
      for (let dy = -30; dy <= 30; dy += 1) {
        const r = panLock(1, dx, dy);
        if (r === "reply" || r === "pass") expect(dx).toBeGreaterThan(0);
        if (r === "reveal") expect(dx).toBeLessThan(0);
        if (Math.abs(dy) >= REPLY_PAN.failY) expect(r).toBe("scroll");
      }
    }
  });
});

describe("how far the rows go for the times", () => {
  it("follows the finger 1:1 to where the times are fully out, then resists to the farthest", () => {
    expect(revealTravel(-5)).toBe(0);
    expect(revealTravel(30)).toBe(30);
    expect(revealTravel(REVEAL_PAN.at)).toBe(REVEAL_PAN.at);
    expect(revealTravel(REVEAL_PAN.at + 20)).toBeGreaterThan(REVEAL_PAN.at);
    expect(revealTravel(REVEAL_PAN.at + 20)).toBeLessThan(REVEAL_PAN.at + 20);
    expect(revealTravel(5000)).toBeLessThanOrEqual(REVEAL_PAN.max);
    expect(revealTravel(5000)).toBeGreaterThan(REVEAL_PAN.max - 1);
  });
});
