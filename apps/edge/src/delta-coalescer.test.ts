import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { DeltaCoalescer } from "./delta-coalescer.ts";

const delta = (text: string, messageId = "m1"): ServerFrame => ({ type: "delta", messageId, text }) as ServerFrame;
const textOf = (frames: ServerFrame[]): string[] => frames.map((frame) => (frame.type === "delta" ? frame.text : `<${frame.type}>`));
const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A clock the test moves, so that what depends on time does not depend on how long the test took. */
function clock(): { now: () => number; advance: (ms: number) => void } {
  const time = { at: 1_000_000 };
  return {
    now: () => time.at,
    advance: (ms) => {
      time.at += ms;
    },
  };
}

describe("joining the deltas of a streamed reply", () => {
  it("sends the first word at once and joins the ones that follow within the window, by timer when nothing else comes", async () => {
    const out: ServerFrame[] = [];
    const joiner = new DeltaCoalescer((frame) => out.push(frame), 10);
    joiner.send(delta("He"));
    expect(textOf(out)).toEqual(["He"]);
    for (const piece of ["l", "l", "o", " wor", "ld"]) {
      joiner.send(delta(piece));
    }
    expect(textOf(out)).toEqual(["He"]);
    await later(60);
    expect(textOf(out)).toEqual(["He", "llo world"]);
    joiner.close();
  });

  it("sends what waits with the first delta after the window even when no timer ever fires", () => {
    const time = clock();
    const out: ServerFrame[] = [];
    // A window so long that the timer cannot fire in this test: it stands for a timer that was dropped.
    const joiner = new DeltaCoalescer((frame) => out.push(frame), 25, undefined, time.now);
    joiner.send(delta("a"));
    joiner.send(delta("b"));
    joiner.send(delta("c"));
    expect(textOf(out)).toEqual(["a"]);
    time.advance(30);
    joiner.send(delta("d"));
    expect(textOf(out)).toEqual(["a", "bcd"]);
    // A quiet moment later the next word goes at once.
    time.advance(100);
    joiner.send(delta("e"));
    expect(textOf(out)).toEqual(["a", "bcd", "e"]);
    joiner.close();
  });

  it("sends a frame a second at most 40 times however many words come", () => {
    const time = clock();
    const out: ServerFrame[] = [];
    const joiner = new DeltaCoalescer((frame) => out.push(frame), 25, undefined, time.now);
    for (let ms = 0; ms < 1000; ms += 1) {
      joiner.send(delta("x"));
      time.advance(1);
    }
    expect(out.length).toBeLessThanOrEqual(40);
    joiner.close();
    expect(out.map((frame) => (frame.type === "delta" ? frame.text.length : 0)).reduce((a, b) => a + b, 0)).toBe(1000);
  });

  it("keeps the order of frames: anything else sends what waits first", () => {
    const out: ServerFrame[] = [];
    const joiner = new DeltaCoalescer((frame) => out.push(frame), 1000);
    joiner.send(delta("a"));
    joiner.send(delta("b"));
    joiner.send(delta("c"));
    joiner.send({ type: "presence" } as ServerFrame);
    joiner.send(delta("d"));
    expect(textOf(out)).toEqual(["a", "bc", "<presence>"]);
    joiner.close();
    expect(textOf(out)).toEqual(["a", "bc", "<presence>", "d"]);
  });

  it("never joins the words of two messages or two turns", () => {
    const out: ServerFrame[] = [];
    const joiner = new DeltaCoalescer((frame) => out.push(frame), 1000);
    joiner.send(delta("a", "m1"));
    joiner.send(delta("b", "m1"));
    joiner.send(delta("c", "m2"));
    joiner.send({ ...delta("d", "m2"), turn: "t1" } as ServerFrame);
    joiner.close();
    expect(out.map((frame) => (frame.type === "delta" ? `${frame.messageId}:${frame.text}` : frame.type))).toEqual(["m1:a", "m1:b", "m2:c", "m2:d"]);
  });
});

describe("a frame that fails to send from the window's timer", () => {
  it("is reported and later words still go", async () => {
    const reported: unknown[] = [];
    const out: string[] = [];
    const mode: { fail: boolean } = { fail: false as boolean };
    const joiner = new DeltaCoalescer(
      (frame) => {
        if (mode.fail) {
          throw new Error("send");
        }
        out.push(frame.type === "delta" ? frame.text : frame.type);
      },
      5,
      (error) => reported.push(error),
    );
    joiner.send(delta("a"));
    joiner.send(delta("b"));
    mode.fail = true;
    await later(40);
    expect(reported).toHaveLength(1);
    mode.fail = false;
    joiner.send(delta("c"));
    await later(40);
    joiner.close();
    expect(out.join("")).toBe("ac");
  });
});

describe("a reply that may yet be taken back (capability delta_replace)", () => {
  const replace: ServerFrame = { type: "delta", messageId: "m1", text: "", replace: true };

  it("never joins a delta that replaces with the words before or after it: what waits goes first, then it, at once", () => {
    const time = clock();
    const out: ServerFrame[] = [];
    const joiner = new DeltaCoalescer((frame) => out.push(frame), 25, undefined, time.now);
    joiner.send(delta("a"), true);
    joiner.send(delta("b"), true);
    joiner.send(replace, true);
    joiner.send(delta("c"), true);
    expect(out).toEqual([delta("a"), delta("b"), replace]);
    time.advance(30);
    joiner.send(delta("d"), true);
    expect(textOf(out)).toEqual(["a", "b", "", "cd"]);
    expect(out.filter((frame) => frame.type === "delta" && frame.replace === true)).toHaveLength(1);
  });

  it("says whether what it sends is gated, and joins only deltas that are all gated or none", () => {
    const time = clock();
    const out: { readonly text: string; readonly gated: boolean }[] = [];
    const joiner = new DeltaCoalescer((frame, gated) => out.push({ text: textOf([frame])[0] ?? "", gated }), 25, undefined, time.now);
    joiner.send(delta("a"), true);
    joiner.send(delta("b"), true);
    joiner.send(delta("c"), false);
    joiner.flush();
    expect(out).toEqual([
      { text: "a", gated: true },
      { text: "b", gated: true },
      { text: "c", gated: false },
    ]);
  });
});
