import { describe, expect, it } from "vitest";

import { heldWait } from "../../fx/held-wait";
import {
  bustPose,
  DONE,
  glassHolds,
  NEEDS_YOU,
  OFFLINE,
  POSE_SWAP_MS,
  pillFollows,
  pillLine,
  pillPadV,
  pillSize,
  poseWait,
  READY,
  restLine,
  revealAt,
  revealRange,
  takesAtOnce,
  wordsUp,
} from "./name-pill";

describe("pillLine", () => {
  it("is the name alone at rest: Ready never shows as words", () => {
    expect(pillLine(READY())).toBeNull();
    expect(pillLine(" Ready ")).toBeNull();
    expect(pillLine("")).toBeNull();
  });

  it("opens for anything your Sylo is doing or wants you to know", () => {
    expect(pillLine("Searching the web…")).toBe("Searching the web…");
    expect(pillLine("Writing…")).toBe("Writing…");
    expect(pillLine("Done")).toBe("Done");
    expect(pillLine("Needs you")).toBe("Needs you");
    expect(pillLine("Offline")).toBe("Offline");
  });
});

describe("pillSize", () => {
  const pad = { h: 14, v: 7, maxW: 260 };
  const m = { nameW: 40, nameH: 18, lineW: 120, lineH: 16 };

  it("fits the name alone at rest", () => {
    expect(pillSize(m, false, pad)).toEqual({ width: 68, height: 32 });
  });

  it("fits the wider of the two lines and both heights while open", () => {
    expect(pillSize(m, true, pad)).toEqual({ width: 148, height: 48 });
    expect(pillSize({ ...m, lineW: 20 }, true, pad).width).toBe(68);
  });

  it("never grows past the cap", () => {
    expect(pillSize({ ...m, lineW: 400 }, true, pad).width).toBe(260);
  });
});

describe("the pill stretched to the round buttons' height (the bust hidden: one row with the circles)", () => {
  const m = { nameW: 40, nameH: 18, lineW: 120, lineH: 16 };
  const pad = { h: 14, v: 7, maxW: 260, minH: 44 };

  it("is exactly the buttons' height at rest, and the status line adds its own height under that", () => {
    expect(pillSize(m, false, pad)).toEqual({ width: 68, height: 44 });
    expect(pillSize(m, true, pad).height).toBe(44 + 16);
  });

  it("keeps the name on the glass's middle: the padding above and below is half what the name leaves of the height", () => {
    const v = pillPadV(m.nameH, pad);
    expect(v).toBe(13);
    expect(2 * v + m.nameH).toBe(pad.minH);
    // the status line hangs from the name's foot and the open glass ends the same padding below it
    expect(v + m.nameH + m.lineH + v).toBe(pillSize(m, true, pad).height);
  });

  it("never squeezes a name that is taller than the buttons leave: its own padding stays", () => {
    expect(pillPadV(40, pad)).toBe(7);
    expect(pillSize({ ...m, nameH: 40 }, false, pad).height).toBe(54);
  });

  it("is the name's own padding where no height is asked for (a bust above)", () => {
    expect(pillPadV(18, { v: 7 })).toBe(7);
    expect(pillPadV(18, { v: 7, minH: 0 })).toBe(7);
    expect(pillSize(m, false, { h: 14, v: 7, maxW: 260 })).toEqual({ width: 68, height: 32 });
  });
});

describe("glassHolds", () => {
  const big = { width: 148, height: 48 };
  const small = { width: 68, height: 32 };

  it("holds a smaller glass while one word swaps for another", () => {
    expect(glassHolds({ open: true, swapping: true, next: { width: 120, height: 48 }, now: big })).toBe(true);
    expect(glassHolds({ open: true, swapping: true, next: { width: 148, height: 40 }, now: big })).toBe(true);
  });

  it("lets a bigger or equal glass grow at once, for the word that rises in", () => {
    expect(glassHolds({ open: true, swapping: true, next: { width: 200, height: 48 }, now: big })).toBe(false);
    expect(glassHolds({ open: true, swapping: true, next: big, now: big })).toBe(false);
  });

  it("does not hold when no swap is under way", () => {
    expect(glassHolds({ open: true, swapping: false, next: small, now: big })).toBe(false);
  });

  it("never holds a closing pill: no status, no room for one, whatever swap was last under way", () => {
    expect(glassHolds({ open: false, swapping: true, next: small, now: big })).toBe(false);
    expect(glassHolds({ open: false, swapping: false, next: small, now: big })).toBe(false);
  });
});

describe("takesAtOnce: the pill's words change with the bust's pose", () => {
  it("takes work the moment it starts, from rest or from the beat after a turn", () => {
    expect(takesAtOnce(READY(), "Working on it…")).toBe(true);
    expect(takesAtOnce(DONE(), "Writing…")).toBe(true);
    expect(takesAtOnce(NEEDS_YOU(), "Searching the web…")).toBe(true);
    expect(takesAtOnce(OFFLINE(), "Working on it…")).toBe(true);
  });

  it("takes the end of work the moment it ends, as the bust puts its laptop down", () => {
    expect(takesAtOnce("Writing…", READY())).toBe(true);
    expect(takesAtOnce("Writing…", DONE())).toBe(true);
    expect(takesAtOnce("Searching the web…", NEEDS_YOU())).toBe(true);
    expect(takesAtOnce("Working on it…", OFFLINE())).toBe(true);
  });

  it("keeps the hold for every other change, so words never flicker", () => {
    expect(takesAtOnce("Working on it…", "Writing…")).toBe(false);
    expect(takesAtOnce(READY(), DONE())).toBe(false);
    expect(takesAtOnce(DONE(), READY())).toBe(false);
    expect(takesAtOnce(OFFLINE(), READY())).toBe(false);
    expect(takesAtOnce(OFFLINE(), DONE())).toBe(false);
  });

  it('takes "Needs you" the moment it comes or goes, as the hand goes up or down with it', () => {
    for (const rest of [READY(), DONE(), OFFLINE()]) {
      expect(takesAtOnce(rest, NEEDS_YOU())).toBe(true);
      expect(takesAtOnce(NEEDS_YOU(), rest)).toBe(true);
    }
  });
});

describe("a turn straight after another's Done or Ready", () => {
  it("shows its status with no wait, even a moment after the last change", () => {
    const since = 9_900;
    const now = 10_000;
    const wait = (shown: string, next: string) => heldWait({ shown, next, since, now, hold: 2000, atOnce: takesAtOnce });
    expect(wait(READY(), "Working on it…")).toBe(0);
    expect(wait(DONE(), "Working on it…")).toBe(0);
    expect(wait("Working on it…", "Writing…")).toBe(1900);
    expect(wait("Writing…", DONE())).toBe(0);
  });
});

describe("revealAt: the status words are drawn only inside their glass", () => {
  const pad = { h: 14, v: 7, maxW: 260 };
  const m = { nameW: 40, nameH: 18, lineW: 120, lineH: 16 };
  const closedH = pillSize(m, false, pad).height;
  const openH = pillSize(m, true, pad).height;
  const g = { closedH, lineH: m.lineH, padV: pad.v };
  // the words sit under the name: their foot is the name's row, its padding above, and their own height
  const wordsFoot = pad.v + m.nameH + m.lineH;

  it("shows nothing at the closed glass and everything at the open one", () => {
    expect(revealAt(closedH, g)).toBe(0);
    expect(revealAt(openH, g)).toBe(1);
    expect(revealAt(openH + 6, g)).toBe(1);
    expect(revealAt(closedH - 4, g)).toBe(0);
  });

  it("never shows a word below the glass's edge, at any height of the spring", () => {
    for (let h = closedH - 10; h <= openH + 10; h += 0.25) {
      if (revealAt(h, g) > 0) expect(h).toBeGreaterThanOrEqual(wordsFoot);
    }
  });

  it("rises with the glass and never falls while it grows", () => {
    let last = 0;
    for (let h = closedH; h <= openH; h += 0.25) {
      const o = revealAt(h, g);
      expect(o).toBeGreaterThanOrEqual(last);
      last = o;
    }
  });

  it("reads the same off a glass that is closing", () => {
    expect(revealAt(openH - 1, g)).toBeLessThan(1);
    expect(revealAt(closedH + 1, g)).toBe(0);
  });

  it("has a range that is the glass's last padding", () => {
    const r = revealRange(g);
    expect(r.to).toBe(openH);
    expect(r.to - r.from).toBe(pad.v);
  });
});

describe("bustPose: the bust takes the pose of the words once they are up", () => {
  it("works at its laptop for a pill at work, even while the presence is still at rest or thinking", () => {
    expect(bustPose("Working on it…", "idle", true)).toBe("working");
    expect(bustPose("Searching the web…", "working", true)).toBe("working");
    expect(bustPose("Writing…", "listening", true)).toBe("working");
  });

  it("stays at rest until the words are up in their glass, whatever the presence says", () => {
    expect(bustPose("Working on it…", "idle", false)).toBe("idle");
    expect(bustPose("Working on it…", "working", false)).toBe("idle");
    expect(bustPose(NEEDS_YOU(), "needsYou", false)).toBe("idle");
    expect(bustPose(NEEDS_YOU(), "guard", false)).toBe("idle");
  });

  it("leaves the pose to the presence when the pill is not at work, words up or not", () => {
    for (const up of [true, false]) {
      expect(bustPose(READY(), "idle", up)).toBeUndefined();
      expect(bustPose(DONE(), "working", up)).toBeUndefined();
      expect(bustPose(OFFLINE(), "offline", up)).toBeUndefined();
    }
  });

  it("never overrules a pose that is the truth over work: needs you, guard, offline, sealed, pleased", () => {
    for (const mood of ["needsYou", "guard", "offline", "sealed", "pleased"]) expect(bustPose("Working on it…", mood, true)).toBeUndefined();
  });

  it('has its hand up whenever the pill says "Needs you", for a guarded approval (hands folded in its own still) and a lagging mood too', () => {
    for (const mood of ["needsYou", "guard", "idle", "listening", "working", "pleased"]) expect(bustPose(NEEDS_YOU(), mood, true)).toBe("needsYou");
  });

  it("leaves offline and sealed their own pose, whatever the pill held last", () => {
    expect(bustPose(NEEDS_YOU(), "offline", true)).toBeUndefined();
    expect(bustPose(NEEDS_YOU(), "sealed", true)).toBeUndefined();
  });
});

describe("wordsUp: the words are up a little into their reveal, on the glass's own height", () => {
  const pad = { h: 14, v: 7, maxW: 260 };
  const m = { nameW: 40, nameH: 18, lineW: 120, lineH: 16 };
  const closedH = pillSize(m, false, pad).height;
  const openH = pillSize(m, true, pad).height;
  const g = { closedH, lineH: m.lineH, padV: pad.v };

  it("is false at the closed glass and true at the open one", () => {
    expect(wordsUp(closedH, g)).toBe(false);
    expect(wordsUp(openH, g)).toBe(true);
  });

  it("comes after the first of the words is drawn and well before they are all there, so the pose and the words are drawn together", () => {
    let at = -1;
    for (let h = closedH; h <= openH; h += 0.25) {
      if (wordsUp(h, g)) {
        at = h;
        break;
      }
    }
    expect(revealAt(at, g)).toBeGreaterThan(0);
    expect(revealAt(at, g)).toBeLessThan(0.5);
  });

  it("never turns back on while the glass grows, and is false again once it has closed", () => {
    let last = false;
    for (let h = closedH; h <= openH; h += 0.25) {
      const now = wordsUp(h, g);
      if (last) expect(now).toBe(true);
      last = now;
    }
    expect(wordsUp(closedH + 0.5, g)).toBe(false);
  });
});

describe("pillFollows: the pill reads the mood the bust is drawn from", () => {
  it("says Needs you only while something in the chat waits (a mood with nothing behind it is not a status)", () => {
    expect(pillFollows(READY(), "needsYou", "Working on it…")).toBe(NEEDS_YOU());
    expect(pillFollows(READY(), "guard", "Working on it…", true)).toBe(NEEDS_YOU());
    expect(pillFollows(READY(), "needsYou", "Working on it…", false)).toBe(READY());
    expect(pillFollows(READY(), "guard", "Working on it…", false)).toBe(READY());
  });

  it("says what the bust is doing when the screen's status has not caught up", () => {
    expect(pillFollows(READY(), "working", "Working on it…")).toBe("Working on it…");
    expect(pillFollows("", "working", "Searching the web…")).toBe("Searching the web…");
    expect(pillFollows(DONE(), "working", "Writing…")).toBe("Writing…");
    expect(pillFollows(READY(), "needsYou", "Working on it…")).toBe(NEEDS_YOU());
    expect(pillFollows("Writing…", "guard", "Writing…")).toBe(NEEDS_YOU());
  });

  it("keeps the screen's own words otherwise", () => {
    expect(pillFollows("Searching the web…", "working", "Writing…")).toBe("Searching the web…");
    expect(pillFollows(DONE(), "idle", "Writing…")).toBe(DONE());
    expect(pillFollows(READY(), "idle", "Writing…")).toBe(READY());
    expect(pillFollows(OFFLINE(), "offline", "Writing…")).toBe(OFFLINE());
  });
});

describe("poseWait: the bust changes pose as the words beside it swap", () => {
  it("waits for the new words to be half drawn when work ends in Done, when a send follows Done, or the pose changes under words", () => {
    expect(poseWait("working", "idle", true)).toBe(POSE_SWAP_MS);
    expect(poseWait("working", undefined, true)).toBe(POSE_SWAP_MS);
    expect(poseWait("working", "needsYou", true)).toBe(POSE_SWAP_MS);
    expect(poseWait("needsYou", "working", true)).toBe(POSE_SWAP_MS);
    // Done is no pose: the bust is at its own state, and the next work swaps the words Done for Working on it
    expect(poseWait(undefined, "working", true)).toBe(POSE_SWAP_MS);
  });

  it("does not wait to arrive from the rest the pill holds it in (the words' own glass holds that), when the words are gone, or for no change", () => {
    expect(poseWait("idle", "working", true)).toBe(0);
    expect(poseWait("idle", "needsYou", true)).toBe(0);
    expect(poseWait(undefined, "idle", true)).toBe(0);
    expect(poseWait("working", "idle", false)).toBe(0);
    expect(poseWait("working", "working", true)).toBe(0);
  });
});

describe("restLine: a home Sylo's state word at rest", () => {
  it("shows the home's state when idle, so the line falls back to it when work ends", () => {
    expect(restLine(READY(), "Online")).toBe("Online");
    expect(restLine("", "Asleep")).toBe("Asleep");
  });

  it("lets work and the other statuses take precedence", () => {
    for (const status of ["Working on it…", "Searching the web…", DONE(), NEEDS_YOU(), OFFLINE()]) expect(restLine(status, "Online")).toBe(status);
  });

  it("shows nothing at rest on a cloud Sylo, or on a home whose state is not told", () => {
    expect(restLine(READY(), undefined)).toBeNull();
    expect(restLine(READY(), " ")).toBeNull();
  });
});
