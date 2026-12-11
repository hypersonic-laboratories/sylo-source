// What keeps the app's JavaScript thread busy, named by the code that asked for the work: a development tool for Sylo Dev (the developer screen's
// "Find what keeps JavaScript busy"), nothing a store build runs. The thread does its work as callbacks (a timer, a frame, an immediate, a promise's
// next step, an event from the phone); this wraps the calls that schedule them, and while a profile runs it notes, for each place that scheduled one,
// how many ran and how long they held the thread. A thread that is pinned with nothing drawn is one place scheduling the same work again and again,
// which is the first row. A hot place shows as its own frames (the minified bundle's addresses; the build's source map names them).
//
// Not running: the wrappers do nothing but hand on. They are installed at start so that an interval made before a profile began is still seen, and
// only setInterval notes where it was made while idle (it is made rarely); every other call costs a stack only inside a profile.
import { DEV_APPLICATION_ID } from "../dev-build/native-build-gate.ts";

type Fn = (...args: never[]) => unknown;
type Bag = Record<string, unknown>;

export interface BusyRow {
  readonly kind: string;
  readonly site: string;
  readonly calls: number;
  readonly ms: number;
  readonly maxMs: number;
}

/** What React drew in the window: the commits, and the components that ran, by name. */
export interface DrawnReport {
  readonly commits: number;
  /** Component runs over the whole window, most first: `name xN`. */
  readonly ran: readonly string[];
  /** The callbacks that held the thread longest, longest first, each with the place that scheduled it and what ran inside it. */
  readonly longest: readonly {
    readonly ms: number;
    readonly site: string;
    readonly commits: number;
    readonly ran: readonly string[];
    /** The components the redraws began at: each ran though its parent did not. */
    readonly began: readonly string[];
  }[];
}

export interface BusyReport {
  readonly windowMs: number;
  /** The time the callbacks held the thread, added up: close to the window when something runs all the time. */
  readonly busyMs: number;
  readonly byTime: readonly BusyRow[];
  readonly byCalls: readonly BusyRow[];
  /** Absent where React was not watched (a test, or a renderer that started before the profiler). */
  readonly drawn?: DrawnReport;
}

export interface BusyPorts {
  /** Milliseconds, as fine as the engine has. */
  now(): number;
  /** The call stack as the engine words it, one frame per line. */
  stack(): string;
  /** The place of a function in the bundle, when the engine can say. */
  locate(fn: unknown): string | undefined;
}

/** A promise's own method, named so; a property called `then` written out is a thenable to the lint, and this wraps the real one. */
const THEN = "then";
const FRAMES = 9;
const SKIP = 2;
const TOP = 14;
const RAN_TOP = 24;
const LONGEST = 4;
/** The name React's renderer looks for as it starts, and tells of each commit. */
const REACT_HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
/** React's own mark on a fiber whose component ran in the commit (`PerformedWork`). */
const RAN = 1;
/** Fiber tags of what the app writes: function, class, forwardRef, memo and simple memo components. */
const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]);

interface Fiber {
  readonly tag: number;
  readonly flags: number;
  readonly type: unknown;
  readonly alternate: Fiber | null;
  readonly child: Fiber | null;
  readonly sibling: Fiber | null;
}

function componentName(type: unknown): string {
  if (typeof type === "function") {
    return (type as { displayName?: string }).displayName || type.name || "anonymous";
  }
  if (typeof type === "object" && type !== null) {
    const t = type as { displayName?: string; type?: unknown; render?: unknown };
    return t.displayName || componentName(t.type ?? t.render);
  }
  return "anonymous";
}

/** How a component a redraw began at is kept in the counts: one whose parent component did not run, so its own state or a store it reads moved. */
const BEGAN = "^";

/**
 * Count into `into` the components that ran in the commit that made `root` current: a new fiber (`+name`) or one React marked as run, and under
 * `^name` each one the redraw began at.
 */
function countRan(root: Fiber | null, into: Map<string, number>): void {
  const stack: { fiber: Fiber; under: boolean }[] = root === null ? [] : [{ fiber: root, under: false }];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const { fiber } = next;
    const under = COMPONENT_TAGS.has(fiber.tag) ? noteRan(fiber, next.under, into) : next.under;
    // a subtree React left alone keeps the same children as before, and their marks are from an older commit
    if (fiber.alternate !== null && fiber.alternate.child === fiber.child) {
      continue;
    }
    for (let child = fiber.child; child !== null; child = child.sibling) {
      stack.push({ fiber: child, under });
    }
  }
}

/** Counts a component's fiber when it ran, and says whether it did: `under` is whether its parent component ran. */
function noteRan(fiber: Fiber, under: boolean, into: Map<string, number>): boolean {
  const isNew = fiber.alternate === null;
  if (!isNew && (fiber.flags & RAN) !== RAN) {
    return false;
  }
  const name = componentName(fiber.type);
  for (const key of under ? [`${isNew ? "+" : ""}${name}`] : [`${isNew ? "+" : ""}${name}`, `${BEGAN}${name}`]) {
    into.set(key, (into.get(key) ?? 0) + 1);
  }
  return true;
}

const most = (ran: ReadonlyMap<string, number>, began: boolean): string[] =>
  [...ran.entries()]
    .filter(([name]) => name.startsWith(BEGAN) === began)
    .sort((a, b) => b[1] - a[1])
    .slice(0, RAN_TOP)
    .map(([name, count]) => `${began ? name.slice(BEGAN.length) : name} x${count}`);
const mostRan = (ran: ReadonlyMap<string, number>): string[] => most(ran, false);
const mostBegan = (ran: ReadonlyMap<string, number>): string[] => most(ran, true);

interface Tally {
  kind: string;
  site: string;
  calls: number;
  ms: number;
  maxMs: number;
}

/** A frame as one short token: the engine's own words for the place, without the file name every frame shares. */
function shortFrame(line: string): string {
  return line
    .trim()
    .replace(/^at\s+/, "")
    .replace(/address at [^\s:)]*:/g, "@")
    .replace(/\(native\)/g, "(native)")
    .replace(/\s+/g, " ");
}

export class BusyProfile {
  readonly #ports: BusyPorts;
  readonly #tallies = new Map<string, Tally>();
  readonly #state: { active: boolean } = { active: false };
  #startedAt = 0;
  readonly #undo: (() => void)[] = [];
  #hook: Bag | undefined;
  #commits = 0;
  readonly #ran = new Map<string, number>();
  /** Inside the callback that is running now: its commits and what ran in them. */
  #depth = 0;
  #nowCommits = 0;
  #nowRan = new Map<string, number>();
  #longest: { ms: number; site: string; commits: number; ran: Map<string, number> }[] = [];

  constructor(ports: BusyPorts) {
    this.#ports = ports;
  }

  get isRunning(): boolean {
    return this.#state.active;
  }

  /** Wrap the scheduling calls found on `target` (the global object), once. */
  install(target: Bag): void {
    if (this.#undo.length > 0) {
      return;
    }
    this.#wrap(target, "setTimeout", "timeout", 0);
    this.#wrap(target, "setInterval", "interval", 0, true);
    this.#wrap(target, "setImmediate", "immediate", 0);
    this.#wrap(target, "requestAnimationFrame", "frame", 0);
    this.#wrap(target, "queueMicrotask", "microtask", 0);
    const promise = target.Promise as { prototype?: Bag } | undefined;
    if (promise?.prototype !== undefined) {
      this.#wrapThen(promise.prototype);
    }
  }

  /** Wrap an event emitter's `emit` (the phone's events reach the app through it): each event name is a place. */
  wrapEmitter(emitter: Bag, kind: string): void {
    const original = emitter.emit;
    if (typeof original !== "function") {
      return;
    }
    const profile = this;
    emitter.emit = function (this: unknown, name: unknown, ...rest: unknown[]) {
      if (!profile.#state.active) {
        return (original as (...a: unknown[]) => unknown).call(this, name, ...rest);
      }
      const t0 = profile.#enter();
      try {
        return (original as (...a: unknown[]) => unknown).call(this, name, ...rest);
      } finally {
        profile.#note(kind, `event ${String(name)}`, profile.#leave(t0, `event ${String(name)}`));
      }
    };
    this.#undo.push(() => {
      emitter.emit = original;
    });
  }

  /**
   * Have React tell this profile of every commit, through the hook its renderer looks for as it starts (a store build's renderer too), so it must be
   * called before the renderer is read. Does nothing where a hook is already there (the developer tools of a development bundle).
   */
  watchCommits(target: Bag): void {
    if (this.#hook !== undefined || target[REACT_HOOK] !== undefined) {
      return;
    }
    let renderers = 0;
    this.#hook = {
      supportsFiber: true,
      isDisabled: false,
      inject: () => {
        renderers += 1;
        return renderers;
      },
      onCommitFiberUnmount: () => undefined,
      onPostCommitFiberRoot: () => undefined,
      onCommitFiberRoot: (_renderer: unknown, root: { current?: Fiber | null } | undefined) => {
        if (!this.#state.active) {
          return;
        }
        this.#commits += 1;
        this.#nowCommits += 1;
        const before = new Map(this.#nowRan);
        countRan(root?.current ?? null, this.#nowRan);
        for (const [name, count] of this.#nowRan) {
          const more = count - (before.get(name) ?? 0);
          if (more > 0) {
            this.#ran.set(name, (this.#ran.get(name) ?? 0) + more);
          }
        }
      },
    };
    target[REACT_HOOK] = this.#hook;
    this.#undo.push(() => {
      target[REACT_HOOK] = undefined;
      this.#hook = undefined;
    });
  }

  start(): void {
    this.#tallies.clear();
    this.#commits = 0;
    this.#ran.clear();
    this.#longest = [];
    this.#startedAt = this.#ports.now();
    this.#state.active = true;
  }

  stop(): BusyReport {
    this.#state.active = false;
    const windowMs = this.#ports.now() - this.#startedAt;
    const rows = [...this.#tallies.values()].map((t) => ({ kind: t.kind, site: t.site, calls: t.calls, ms: Math.round(t.ms), maxMs: Math.round(t.maxMs) }));
    const busyMs = rows.reduce((sum, row) => sum + row.ms, 0);
    return {
      windowMs: Math.round(windowMs),
      busyMs,
      byTime: [...rows].sort((a, b) => b.ms - a.ms).slice(0, TOP),
      byCalls: [...rows].sort((a, b) => b.calls - a.calls).slice(0, TOP),
      ...(this.#hook === undefined
        ? {}
        : {
            drawn: {
              commits: this.#commits,
              ran: mostRan(this.#ran),
              longest: this.#longest.map((each) => ({
                ms: Math.round(each.ms),
                site: each.site,
                commits: each.commits,
                ran: mostRan(each.ran),
                began: mostBegan(each.ran),
              })),
            },
          }),
    };
  }

  uninstall(): void {
    for (const undo of this.#undo.splice(0)) {
      undo();
    }
    this.#state.active = false;
  }

  #site(extra: string): string {
    const lines = this.#ports
      .stack()
      .split("\n")
      .filter((l) => /^\s*at\s/.test(l))
      .slice(SKIP, SKIP + FRAMES)
      .map(shortFrame);
    return `${extra}${lines.join(" < ")}`;
  }

  /** A callback begins: the outermost one starts a fresh count of what React draws inside it. */
  #enter(): number {
    if (this.#depth === 0 && this.#nowCommits > 0) {
      this.#nowCommits = 0;
      this.#nowRan = new Map();
    }
    this.#depth += 1;
    return this.#ports.now();
  }

  /** A callback ended: how long it held the thread, kept with what it drew when it is among the longest so far. */
  #leave(t0: number, site: string): number {
    const ms = this.#ports.now() - t0;
    this.#depth -= 1;
    if (this.#depth === 0 && this.#nowCommits > 0 && (this.#longest.length < LONGEST || ms > (this.#longest.at(-1)?.ms ?? 0))) {
      this.#longest = [...this.#longest, { ms, site, commits: this.#nowCommits, ran: this.#nowRan }].sort((x, y) => y.ms - x.ms).slice(0, LONGEST);
      this.#nowCommits = 0;
      this.#nowRan = new Map();
    }
    return ms;
  }

  #note(kind: string, site: string, ms: number): void {
    const key = `${kind}|${site}`;
    let tally = this.#tallies.get(key);
    if (tally === undefined) {
      tally = { kind, site, calls: 0, ms: 0, maxMs: 0 };
      this.#tallies.set(key, tally);
    }
    tally.calls += 1;
    tally.ms += ms;
    if (ms > tally.maxMs) {
      tally.maxMs = ms;
    }
  }

  /** A callback that times itself into `site` while a profile runs. */
  #timed(kind: string, site: string, callback: Fn): Fn {
    const profile = this;
    return function (this: unknown, ...args: never[]) {
      if (!profile.#state.active) {
        return callback.apply(this, args);
      }
      const t0 = profile.#enter();
      try {
        return callback.apply(this, args);
      } finally {
        profile.#note(kind, site, profile.#leave(t0, site));
      }
    };
  }

  #wrap(target: Bag, name: string, kind: string, at: number, always = false): void {
    const original = target[name];
    if (typeof original !== "function") {
      return;
    }
    const profile = this;
    target[name] = function (this: unknown, ...args: unknown[]) {
      const callback = args[at];
      if (typeof callback === "function" && (profile.#state.active || always)) {
        const place = profile.#ports.locate(callback);
        const delay = kind === "timeout" || kind === "interval" ? `${String(args[1] ?? 0)}ms ` : "";
        const site = profile.#site(`${delay}${place === undefined ? "" : `fn ${place} `}from `);
        args[at] = profile.#timed(kind, site, callback as Fn);
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
    this.#undo.push(() => {
      target[name] = original;
    });
  }

  #wrapThen(prototype: Bag): void {
    const original = Reflect.get(prototype, THEN);
    if (typeof original !== "function") {
      return;
    }
    const profile = this;
    Reflect.set(prototype, THEN, function (this: unknown, ...args: unknown[]) {
      if (profile.#state.active) {
        const site = profile.#site("from ");
        for (let i = 0; i < 2 && i < args.length; i += 1) {
          if (typeof args[i] === "function") {
            args[i] = profile.#timed("promise", site, args[i] as Fn);
          }
        }
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    });
    this.#undo.push(() => {
      Reflect.set(prototype, THEN, original);
    });
  }
}

/** The report as lines of words, for the log and the screen. */
export function busyLines(report: BusyReport): string[] {
  const pct = report.windowMs === 0 ? 0 : Math.round((report.busyMs / report.windowMs) * 100);
  const row = (r: BusyRow) => `${r.kind} x${r.calls} ${r.ms} ms (max ${r.maxMs}) ${r.site}`;
  return [
    `window ${report.windowMs} ms, callbacks held the thread ${report.busyMs} ms (${pct}%)`,
    "most time:",
    ...report.byTime.map(row),
    "most calls:",
    ...report.byCalls.map(row),
    ...(report.drawn === undefined
      ? []
      : [
          `React committed ${report.drawn.commits} times; components that ran (+ is a new one): ${report.drawn.ran.join(", ")}`,
          ...report.drawn.longest.map(
            (each) => `drew for ${each.ms} ms in ${each.commits} commits, begun at ${each.began.join(", ")}: ${each.ran.join(", ")} | ${each.site}`,
          ),
        ]),
  ];
}

const hermes = ():
  | { getFunctionLocation?: (fn: unknown) => { lineNumber?: number; columnNumber?: number; virtualOffset?: number; segment?: number } }
  | undefined => Reflect.get(globalThis, "HermesInternal") as ReturnType<typeof hermes>;

const enginePorts: BusyPorts = {
  now: () => {
    const perf = Reflect.get(globalThis, "performance") as { now?: () => number } | undefined;
    return typeof perf?.now === "function" ? perf.now() : Date.now();
  },
  stack: () => new Error().stack ?? "",
  locate: (fn) => {
    try {
      const where = hermes()?.getFunctionLocation?.(fn);
      return where === undefined
        ? undefined
        : `${(Reflect.get(where, "segmentID") as number | undefined) ?? 0}:${where.virtualOffset ?? where.lineNumber ?? 0}:${where.columnNumber ?? 0}`;
    } catch {
      return undefined;
    }
  },
};

/** Whether this is Sylo Dev (or a development bundle): read where it is used, as the native module is not there in a test. */
function isDevBuild(): boolean {
  if (typeof __DEV__ !== "undefined" && __DEV__) {
    return true;
  }
  try {
    // biome-ignore lint/style/noCommonJs: required where it is read: a Node test has no native modules
    return (require("expo-application") as { applicationId: string | null }).applicationId === DEV_APPLICATION_ID;
  } catch {
    return false;
  }
}

/** The one profile of this app's JavaScript, once Sylo Dev installs it (installBusyProfiler); undefined in every other build. */
export let busyProfile: BusyProfile | undefined;

/** Sylo Dev only: wrap the scheduling calls so a profile started later sees them all. Idempotent. */
export function installBusyProfiler(): void {
  if (busyProfile !== undefined || !isDevBuild()) {
    return;
  }
  busyProfile = new BusyProfile(enginePorts);
  busyProfile.install(globalThis as unknown as Bag);
  busyProfile.watchCommits(globalThis as unknown as Bag);
  try {
    // required here, not imported: this file is read as the app starts, and the phone's events come through this one emitter
    // biome-ignore lint/style/noCommonJs: required where it is read, as devBuild.ts does for expo-application
    const native = require("react-native") as Bag;
    busyProfile.wrapEmitter(native.DeviceEventEmitter as Bag, "event");
  } catch {
    // no react-native (a test): the scheduling calls are still wrapped
  }
}

/** Profile for `ms`, then say what it saw (also written to the log as `[busy]` lines). */
export function profileBusy(ms: number): Promise<readonly string[]> {
  const profile = busyProfile;
  if (profile === undefined) {
    return Promise.resolve(["this build does not profile"]);
  }
  profile.start();
  return new Promise((resolve) => {
    setTimeout(() => {
      const lines = busyLines(profile.stop());
      for (const line of lines) {
        // biome-ignore lint/suspicious/noConsole: the phone harness reads these from logcat
        console.log(`[busy] ${line}`);
      }
      resolve(lines);
    }, ms);
  });
}

/** The link that starts a profile from outside the app (Sylo Dev only): `adb shell am start -d "sylo-dev://busy"`, at launch or later. */
export const isBusyLink = (url: string | null | undefined): boolean => typeof url === "string" && /^[a-z-]+:\/\/busy\/?(\?.*)?$/.test(url);

/** Whether a busy link asks for the profile to begin when the app next comes to the front (`sylo-dev://busy?resume`), not now. */
export const waitsForResume = (url: string): boolean => /\?(.*&)?resume(&|=|$)/.test(url);

/**
 * Sylo Dev only: a profile on that link, so a state where the developer screen cannot open (sealed, signed out, before the first screen) can still be
 * profiled, also in the background (open the link, then leave the app). The `[busy]` lines go to the device log as from the screen. With `?resume` the
 * profile begins the next time the app comes to the front, so what a return from the background costs is measured without the link's own navigation.
 */
export function listenForBusyLink(
  link: { initial(): Promise<string | null>; listen(fn: (url: string) => void): void; moved?(fn: (front: boolean) => void): void },
  ms: number,
): void {
  if (busyProfile === undefined) {
    return;
  }
  // a link is itself a short leave and return: the profile waits for a leave that comes after the link, and begins at the return from that one
  let waits: "no" | "to leave" | "to return" = "no";
  const begin = () => {
    if (busyProfile?.isRunning === false) {
      void profileBusy(ms);
    }
  };
  link.moved?.((front) => {
    if (waits === "to leave" && !front) {
      waits = "to return";
    } else if (waits === "to return" && front) {
      waits = "no";
      begin();
    }
  });
  const run = (url: string | null) => {
    if (!isBusyLink(url)) {
      return;
    }
    if (waitsForResume(url ?? "")) {
      waits = "to leave";
      return;
    }
    begin();
  };
  link.initial().then(run, () => undefined);
  link.listen(run);
}
