/**
 * Remote's timing marks, for the speed runs: ids, counts and milliseconds only, never a word of a session. Each is `SYLO_BENCH remote.<run>.<stage> <ms>` on the
 * console (logcat's ReactNativeJS tag) and in `globalThis.syloBench`, once per run and stage, like the app's own marks (core/perf/marks.ts).
 *
 *   cold    stages routeMounted, welcome, cacheOpen, cacheRows, waitReleased: ms since this module loaded, which is the launch (dataOpen and firstBlocks are the stream's)
 *   switch  stages tap, paint, waitReleased: ms since the sidebar's tap that opened another session; dataOpen and firstBlocks are the stream's, for the run in front
 */
export type Run = "cold" | "switch";

export type Bench = {
  start(run: Run): void;
  stage(run: Run, stage: string): void;
  /** A stage of the stream (`dataOpen`, `firstBlocks`), set to the run begun last. */
  data(stage: string): void;
  /** The stage on the second frame from now: the first draws what the commit made, the second is when it is on the screen. */
  afterFrames(run: Run, stage: string): void;
};

type Env = { now: () => number; emit: (line: string) => void; later: (run: () => void) => void };

export function createBench(env: Env): Bench {
  // the cold run begins as the module loads (the launch); a switch begins at its tap, and its stages are not told before one
  const origin: Record<Run, number> = { cold: env.now(), switch: 0 };
  const begun: Record<Run, boolean> = { cold: true, switch: false };
  const reached: Record<Run, Set<string>> = { cold: new Set(), switch: new Set() };
  let last: Run = "cold";
  const stage = (run: Run, name: string): void => {
    if (reached[run].has(name)) return;
    reached[run].add(name);
    env.emit(`SYLO_BENCH remote.${run}.${name} ${Math.round((env.now() - origin[run]) * 10) / 10}`);
  };
  return {
    start: (run) => {
      origin[run] = env.now();
      begun[run] = true;
      reached[run].clear();
      last = run;
      if (run === "switch") stage(run, "tap");
    },
    stage,
    data: (name) => stage(last, name),
    afterFrames: (run, name) => {
      if (begun[run]) env.later(() => stage(run, name));
    },
  };
}

const clock = (): number => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());

const frames = (run: () => void): void => {
  if (typeof requestAnimationFrame !== "function") {
    setTimeout(run, 32);
    return;
  }
  requestAnimationFrame(() => requestAnimationFrame(run));
};

const app = createBench({
  now: clock,
  later: frames,
  emit: (line) => {
    const g = globalThis as { syloBench?: string[] };
    g.syloBench = [...(g.syloBench ?? []), line].slice(-200);
    console.log(line);
  },
});

export const benchStart = app.start;
export const benchStage = app.stage;
export const benchData = app.data;
export const benchAfterFrames = app.afterFrames;
