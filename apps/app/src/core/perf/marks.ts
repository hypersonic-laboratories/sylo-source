/**
 * Tap-to-paint marks: how long a surface takes from the tap that opens it to the frame that shows it. The speed suite
 * (scripts/bench) and the phone harness read them; nothing else in the app does, and a mark costs a map write.
 *
 *   markStart("sylo")            at the tap (the handler's first line)
 *   markFrame("sylo", "paint")   the first frame that draws the surface: its skeleton, its empty state or its content
 *   markReady("library", true)   the surface's real content is held (a list read, a cache restored); recorded on the frame after the tap
 *                                that has it, or on the frame it arrives, whichever is later
 *
 * Each mark is `<surface>.<stage> <ms>` on the console (`SYLO_BENCH`, tag ReactNativeJS in logcat) and in `globalThis.syloBench` (the web).
 *   markFrame("library", "read") a list read answered (not the cache's): a surface that restores a kept list is ready before it
 *
 * Surfaces: voice, sylo, library (the Library's screen mounting, by address or from another screen: it is not a tab), tab.chat, tab.today,
 * tab.things, tab.mepedia, sidebar (the tap that opens it to the frame that moves the card), settings (the sidebar's gear to Settings' frame), cold (the app's
 * first line to the first tab frame). Stages: paint, ready, read.
 */
export type Stage = "paint" | "ready" | "read";

export type Mark = { readonly surface: string; readonly stage: Stage; readonly ms: number };

type Run = { readonly at: number; readonly reached: Set<Stage> };

export interface Marks {
  start(surface: string): void;
  frame(surface: string, stage: Stage): () => void;
  ready(surface: string, has: boolean): void;
  readonly results: readonly Mark[];
}

type Env = {
  now: () => number;
  /** Runs `run` on the second frame from now (the first draws what the commit made; the second is when it is on the screen). */
  later: (run: () => void) => () => void;
  emit: (mark: Mark) => void;
};

/** The marks over a clock and a frame source: the app's are below, a test drives its own. */
export function createMarks(env: Env): Marks {
  const runs = new Map<string, Run>();
  const held = new Set<string>();
  const results: Mark[] = [];

  const record = (surface: string, stage: Stage, run: Run) => {
    if (runs.get(surface) !== run || run.reached.has(stage)) {
      return;
    }
    run.reached.add(stage);
    const mark = { surface, stage, ms: Math.round((env.now() - run.at) * 10) / 10 };
    if (results.length >= 200) {
      results.shift();
    }
    results.push(mark);
    env.emit(mark);
  };

  return {
    results,
    start(surface) {
      runs.set(surface, { at: env.now(), reached: new Set() });
    },
    frame(surface, stage) {
      const run = runs.get(surface);
      if (run === undefined) {
        return () => {};
      }
      return env.later(() => {
        record(surface, stage, run);
        // content that was already held when the surface came to the front is ready on the frame that shows it
        if (stage === "paint" && held.has(surface)) {
          record(surface, "ready", run);
        }
      });
    },
    ready(surface, has) {
      if (!has) {
        held.delete(surface);
        return;
      }
      held.add(surface);
      const run = runs.get(surface);
      // after the surface painted; before that, the paint above records it
      if (run?.reached.has("paint")) {
        env.later(() => record(surface, "ready", run));
      }
    },
  };
}

const frames = (run: () => void): (() => void) => {
  if (typeof requestAnimationFrame !== "function") {
    const timer = setTimeout(run, 32);
    return () => clearTimeout(timer);
  }
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(run);
  });
  return () => {
    cancelAnimationFrame(first);
    if (second !== 0) {
      cancelAnimationFrame(second);
    }
  };
};

const clock = (): number => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());

const app = createMarks({
  now: clock,
  later: frames,
  emit: (mark) => {
    const g = globalThis as { syloBench?: Mark[] };
    g.syloBench = [...(g.syloBench ?? []), mark].slice(-200);
    // biome-ignore lint/suspicious/noConsole: the phone harness reads these from logcat
    console.log(`SYLO_BENCH ${mark.surface}.${mark.stage} ${mark.ms}`);
  },
});

export const markStart = app.start;
export const markFrame = app.frame;
export const markReady = app.ready;
