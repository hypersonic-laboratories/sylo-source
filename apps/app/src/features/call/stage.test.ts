import { describe, expect, test } from "vitest";

import {
  AVATAR_MIN,
  bottomPad,
  CAPTION_LINES,
  type CallFit,
  type CallMeasured,
  fitCallScreen,
  fitStage,
  PAD_MIN,
  PLACED_H,
  STATUS_H,
  stageWant,
} from "./stage";

const all = { rings: true, status: true, placed: true };

/** The height what is kept occupies: it must never be more than the room it was fitted to. */
const used = (fit: ReturnType<typeof fitStage>, _parts: typeof all) =>
  fit.pad * 2 + (fit.size > 0 ? Math.ceil(fit.size * (fit.rings ? 1.5 : 1)) : 0) + (fit.status ? STATUS_H : 0) + (fit.placed ? PLACED_H : 0);

describe("the stage fits the room it is given", () => {
  test("with the room it wants, nothing is given up", () => {
    const want = stageWant(176, all);
    expect(fitStage(want, 176, all)).toMatchObject({ size: 176, status: true, placed: true });
    expect(fitStage(want + 300, 176, all).size).toBe(176);
  });

  test("whatever the room, what is kept fits in it, so no two texts or the avatar can overlap", () => {
    for (const rings of [true, false])
      for (const placed of [true, false])
        for (const status of [true, false]) {
          const parts = { rings, status, placed };
          for (let room = 0; room <= 400; room += 1) {
            const fit = fitStage(room, 176, parts);
            const have = used(fit, parts);
            // below the least a stage can be drawn in there is nothing to draw; what is drawn fits, with no allowance (the status line alone needs its two pads)
            if (fit.size > 0 || fit.status) expect(have).toBeLessThanOrEqual(room);
            if (fit.size > 0) expect(fit.size).toBeGreaterThanOrEqual(AVATAR_MIN);
            expect(fit.size).toBeLessThanOrEqual(176);
          }
        }
  });

  test("a shrinking room gives up the small note, then the room for the rings, then size, then the avatar, then the status line", () => {
    expect(fitStage(stageWant(176, all), 176, all)).toMatchObject({ rings: true, placed: true, status: true });
    const noNote = fitStage(200, 128, all);
    expect(noNote).toMatchObject({ placed: false, rings: true });
    const noRings = fitStage(150, 128, all);
    expect(noRings).toMatchObject({ rings: false });
    expect(noRings.size).toBeGreaterThanOrEqual(AVATAR_MIN);
    expect(fitStage(80, 176, all)).toMatchObject({ size: 0, status: true, placed: false });
    expect(fitStage(30, 176, all)).toMatchObject({ size: 0, status: false });
  });

  test("the status line alone is kept only from the room its two pads take (the 44 to 51 band drew it over the edge)", () => {
    const lone = { rings: false, status: true, placed: false };
    for (let room = PAD_MIN * 2 + STATUS_H; room < 120; room++) expect(fitStage(room, 176, lone).status).toBe(true);
    for (let room = 44; room < PAD_MIN * 2 + STATUS_H; room++) expect(fitStage(room, 176, lone)).toMatchObject({ size: 0, status: false });
  });

  test("the avatar never grows past what it was asked to be", () => {
    expect(fitStage(1000, 64, { rings: false, status: true, placed: false }).size).toBe(64);
  });
});

// ---- the whole screen: the dock is pinned and everything above it gives way in one order, at any window height, with or without a keyboard

type Shape = {
  /** Where the call is: what is on screen above the dock. */
  readonly name: string;
  readonly ask: { readonly questionLines: number; readonly replies: number } | null;
  readonly caption: number;
  readonly reading: boolean;
  readonly ended: boolean;
};

const SHAPES: readonly Shape[] = [
  { name: "live", ask: null, caption: 2, reading: false, ended: false },
  { name: "live with a long caption", ask: null, caption: 8, reading: false, ended: false },
  { name: "asking", ask: { questionLines: 2, replies: 3 }, caption: 2, reading: false, ended: false },
  { name: "asking, six replies and a four-line question", ask: { questionLines: 4, replies: 6 }, caption: 3, reading: false, ended: false },
  { name: "answering", ask: { questionLines: 2, replies: 3 }, caption: 2, reading: false, ended: false },
  { name: "answering while reading", ask: { questionLines: 2, replies: 3 }, caption: 0, reading: true, ended: false },
  { name: "ended", ask: null, caption: 0, reading: true, ended: true },
];

/** What the parts would measure at a text size whose line pitch is `lh` (28 is the default, 40 a large text size). */
function measuredFor(shape: Shape, lh: number): CallMeasured {
  const k = lh / 28;
  const transcript = shape.reading || shape.ended;
  const parts = { rings: !shape.ended, status: true, placed: false };
  return {
    header: Math.round(66 * k),
    dock: shape.ended ? Math.round(122 * k) : Math.round(28 * k + 62),
    stage: { size: transcript ? 64 : shape.ask ? 128 : 176, parts },
    demo: 0,
    caption: shape.caption > 0 && !transcript ? { fixed: Math.round(18 * k) + 8, line: lh, lines: shape.caption } : { fixed: 0, line: 1, lines: 0 },
    link: shape.ended ? 0 : transcript || shape.caption > 0 ? Math.round(44 * Math.min(k, 1.5)) : 0,
    transcript: transcript ? 160 : 0,
    ask: shape.ask
      ? {
          fixed: Math.round(70 * k),
          head: Math.round(32 * k),
          body: Math.round(shape.ask.questionLines * 21 * k) + 10 + shape.ask.replies * 48 + (shape.ask.replies - 1) * 8,
          line: Math.round(21 * k),
        }
      : null,
  };
}

/** The height the parts above the dock take as fitted (the transcript at the least it keeps; whatever else is left is the caption's and the transcript's own). */
const above = (fit: CallFit, m: CallMeasured) =>
  (fit.header ? m.header : 0) +
  fit.stage.height +
  (fit.demo ? m.demo : 0) +
  fit.caption.height +
  (fit.link ? m.link : 0) +
  fit.transcript +
  (fit.ask && m.ask ? m.ask.fixed + fit.ask.body : 0);

describe("bottomPad: the pad under the dock", () => {
  test("with a keyboard it is the keyboard and a gap; the safe area is not added again under it", () => {
    expect(bottomPad({ keyboard: 0, insets: { bottom: 24 } })).toBe(36);
    expect(bottomPad({ keyboard: 300, insets: { bottom: 24 } })).toBe(308);
    expect(bottomPad({ keyboard: 300, insets: { bottom: 48 } })).toBe(bottomPad({ keyboard: 300, insets: { bottom: 0 } }));
  });
});

describe("the dock is pinned and everything above it gives way in one order", () => {
  test("whatever the window, the keyboard, the safe areas and the text size: the dock is whole above the keyboard, nothing overlaps, the question goes last", () => {
    let states = 0;
    const failed: string[] = [];
    for (const shape of SHAPES)
      for (const lh of [28, 40]) {
        const m = measuredFor(shape, lh);
        for (const keyboard of [0, 260, 336, 420])
          for (const top of [24, 40, 59])
            for (const bottom of [0, 24, 48])
              for (let window = 300; window <= 1000; window += 4) {
                const room = window - top - 8 - bottomPad({ keyboard, insets: { bottom } });
                const fit = fitCallScreen(room, m);
                const ok = (holds: boolean, what: string) => {
                  if (!holds && failed.length < 8) failed.push(`${shape.name} lh ${lh} kb ${keyboard} window ${window} top ${top} bottom ${bottom}: ${what}`);
                };
                states++;
                // (a) the dock always gets its full measured height, and so is above the keyboard whenever the room is
                ok(fit.dock === m.dock, "the dock is shortened");
                if (room >= m.dock + (m.ask?.fixed ?? 0)) {
                  const dockBottom = top + 8 + room; // the dock's own bottom is the column's foot, a pad above the window's
                  ok(dockBottom <= window - (keyboard > 0 ? keyboard + 8 : bottom + 12), "the dock is under the keyboard");
                  // (b) the allotments sum to at most the room, so no two parts overlap
                  ok(above(fit, m) + m.dock <= room, `the parts take ${above(fit, m) + m.dock} of ${room}`);
                }
                // (d) the question's head row is kept whole with the dock, or the panel is not drawn: never a head cut through its line
                if (m.ask) {
                  ok(fit.ask !== null, "the question is gone");
                  ok(fit.ask?.shown === room >= m.dock + m.ask.fixed, `the panel is ${fit.ask?.shown ? "drawn" : "away"} with ${room} of room`);
                }
                // (c) the strict order: the question gives way only after everything above it is gone
                if (m.ask && fit.ask && fit.ask.body < m.ask.body)
                  ok(
                    fit.stage.height === 0 && !fit.demo && fit.caption.height === 0 && !fit.link && fit.transcript === 0,
                    "the question gave way before the parts above it",
                  );
                // ... and the header is the last to go, then the question's last line
                if (!fit.header && m.ask && fit.ask) ok(fit.ask.body <= m.ask.line, "the header went before the question was down to a line");
                if (m.ask && fit.ask && fit.ask.body < Math.min(m.ask.line, m.ask.body)) ok(!fit.header, "the question's last line went with the header kept");
                // (e) the caption is gone or a whole number of lines, at most the five it is drawn in, with its speaker
                if (m.caption.lines > 0 && fit.caption.height > 0) {
                  const lines = (fit.caption.height - m.caption.fixed) / m.caption.line;
                  ok(
                    Number.isInteger(lines) && lines >= 1 && lines <= Math.min(m.caption.lines, CAPTION_LINES) && fit.caption.lines === lines,
                    `the caption is ${lines} lines`,
                  );
                }
              }
      }
    expect(failed).toEqual([]);
    expect(states).toBeGreaterThan(20000);
  }, 60_000);

  test("a short room takes the stage first, then the demo line, the caption, the link, the transcript, the question's body, the header, then the question's last line", () => {
    const m: CallMeasured = {
      header: 66,
      dock: 90,
      stage: { size: 128, parts: { rings: true, status: true, placed: false } },
      demo: 32,
      caption: { fixed: 26, line: 28, lines: 3 },
      link: 44,
      transcript: 0,
      ask: { fixed: 70, head: 32, body: 220, line: 21 },
    };
    const full = above(fitCallScreen(10_000, m), m) + m.dock;
    let was = fitCallScreen(full, m);
    expect(was).toMatchObject({ header: true, demo: true, link: true });
    expect(was.stage.size).toBe(128);
    // the order in which parts first lose anything as the room shrinks one point at a time
    const lost: string[] = [];
    const note = (name: string, gone: boolean) => {
      if (gone && !lost.includes(name)) lost.push(name);
    };
    for (let room = full; room >= m.dock + m.ask!.fixed; room--) {
      const fit = fitCallScreen(room, m);
      note("stage", fit.stage.height < was.stage.height || fit.stage.height < stageWant(128, m.stage.parts));
      note("demo", !fit.demo);
      note("caption", fit.caption.height < 26 + 3 * 28);
      note("link", !fit.link);
      note("question", (fit.ask?.body ?? 0) < 220);
      note("header", !fit.header);
      note("question's last line", (fit.ask?.body ?? 0) < 21);
      was = fit;
    }
    expect(lost).toEqual(["stage", "demo", "caption", "link", "question", "header", "question's last line"]);
  });

  test("with only the dock and the question's head in the room, they are all that is drawn", () => {
    const m = measuredFor(SHAPES[2]!, 28);
    const room = m.dock + m.ask!.fixed;
    const fit = fitCallScreen(room, m);
    expect(fit).toMatchObject({ header: false, demo: false, link: false, transcript: 0, ask: { body: 0, shown: true }, caption: { height: 0 } });
    expect(fit.stage.height).toBe(0);
    expect(fit.dock).toBe(m.dock);
  });

  test("with less than the dock and the question's head, only the dock is drawn: the head is not left half cut", () => {
    const m = measuredFor(SHAPES[2]!, 28);
    for (const room of [m.dock + m.ask!.fixed - 1, m.dock + 8, m.dock, 40]) {
      const fit = fitCallScreen(room, m);
      expect(fit.ask).toEqual({ body: 0, shown: false });
      expect(fit.dock).toBe(m.dock);
      expect(fit.header || fit.demo || fit.link || fit.caption.height > 0 || fit.stage.height > 0 || fit.transcript > 0).toBe(false);
    }
  });

  test("roomy windows give nothing up", () => {
    for (const shape of SHAPES) {
      const m = measuredFor(shape, 28);
      const fit = fitCallScreen(1200, m);
      expect(fit.header).toBe(true);
      expect(fit.link).toBe(m.link > 0);
      expect(fit.ask?.body).toBe(m.ask?.body);
      expect(fit.stage.size).toBeGreaterThan(0);
      if (m.caption.lines > 0) expect(fit.caption.lines).toBe(Math.min(m.caption.lines, CAPTION_LINES));
    }
  });
});
