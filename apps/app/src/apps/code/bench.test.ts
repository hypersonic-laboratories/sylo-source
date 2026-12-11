import { describe, expect, it } from "vitest";

import { createBench } from "./bench";

const rig = () => {
  let t = 100;
  const lines: string[] = [];
  const later: Array<() => void> = [];
  const bench = createBench({ now: () => t, emit: (l) => lines.push(l), later: (run) => void later.push(run) });
  return { bench, lines, at: (ms: number) => void (t = ms), frames: () => later.splice(0).forEach((run) => run()) };
};

describe("Remote's timing marks", () => {
  it("say a run, a stage and milliseconds, once each, and nothing else", () => {
    const { bench, lines, at } = rig();
    at(900);
    bench.stage("cold", "cacheOpen");
    bench.stage("cold", "cacheOpen");
    // measured from the module's creation (t = 100), not from the clock's own zero
    expect(lines).toEqual(["SYLO_BENCH remote.cold.cacheOpen 800"]);
    for (const l of lines) expect(l).toMatch(/^SYLO_BENCH remote\.(cold|switch)\.[A-Za-z]+ [\d.]+$/);
  });

  it("measure a switch from its tap, and give the stream's stages to the run begun last", () => {
    const { bench, lines, at, frames } = rig();
    at(5000);
    bench.start("switch");
    at(5040);
    bench.data("dataOpen");
    at(5100);
    bench.data("firstBlocks");
    bench.afterFrames("switch", "paint");
    expect(lines).toEqual(["SYLO_BENCH remote.switch.tap 0", "SYLO_BENCH remote.switch.dataOpen 40", "SYLO_BENCH remote.switch.firstBlocks 100"]);
    at(5130);
    frames();
    expect(lines.at(-1)).toBe("SYLO_BENCH remote.switch.paint 130");
    // the next tap is a new run: its stages are told again
    bench.start("switch");
    bench.data("dataOpen");
    expect(lines.at(-1)).toBe("SYLO_BENCH remote.switch.dataOpen 0");
  });

  it("tell no paint for a switch nobody made (a cold launch mounts the screen and draws, but did not tap)", () => {
    const { bench, lines, frames } = rig();
    bench.afterFrames("switch", "paint");
    frames();
    expect(lines).toEqual([]);
  });
});
