import { describe, expect, it } from "vitest";

import { createMarks, type Mark } from "./marks.ts";

function rig() {
  let t = 0;
  const queue: (() => void)[] = [];
  const out: Mark[] = [];
  const marks = createMarks({
    now: () => t,
    later: (run) => {
      queue.push(run);
      return () => {
        const at = queue.indexOf(run);
        if (at >= 0) {
          queue.splice(at, 1);
        }
      };
    },
    emit: (m) => out.push(m),
  });
  const frame = (ms: number) => {
    t += ms;
    for (const run of queue.splice(0)) {
      run();
    }
  };
  return {
    marks,
    out,
    frame,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("tap-to-paint marks", () => {
  it("measures from the tap to the frame that draws the surface, once", () => {
    const { marks, out, frame } = rig();
    marks.start("sylo");
    marks.frame("sylo", "paint");
    frame(120);
    marks.frame("sylo", "paint");
    frame(40);
    expect(out).toEqual([{ surface: "sylo", stage: "paint", ms: 120 }]);
  });

  it("records nothing for a surface nobody tapped", () => {
    const { marks, out, frame } = rig();
    marks.frame("tab.library", "paint");
    frame(10);
    expect(out).toEqual([]);
  });

  it("is ready on the paint frame when the content was held already", () => {
    const { marks, out, frame } = rig();
    marks.ready("tab.library", true);
    marks.start("tab.library");
    marks.frame("tab.library", "paint");
    frame(30);
    expect(out.map((m) => `${m.stage}:${m.ms}`)).toEqual(["paint:30", "ready:30"]);
  });

  it("is ready when the content arrives after the paint", () => {
    const { marks, out, frame, advance } = rig();
    marks.ready("tab.library", false);
    marks.start("tab.library");
    marks.frame("tab.library", "paint");
    frame(30);
    advance(400);
    marks.ready("tab.library", true);
    frame(10);
    expect(out.map((m) => `${m.stage}:${m.ms}`)).toEqual(["paint:30", "ready:440"]);
  });

  it("a new tap starts a new run, and a frame asked in the old one is dropped", () => {
    const { marks, out, frame, advance } = rig();
    marks.start("voice");
    marks.frame("voice", "paint");
    advance(30);
    marks.start("voice");
    marks.frame("voice", "paint");
    frame(20);
    expect(out).toEqual([{ surface: "voice", stage: "paint", ms: 20 }]);
  });

  it("records a read after the paint and the ready: a kept list is ready before the read answers", () => {
    const { marks, out, frame, advance } = rig();
    marks.start("library");
    marks.ready("library", true);
    marks.frame("library", "paint");
    frame(30);
    advance(900);
    marks.frame("library", "read");
    frame(30);
    expect(out.map((m) => `${m.stage}:${m.ms}`)).toEqual(["paint:30", "ready:30", "read:960"]);
  });
});
