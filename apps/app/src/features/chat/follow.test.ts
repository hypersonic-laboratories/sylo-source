import { describe, expect, it } from "vitest";

import {
  AIM_AGREE,
  AIM_MAX_FRAMES,
  AT_END,
  aimSettled,
  arrivedBelow,
  awayAtRest,
  endGap,
  followMove,
  freshBelow,
  GROW_CUT_PT,
  growMove,
  jumpShown,
  LIVE_TAIL_MS,
  newLastRow,
  PIN_SLOP,
  REVEAL_MAX_VIEWPORTS,
  revealEase,
  revealed,
  revealOffset,
} from "./follow";

const pinned = { away: false, dragging: false, live: true, gap: 40, newRow: false, atEnd: true };

describe("endGap", () => {
  it("is how far the end sits below what shows", () => {
    expect(endGap({ contentLength: 2000, scrollLength: 800, scroll: 1000 })).toBe(200);
  });

  it("is never below zero (a list shorter than its window, an overscroll)", () => {
    expect(endGap({ contentLength: 500, scrollLength: 800, scroll: 0 })).toBe(0);
    expect(endGap({ contentLength: 2000, scrollLength: 800, scroll: 1300 })).toBe(0);
  });
});

describe("pinned or away", () => {
  it("is pinned when a drag comes to rest within the slop, away past it", () => {
    expect(awayAtRest(0)).toBe(false);
    expect(awayAtRest(PIN_SLOP)).toBe(false);
    expect(awayAtRest(PIN_SLOP + 1)).toBe(true);
  });
});

describe("followMove", () => {
  it("follows a live reply that grew past the bottom, in the same frame", () => {
    expect(followMove(pinned)).toBe("instant");
  });

  it("follows a long chunk too: a gap far past the slop is still followed while pinned", () => {
    expect(followMove({ ...pinned, gap: 900 })).toBe("instant");
  });

  it("glides a new row up once, yours or Sylo's, live or not", () => {
    expect(followMove({ ...pinned, newRow: true })).toBe("glide");
    expect(followMove({ ...pinned, newRow: true, live: false })).toBe("glide");
  });

  it("never moves under you: away, or a finger on the list", () => {
    expect(followMove({ ...pinned, away: true })).toBe("none");
    expect(followMove({ ...pinned, dragging: true })).toBe("none");
    expect(followMove({ ...pinned, away: true, newRow: true })).toBe("none");
  });

  it("follows the last row growing, leaves a row above growing with nothing live to its own rules, and does nothing when the end shows", () => {
    expect(followMove({ ...pinned, live: false, atEnd: false })).toBe("none");
    expect(followMove({ ...pinned, live: false })).toBe("instant");
    expect(followMove({ ...pinned, gap: AT_END })).toBe("none");
  });

  it("keeps following a beat after the stream ends, but only a beat", () => {
    expect(LIVE_TAIL_MS).toBeGreaterThan(250);
    expect(LIVE_TAIL_MS).toBeLessThanOrEqual(1000);
  });
});

describe("jumpShown", () => {
  const base = { gap: 500, away: true, live: true, hasRows: true };

  it("shows when you've scrolled away from the end", () => {
    expect(jumpShown(base)).toBe(true);
  });

  it("shows when the end grew out of view with nothing to follow it (a card, a ledger you opened)", () => {
    expect(jumpShown({ ...base, away: false, live: false })).toBe(true);
  });

  it("stays away while pinned to a live reply, near the end, or with no rows", () => {
    expect(jumpShown({ ...base, away: false })).toBe(false);
    expect(jumpShown({ ...base, gap: PIN_SLOP })).toBe(false);
    expect(jumpShown({ ...base, hasRows: false })).toBe(false);
  });
});

describe("jumpShown at rest", () => {
  // the task detail (Remote), a side chat and the main chat share one Transcript: a list at rest at its end shows no circle over its last row, whether the thread is live,
  // a finished task, or the reader's "away" flag is stale (the circle's band sits over the bottom 14 pt of the last row's resting slot, so it must not stand there)
  it("never shows within the pin's reach of the end, for every live and away state", () => {
    for (const gap of [0, 0.5, AT_END, 40, PIN_SLOP]) {
      for (const away of [true, false]) {
        for (const live of [true, false]) {
          expect(jumpShown({ gap, away, live, hasRows: true }), `gap ${gap} away ${away} live ${live}`).toBe(false);
        }
      }
    }
  });

  it("shows for a finished task the moment its end is out of the pin's reach", () => {
    expect(jumpShown({ gap: PIN_SLOP + 1, away: false, live: false, hasRows: true })).toBe(true);
  });
});

describe("freshBelow", () => {
  it("marks the circle when the end grows while you're away, and keeps it until you're back", () => {
    expect(freshBelow({ fresh: false, away: true, grew: true })).toBe(true);
    expect(freshBelow({ fresh: true, away: true, grew: false })).toBe(true);
    expect(freshBelow({ fresh: true, away: false, grew: false })).toBe(false);
    expect(freshBelow({ fresh: false, away: false, grew: true })).toBe(false);
  });
});

describe("aimSettled: a send aims at the end until two measures agree, by what is measured and not by a clock", () => {
  const frame = (r: { agreed: number }, content: number, gap: number, n: number) => aimSettled({ last: content, content, gap, agreed: r.agreed, frame: n });
  it("is not done on the first measure, nor while the content still changes or the list is short of the end", () => {
    expect(aimSettled({ last: Number.NaN, content: 5000, gap: 0, agreed: 0, frame: 0 }).agreed).toBe(0);
    expect(aimSettled({ last: 5000, content: 5040, gap: 0, agreed: 1, frame: 3 }).agreed).toBe(0);
    expect(aimSettled({ last: 5000, content: 5000, gap: 40, agreed: 1, frame: 3 }).agreed).toBe(0);
  });
  it("is done when the same content is read AIM_AGREE times in a row with the list at its end", () => {
    let r = { agreed: 0 };
    for (let n = 1; n < AIM_AGREE; n++) {
      r = frame(r, 5000, AT_END, n);
      expect(r.agreed).toBe(n);
    }
    expect(frame(r, 5000, 0, AIM_AGREE).agreed).toBe(-1);
  });
  it("gives up at the bound (a thread whose content never stops changing is the follower's)", () => {
    expect(aimSettled({ last: 1, content: 2, gap: 100, agreed: 0, frame: AIM_MAX_FRAMES }).agreed).toBe(-1);
  });
});

describe("a tap on the composer (the keyboard settling under the list: `settledAtEnd`)", () => {
  // what the settle asks: a new row at the end, live, from wherever the list stands. A reader who is away from the end has the place the list stands at: the keyboard
  // rising takes room from the bottom, never the place of the rows above it
  const settle = { dragging: false, live: true, newRow: true, atEnd: true };
  it("never moves a list the reader is away from, at any distance from its end", () => {
    for (const gap of [PIN_SLOP + 1, 300, 2400, 80000]) expect(followMove({ ...settle, away: true, gap })).toBe("none");
  });
  it("leaves a list that already shows its end where it is, and brings a pinned one near it down to it", () => {
    expect(followMove({ ...settle, away: false, gap: 0 })).toBe("none");
    expect(followMove({ ...settle, away: false, gap: AT_END })).toBe("none");
    expect(followMove({ ...settle, away: false, gap: 40 })).toBe("glide");
  });
  it("leaves a list under the reader's finger", () => {
    expect(followMove({ ...settle, away: false, dragging: true, gap: 40 })).toBe("none");
  });
});

describe("the reveal of a new row at the end", () => {
  it("eases from 0 to 1, never backwards, and never overshoots", () => {
    expect(revealEase(0)).toBe(0);
    expect(revealEase(1)).toBe(1);
    let last = 0;
    for (let i = 1; i <= 100; i++) {
      const v = revealEase(i / 100);
      expect(v).toBeGreaterThanOrEqual(last);
      expect(v).toBeLessThanOrEqual(1);
      last = v;
    }
    // slow start, fast middle, slow end (the default ease)
    expect(revealEase(0.2)).toBeLessThan(0.2);
    expect(revealEase(0.5)).toBeGreaterThan(0.5);
  });
  it("animates a gap within reach of the viewport, cuts a farther one, and cuts under reduced motion", () => {
    expect(revealed({ gap: 60, viewport: 700, reduced: false })).toBe(true);
    expect(revealed({ gap: 700 * REVEAL_MAX_VIEWPORTS + 1, viewport: 700, reduced: false })).toBe(false);
    expect(revealed({ gap: 60, viewport: 700, reduced: true })).toBe(false);
    expect(revealed({ gap: AT_END, viewport: 700, reduced: false })).toBe(false);
  });
});

describe("an arrival below the shown end", () => {
  const base = { first: true, away: false, placed: true, top: 1000, shownBottom: 900 };
  it("counts for the end of a followed list even with the dots after it", () => {
    expect(arrivedBelow(base)).toBe(true);
    expect(arrivedBelow({ ...base, top: 900 - PIN_SLOP })).toBe(true);
  });
  it("does not for a row seen before, a reader who is away, a list not placed, or a row well inside the view", () => {
    expect(arrivedBelow({ ...base, first: false })).toBe(false);
    expect(arrivedBelow({ ...base, away: true })).toBe(false);
    expect(arrivedBelow({ ...base, placed: false })).toBe(false);
    expect(arrivedBelow({ ...base, top: 900 - PIN_SLOP - 1 })).toBe(false);
  });
});

describe("a send's reveal of the sent bubble and the typing dots is one eased move", () => {
  // 60 fps: the sent bubble puts the end 132 px away at frame 0, the dots add 14 px a frame later; the offset is aimed at the end each frame
  const run = (ends: (frame: number) => number) => {
    const from = 1000;
    const steps: number[] = [];
    let at = from;
    for (let f = 1; f <= 12; f++) {
      const next = revealOffset({ from, end: ends(f), elapsed: f * (1000 / 60) });
      steps.push(next - at);
      at = next;
    }
    return { steps, at };
  };
  it("has no frame above a third of the distance, never goes back, and lands on the end", () => {
    const { steps, at } = run((f) => (f < 2 ? 1132 : 1146));
    for (const s of steps) {
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(146 / 3);
    }
    expect(at).toBe(1146);
  });
  it("is slow where a cut would have been one frame of the whole distance", () => {
    const { steps } = run(() => 1146);
    expect(steps[0]).toBeLessThan(146 / 3);
    expect(steps.reduce((a, b) => a + b, 0)).toBeCloseTo(146, 5);
  });
});

describe("newLastRow", () => {
  const base = { seen: "turn-1", last: "turn-2", stillThere: true, away: false, windowed: false, hand: false };
  it("is an arrival when a row is added after the old last one in a list the reader follows", () => {
    expect(newLastRow(base)).toBe(true);
  });
  it("is not one when nothing was added, the list is another chat's, a window's page, or the reader is away or has a hand on it", () => {
    expect(newLastRow({ ...base, last: "turn-1" })).toBe(false);
    expect(newLastRow({ ...base, seen: undefined })).toBe(false);
    expect(newLastRow({ ...base, stillThere: false })).toBe(false);
    expect(newLastRow({ ...base, windowed: true })).toBe(false);
    expect(newLastRow({ ...base, away: true })).toBe(false);
    expect(newLastRow({ ...base, hand: true })).toBe(false);
  });
});

describe("growMove", () => {
  const view = { viewport: 700, reduced: false };
  it("follows a line or two of a streaming reply at once", () => {
    expect(growMove({ gap: 20, ...view })).toBe("instant");
    expect(growMove({ gap: GROW_CUT_PT, ...view })).toBe("instant");
  });
  it("brings a block that arrived at once (a page a reply wrote) up over the reveal, not as one cut", () => {
    expect(growMove({ gap: 300, ...view })).toBe("reveal");
  });
  it("cuts where a move would be a ride (far past the viewport) or motion is reduced", () => {
    expect(growMove({ gap: 700 * REVEAL_MAX_VIEWPORTS + 1, ...view })).toBe("instant");
    expect(growMove({ gap: 300, viewport: 700, reduced: true })).toBe("instant");
  });
});
