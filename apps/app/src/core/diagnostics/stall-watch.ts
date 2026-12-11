// A stall of the app's JavaScript, for the log: a timer that comes 250 ms or more after the last one means nothing ran in between (the screen
// froze, or a frame was dropped many times over). A hang that repeats writes one `frame.slow` entry per 10 seconds with how many it was, so it
// shows the log what happened without filling it.
import type { AppLog } from "./app-log.ts";

export const STALL_MS = 250;
/** How often the timer ticks: a stall is seen within this much of its end. A slow tick, not a fast one: a timer that fires every few frames keeps iOS's display link awake. */
const TICK_MS = 1000;
/** A gap this long is the app having been suspended (a locked phone, a long background), not a stall: nothing was running to be late. */
const SUSPENDED_MS = 30_000;
const WRITE_EVERY_MS = 10_000;
/** A stall the page's long-task observer and the timer both see is one stall when they say so within this much of each other. */
const SAME_STALL_MS = 150;

export interface StallPorts {
  readonly log: Pick<AppLog, "record">;
  now(): number;
  /** The route the person is on, when it is known. */
  screen(): string | undefined;
  /** Whether the app is in the foreground: a timer is held in the background, and its gap on return is no stall. */
  isActive(): boolean;
  setInterval(tick: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export class StallWatch {
  readonly #ports: StallPorts;
  #timer: unknown;
  #lastTick = 0;
  #lastNote = Number.NEGATIVE_INFINITY;
  #lastWrite = Number.NEGATIVE_INFINITY;
  /** Stalls seen and not yet written, and the longest of them. */
  #count = 0;
  #longest = 0;

  constructor(ports: StallPorts) {
    this.#ports = ports;
  }

  start(): void {
    if (this.#timer !== undefined) {
      return;
    }
    this.#lastTick = this.#ports.now();
    this.#timer = this.#ports.setInterval(() => this.#tick(), TICK_MS);
  }

  stop(): void {
    if (this.#timer !== undefined) {
      this.#ports.clearInterval(this.#timer);
      this.#timer = undefined;
    }
  }

  /** The app came back to the foreground: what the timer missed while it was away is no stall. */
  resume(): void {
    this.#lastTick = this.#ports.now();
  }

  /** A stall of `ms` that another source (the page's long-task observer) saw. */
  note(ms: number): void {
    if (ms < STALL_MS) {
      return;
    }
    const now = this.#ports.now();
    const isSame = now - this.#lastNote < SAME_STALL_MS;
    this.#lastNote = now;
    if (isSame) {
      this.#longest = Math.max(this.#longest, Math.round(ms));
      return;
    }
    this.#count += 1;
    this.#longest = Math.max(this.#longest, Math.round(ms));
    this.#write(now);
  }

  #tick(): void {
    const now = this.#ports.now();
    const gap = now - this.#lastTick;
    this.#lastTick = now;
    if (!this.#ports.isActive() || gap > SUSPENDED_MS) {
      return;
    }
    // how late the tick came, not how long since the last one
    const late = gap - TICK_MS;
    if (late >= STALL_MS) {
      this.note(late);
    } else {
      // what the rate limit held back goes out once its window has passed, even if nothing stalls again
      this.#write(now);
    }
  }

  #write(now: number): void {
    if (this.#count === 0 || now - this.#lastWrite < WRITE_EVERY_MS) {
      return;
    }
    this.#lastWrite = now;
    this.#ports.log.record("frame.slow", { ms: this.#longest, count: this.#count, screen: this.#ports.screen() });
    this.#count = 0;
    this.#longest = 0;
  }
}

interface LongTaskEntry {
  readonly duration: number;
}
export type ObserverClass = new (
  callback: (list: { getEntries(): readonly LongTaskEntry[] }) => void,
) => { observe(options: { entryTypes: string[] }): void; disconnect(): void };

/** On the web, the browser's own long tasks (`PerformanceObserver`, where it has one) feed `note` too. Returns the way to stop. */
export function observeLongTasks(note: (ms: number) => void, Observer: ObserverClass | undefined): () => void {
  if (typeof Observer !== "function") {
    return () => undefined;
  }
  try {
    const observer = new Observer((list) => {
      for (const entry of list.getEntries()) {
        note(entry.duration);
      }
    });
    observer.observe({ entryTypes: ["longtask"] });
    return () => observer.disconnect();
  } catch {
    // A browser without long tasks: the timer alone watches.
    return () => undefined;
  }
}
