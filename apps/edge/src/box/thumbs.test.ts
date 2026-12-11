// The stills of cloud browser tasks' pages on your Sylo's side (the client protocol, rules 867 to 872), with the box, the keys and the tasks
// faked: nothing runs while nobody watches, a task is asked no oftener than every four seconds and one at a time, the box is never started or
// asked while it is busy, only a sealed envelope is kept and sent, a refusal keeps the old still, and stills go with their thread and their day.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { BrowserAnswer, BrowserCall } from "@sylo/cli/context";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { BOX_MAX_THUMB_WIDTH, BOX_STILL_MINOR, STILL_PART_BYTES } from "@sylo/protocol/box/ops";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import {
  MAX_THUMB_RUNS,
  MAX_THUMB_SEALED_BYTES,
  STILL_KEPT_MS,
  STILL_KEPT_RUNS,
  STILLS_PER_MINUTE,
  THUMB_EVERY_MS,
  THUMB_KEPT_MS,
  THUMBS_PER_MINUTE,
  unpackStill,
} from "@sylo/protocol/client/thumbs";
import { describe, expect, it } from "vitest";
import type { LogFields } from "../log.ts";
import { syloStub } from "../sylo.ts";
import { fakeJpeg } from "./still-fixture.ts";
import { BoxThumbs, STILL_LAST_MS, THUMB_TABLES, THUMB_TICK_MS } from "./thumbs.ts";

const NOW = Date.UTC(2026, 9, 23, 12);
/** The mark in a picture's bytes that must never be seen in the clear. */
const MARK = "MYSECRET";

interface Timer {
  readonly at: number;
  readonly run: () => void;
  cancelled: boolean;
}

/** The weight of a page with something on it, in bytes, at the small sizes the box takes. */
const PAINTED = 6000;
/** The same for a page at near full size. */
const FULL_PAINTED = 24_000;

function stillText(window: string, w = 128, h = 90): string {
  return JSON.stringify({ window, tab: "t1", w, h, type: "jpeg", data: encodeBase64url(fakeJpeg(w, h, MARK, PAINTED)) });
}

class World {
  clock = NOW;
  readonly timers: Timer[] = [];
  readonly calls: BrowserCall[] = [];
  readonly signals: (AbortSignal | undefined)[] = [];
  readonly frames: { readonly socket: WebSocket; readonly frame: ServerFrame }[] = [];
  readonly logs: { readonly event: string; readonly fields: LogFields }[] = [];
  tasks: { runId: string; thread?: string; window?: string | null; waiting?: boolean }[] = [{ runId: "run-a", thread: "th-1", window: "w2" }];
  connected = true;
  idle = true;
  endpoint: { start: string } | undefined = { start: "s1" };
  keys: boolean = true;
  minor: number | undefined = 18;
  answer: (call: BrowserCall) => BrowserAnswer = (call) => ({ outcome: "done", text: stillText(String(call.args.window ?? "w1")) });
  /** Held open to keep a call waiting for its turn in the box's line, before it goes out. */
  turn: Promise<void> | undefined;
  /** Held open to keep a call in flight. */
  gate: Promise<void> | undefined;
  readonly companions = new Set<WebSocket>();
  readonly granted = new Set<WebSocket>();
  /** The connections the socket attachments mark as having stills on; a fresh BoxThumbs finds them as a woken Sylo would. */
  readonly marked = new Set<WebSocket>();
  sealedBytes = 40;
  /** The tasks whose record has gone (their thread erased, their days passed): no longer listed. */
  readonly gone = new Set<string>();
  /** The host the tasks say the page was on. */
  host: string | undefined = "news.example.com";

  socket(): WebSocket {
    return {} as WebSocket;
  }

  thumbs(sql: SqlStorage): BoxThumbs {
    return new BoxThumbs({
      sql,
      box: { endpoint: () => this.endpoint as never },
      bridge: {
        browser: () => ({
          call: async (call, options) => {
            this.calls.push(call);
            this.signals.push(options?.signal);
            const stopped = new Promise<void>((_, fail) => options?.signal?.addEventListener("abort", () => fail(new Error("aborted")), { once: true }));
            await Promise.race([this.turn, stopped]);
            options?.sent?.();
            await Promise.race([
              this.gate,
              new Promise<void>((_, fail) => options?.signal?.addEventListener("abort", () => fail(new Error("aborted")), { once: true })),
            ]);
            return this.answer(call);
          },
        }),
        ended: () => undefined,
        get connected() {
          return world.connected;
        },
        get idle() {
          return world.idle;
        },
        get minor() {
          return world.minor;
        },
      },
      tasks: {
        hostOf: () => this.host,
        working: () =>
          this.tasks.map(({ runId, thread, waiting }) => ({ runId, ...(thread === undefined ? {} : { thread }), ...(waiting === true ? { waiting } : {}) })),
        windowOf: (runId) => {
          const task = this.tasks.find((each) => each.runId === runId);
          if (task === undefined || task.window === null) {
            return undefined;
          }
          return task.window === undefined ? {} : { window: task.window };
        },
        threadOf: (runId) => this.tasks.find((each) => each.runId === runId)?.thread,
      },
      listed: (runId) => !this.gone.has(runId),
      watching: () => [...this.marked],
      mark: (socket, on) => void (on ? this.marked.add(socket) : this.marked.delete(socket)),
      held: () => this.keys,
      // A stand-in for the core's seal: every byte changed under a key, so nothing of the picture reads in the clear.
      seal: (context, picture) =>
        this.keys
          ? Uint8Array.from([...new TextEncoder().encode(context.id), 0, ...picture, ...new Array<number>(this.sealedBytes).fill(7)].map((byte) => byte ^ 0xa5))
          : undefined,
      send: (socket, frame) => this.frames.push({ socket, frame }),
      allowed: (socket) => !this.companions.has(socket) || this.granted.has(socket),
      log: (event, fields) => this.logs.push({ event, fields }),
      failed: (error) => {
        throw error;
      },
      now: () => this.clock,
      later: (ms, run) => {
        const timer: Timer = { at: this.clock + ms, run, cancelled: false };
        this.timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    });
  }

  live(): Timer[] {
    return this.timers.filter((timer) => !timer.cancelled);
  }

  /** Time passes `ms`, and the timer that is due fires. */
  async advance(ms: number): Promise<void> {
    this.clock += ms;
    for (const timer of this.live().filter((each) => each.at <= this.clock)) {
      timer.cancelled = true;
      timer.run();
    }
    await settle();
  }

  thumbFrames(socket?: WebSocket): Extract<ServerFrame, { type: "thumb" }>[] {
    return this.frames.flatMap((sent) => (sent.frame.type === "thumb" && (socket === undefined || sent.socket === socket) ? [sent.frame] : []));
  }
}

let world = new World();

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) {
    await Promise.resolve();
  }
}

async function inObject(name: string, body: (sql: SqlStorage) => Promise<void>): Promise<void> {
  world = new World();
  await runInDurableObject(syloStub(env, `thumbs-${name}.main`), async (_instance, state) => body(state.storage.sql));
}

function clearRows(sql: SqlStorage): string {
  return sql
    .exec(`SELECT * FROM ${THUMB_TABLES[0]}`)
    .toArray()
    .flatMap((row) =>
      Object.values(row).map((value) =>
        value instanceof ArrayBuffer ? [...new Uint8Array(value)].map((byte) => String.fromCharCode(byte)).join("") : String(value),
      ),
    )
    .join("\n");
}

describe("watching", () => {
  it("runs no timer and asks nothing while nobody has stills on, and stops with the last that does", async () => {
    await inObject("watch", async (sql) => {
      const thumbs = world.thumbs(sql);
      expect(world.live()).toHaveLength(0);
      await world.advance(60_000);
      expect(world.calls).toHaveLength(0);
      const [one, two] = [world.socket(), world.socket()];
      thumbs.watch(one, true);
      thumbs.watch(two, true);
      thumbs.watch(one, true);
      expect(world.live()).toHaveLength(1);
      thumbs.watch(one, false);
      expect(world.live()).toHaveLength(1);
      thumbs.closed(two);
      world.marked.delete(two);
      expect(world.live()).toHaveLength(0);
      expect(thumbs.watched).toBe(false);
      await world.advance(60_000);
      expect(world.calls).toHaveLength(0);
    });
  });

  it("runs no timer while no task works in the box, and wake starts it with a task or in a Sylo that woke with connections marked", async () => {
    await inObject("sleep", async (sql) => {
      const thumbs = world.thumbs(sql);
      const tasks = world.tasks;
      world.tasks = [];
      thumbs.watch(world.socket(), true);
      await world.advance(10_000);
      expect(world.live()).toHaveLength(0);
      expect(world.calls).toHaveLength(0);
      world.tasks = tasks;
      thumbs.wake();
      expect(world.live()).toHaveLength(1);
      // A woken Sylo has a new object and the marks on its sockets: it takes the stills up again.
      const woken = world.thumbs(sql);
      expect(woken.watched).toBe(true);
      woken.wake();
      expect(world.live().length).toBeGreaterThan(0);
    });
  });

  it("asks a working task's window for a still, seals it, keeps only the envelope and sends it to every connection that has stills on", async () => {
    await inObject("seal", async (sql) => {
      const thumbs = world.thumbs(sql);
      const [one, two, away] = [world.socket(), world.socket(), world.socket()];
      thumbs.watch(one, true);
      thumbs.watch(two, true);
      await world.advance(THUMB_TICK_MS);
      expect(world.calls).toEqual([{ op: "window_thumb", args: { window: "w2" } }]);
      const sent = world.thumbFrames();
      expect(sent).toHaveLength(2);
      expect(world.thumbFrames(one)).toEqual(world.thumbFrames(two));
      expect(world.thumbFrames(away)).toEqual([]);
      expect(sent[0]).toMatchObject({ type: "thumb", runId: "run-a", at: NOW + THUMB_TICK_MS, w: 128, h: 90 });
      expect(clearRows(sql)).not.toContain("MYSECRET");
      const stored = sql.exec("SELECT sealed FROM box_thumbs").toArray()[0]?.sealed;
      expect(stored instanceof ArrayBuffer ? encodeBase64url(new Uint8Array(stored)) : undefined).toBe(sent[0]?.sealed);
      const row = sql.exec("SELECT run, thread, at, kept_until FROM box_thumbs").toArray();
      expect(row).toEqual([{ run: "run-a", thread: "th-1", at: NOW + THUMB_TICK_MS, kept_until: NOW + THUMB_TICK_MS + THUMB_KEPT_MS }]);
      // Content-free: a size and a duration, never the picture, the window or the thread.
      const kept = world.logs.find((entry) => entry.fields.step === "kept");
      expect(kept?.fields).toMatchObject({ why: "watch", watchers: 2 });
      expect(JSON.stringify(world.logs)).not.toMatch(/MYSECRET|run-a|th-1|w2/);
      // A periodic still is not a page still: nothing of it is kept for a device that asks for one.
      expect(sql.exec("SELECT run FROM box_stills").toArray()).toEqual([]);
    });
  });

  it("asks a task at most every four seconds, and the task longest without one first, one call at a time", async () => {
    await inObject("rate", async (sql) => {
      world.tasks = [
        { runId: "run-a", window: "w1" },
        { runId: "run-b", window: "w2" },
      ];
      const thumbs = world.thumbs(sql);
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS);
      await world.advance(THUMB_TICK_MS);
      expect(world.calls.map((call) => call.args.window)).toEqual(["w1", "w2"]);
      await world.advance(THUMB_TICK_MS);
      await world.advance(THUMB_TICK_MS);
      expect(world.calls).toHaveLength(2);
      await world.advance(THUMB_TICK_MS);
      expect(world.calls.map((call) => call.args.window)).toEqual(["w1", "w2", "w1"]);
      expect(THUMB_EVERY_MS).toBe(4000);
      // Never two at once: a call still out holds every other.
      let release: () => void = () => undefined;
      world.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await world.advance(THUMB_TICK_MS);
      await world.advance(THUMB_TICK_MS);
      await world.advance(THUMB_TICK_MS);
      expect(world.calls).toHaveLength(4);
      release();
      await settle();
    });
  });

  it("is sent the stills it keeps, newest first, when it turns them on, and not again while they stay on; a browser without the grant hears none", async () => {
    await inObject("kept", async (sql) => {
      world.tasks = [
        { runId: "run-a", window: "w1" },
        { runId: "run-b", window: "w2" },
      ];
      const thumbs = world.thumbs(sql);
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS);
      await world.advance(THUMB_TICK_MS);
      world.frames.length = 0;
      const [late, again, browser, granted] = [world.socket(), world.socket(), world.socket(), world.socket()];
      world.companions.add(browser);
      world.companions.add(granted);
      world.granted.add(granted);
      thumbs.watch(late, true);
      thumbs.watch(late, true);
      thumbs.watch(browser, true);
      thumbs.watch(granted, true);
      expect(world.thumbFrames(late).map((frame) => frame.runId)).toEqual(["run-b", "run-a"]);
      expect(world.thumbFrames(browser)).toEqual([]);
      expect(world.thumbFrames(granted)).toHaveLength(2);
      thumbs.watch(again, false);
      expect(world.thumbFrames(again)).toEqual([]);
    });
  });
});

describe("a box that is not there to ask", () => {
  it("is never asked while it is parked, not connected, busy with a task's call, too old, or the keys aren't held", async () => {
    await inObject("skip", async (sql) => {
      const thumbs = world.thumbs(sql);
      thumbs.watch(world.socket(), true);
      for (const [name, set, restore] of [
        ["parked", () => (world.endpoint = undefined), () => (world.endpoint = { start: "s1" })],
        ["not connected", () => (world.connected = false), () => (world.connected = true)],
        ["busy", () => (world.idle = false), () => (world.idle = true)],
        ["old", () => (world.minor = 17), () => (world.minor = 18)],
        ["no keys", () => (world.keys = false), () => (world.keys = true)],
      ] as const) {
        set();
        await world.advance(THUMB_EVERY_MS);
        expect(world.calls, name).toHaveLength(0);
        restore();
      }
      // A task with no window yet, and no task working in the box, are not asked for either.
      world.tasks = [];
      await world.advance(THUMB_EVERY_MS);
      world.tasks = [{ runId: "run-a", window: null }];
      await world.advance(THUMB_EVERY_MS);
      expect(world.calls).toHaveLength(0);
      world.tasks = [{ runId: "run-a", thread: "th-1", window: "w2" }];
      thumbs.wake();
      await world.advance(THUMB_TICK_MS);
      expect(world.calls).toHaveLength(1);
    });
  });

  it("keeps the old still and sends nothing when the box refuses or fails, and does not ask again within the four seconds", async () => {
    await inObject("refused", async (sql) => {
      const thumbs = world.thumbs(sql);
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS);
      expect(world.thumbFrames()).toHaveLength(1);
      const kept = sql.exec("SELECT at FROM box_thumbs").toArray();
      for (const answer of [
        { outcome: "refused", code: "secret_field" },
        { outcome: "refused", code: "person_active" },
        { outcome: "failed", code: "too_large" },
        { outcome: "lost" },
        { outcome: "done", text: "not a still" },
      ] as const) {
        world.answer = () => answer;
        const before = world.calls.length;
        await world.advance(THUMB_EVERY_MS);
        expect(world.calls).toHaveLength(before + 1);
        await world.advance(THUMB_TICK_MS);
        expect(world.calls).toHaveLength(before + 1);
      }
      expect(world.thumbFrames()).toHaveLength(1);
      expect(sql.exec("SELECT at FROM box_thumbs").toArray()).toEqual(kept);
      expect(world.logs.filter((entry) => entry.fields.step === "none").map((entry) => entry.fields.code ?? entry.fields.outcome)).toEqual([
        "secret_field",
        "person_active",
        "too_large",
        "lost",
        "unreadable",
      ]);
    });
  });

  it("keeps nothing it cannot seal or that is bigger than a sealed still may be", async () => {
    await inObject("size", async (sql) => {
      const thumbs = world.thumbs(sql);
      thumbs.watch(world.socket(), true);
      world.sealedBytes = MAX_THUMB_SEALED_BYTES;
      await world.advance(THUMB_TICK_MS);
      expect(world.thumbFrames()).toHaveLength(0);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
      expect(world.logs.at(-1)?.fields).toMatchObject({ step: "none", outcome: "too_large" });
    });
  });
});

describe("a task's last still", () => {
  it("is taken as the task ends with nobody watching, once, and with no timer left running", async () => {
    await inObject("last", async (sql) => {
      const thumbs = world.thumbs(sql);
      await thumbs.last("run-a", { window: "w2" });
      expect(world.calls).toEqual([{ op: "window_thumb", args: { window: "w2", width: BOX_MAX_THUMB_WIDTH } }]);
      expect(sql.exec("SELECT run, thread FROM box_thumbs").toArray()).toEqual([{ run: "run-a", thread: "th-1" }]);
      expect(world.live()).toHaveLength(0);
      expect(world.logs.find((entry) => entry.fields.step === "kept")?.fields).toMatchObject({ why: "end", watchers: 0 });
    });
  });

  it("asks the first window by no window, waits behind a still under way, and takes none from a box that isn't there or without keys", async () => {
    await inObject("last2", async (sql) => {
      const thumbs = world.thumbs(sql);
      await thumbs.last("run-a", {});
      expect(world.calls).toEqual([{ op: "window_thumb", args: { width: BOX_MAX_THUMB_WIDTH } }]);
      world.idle = false;
      await thumbs.last("run-a", {});
      expect(world.calls).toHaveLength(2);
      world.endpoint = undefined;
      await thumbs.last("run-a", {});
      world.endpoint = { start: "s1" };
      world.keys = false;
      await thumbs.last("run-a", {});
      expect(world.calls).toHaveLength(2);
    });
  });
});

describe("a task that has read no page of its own", () => {
  it("is not pictured while it works, nor at its end, in the box's first window: it may still show the page of the task before it", async () => {
    await inObject("nopage", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.host = undefined;
      // the first window is named by no window
      world.tasks = [{ runId: "run-a", thread: "th-1" }];
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS * 3);
      expect(world.calls).toEqual([]);
      await thumbs.last("run-a", {});
      expect(world.calls).toEqual([]);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
      expect(world.logs.find((entry) => entry.fields.outcome === "no_page")?.fields).toMatchObject({ step: "none", why: "end" });
      // once it has read a page the next round pictures it
      world.host = "news.example.com";
      await world.advance(THUMB_TICK_MS * 2);
      expect(world.calls).toEqual([{ op: "window_thumb", args: {} }]);
    });
  });

  it("is not pictured once while it waits on the person either, until it has read a page", async () => {
    await inObject("nopagewait", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.host = undefined;
      world.tasks = [{ runId: "run-a", thread: "th-1", waiting: true }];
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS);
      expect(world.calls).toEqual([]);
      world.host = "news.example.com";
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS);
      expect(world.calls.map((call) => call.op)).toEqual(["window_thumb"]);
    });
  });

  it("is pictured in a window of its own before it has read a page: that window was made for it", async () => {
    await inObject("ownwindow", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.host = undefined;
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS * 2);
      expect(world.calls).toEqual([{ op: "window_thumb", args: { window: "w2" } }]);
      await thumbs.last("run-a", { window: "w2" });
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([{ run: "run-a" }]);
    });
  });
});

describe("a task's last still of a page that has not painted", () => {
  it("never takes the place of a picture of the task that is kept, and is kept when it is the only one", async () => {
    await inObject("blank", async (sql) => {
      const thumbs = world.thumbs(sql);
      const flat = (window: string): string =>
        JSON.stringify({ window, tab: "t1", w: 128, h: 90, type: "jpeg", data: encodeBase64url(fakeJpeg(128, 90, "FLAT")) });
      // a page with something on it is kept while the task works
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS * 2);
      const before = sql.exec("SELECT at, w FROM box_thumbs WHERE run = 'run-a'").toArray();
      expect(before).toHaveLength(1);
      // the end finds the page flat: the picture kept stays
      world.answer = (call) => ({ outcome: "done", text: flat(String(call.args.window)) });
      await thumbs.last("run-a", { window: "w2" });
      expect(sql.exec("SELECT at, w FROM box_thumbs WHERE run = 'run-a'").toArray()).toEqual(before);
      expect(world.logs.some((entry) => entry.fields.outcome === "blank")).toBe(true);
      // nor does the page still of the end fall back to the flat one while the painted thumb is kept
      expect(sql.exec("SELECT run FROM box_stills").toArray()).toEqual([]);
      // with none kept, the flat one is the task's (the device decides what to show of it)
      sql.exec("DELETE FROM box_thumbs");
      await thumbs.last("run-a", { window: "w2" });
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([{ run: "run-a" }]);
    });
  });
});

describe("a task's last still that the box could not take", () => {
  /** Asks for a last still and lets the pause before a second try pass. */
  async function ending(thumbs: BoxThumbs): Promise<void> {
    const done = thumbs.last("run-a", { window: "w2" });
    await settle();
    await world.advance(300);
    await done;
  }

  it("is asked for once more when the box failed it or the page changed as it was taken, and the second is kept", async () => {
    await inObject("again", async (sql) => {
      for (const first of [{ outcome: "failed", code: "failed" }, { outcome: "refused", code: "changed" }, { outcome: "lost" }] as const) {
        const thumbs = world.thumbs(sql);
        sql.exec("DELETE FROM box_thumbs");
        world.calls.length = 0;
        world.logs.length = 0;
        world.answer = (call) => (world.calls.length === 1 ? first : { outcome: "done", text: stillText(String(call.args.window)) });
        await ending(thumbs);
        expect(world.calls, first.outcome).toHaveLength(2);
        expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([{ run: "run-a" }]);
        expect(world.logs.map((entry) => entry.fields.step)).toEqual(["again", "kept"]);
      }
    });
  });

  it("is asked at the widest width the box takes, and again at its default for a page too busy to fit the limit; a periodic still stays at the default", async () => {
    await inObject("width", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.answer = (call) =>
        world.calls.length === 1 ? { outcome: "failed", code: "too_large" } : { outcome: "done", text: stillText(String(call.args.window)) };
      await ending(thumbs);
      expect(world.calls).toEqual([
        { op: "window_thumb", args: { window: "w2", width: BOX_MAX_THUMB_WIDTH } },
        { op: "window_thumb", args: { window: "w2" } },
      ]);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([{ run: "run-a" }]);
      // any other second try keeps the width
      world.calls.length = 0;
      world.answer = (call) =>
        world.calls.length === 1 ? { outcome: "failed", code: "failed" } : { outcome: "done", text: stillText(String(call.args.window)) };
      await ending(thumbs);
      expect(world.calls.map((call) => call.args.width)).toEqual([BOX_MAX_THUMB_WIDTH, BOX_MAX_THUMB_WIDTH]);
    });
  });

  it("is asked for twice at most, and not at all again for a page the box refuses for what it holds", async () => {
    await inObject("twice", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.answer = () => ({ outcome: "failed", code: "failed" });
      await ending(thumbs);
      expect(world.calls).toHaveLength(2);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
      expect(world.logs.map((entry) => [entry.fields.step, entry.fields.code])).toEqual([
        ["again", "failed"],
        ["none", "failed"],
      ]);
      world.calls.length = 0;
      world.answer = () => ({ outcome: "refused", code: "secret_field" });
      await thumbs.last("run-a", { window: "w2" });
      expect(world.calls).toHaveLength(1);
    });
  });

  it("is not asked for again once too little of its budget is left, and a periodic still is never asked for twice", async () => {
    await inObject("budget", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.answer = () => {
        world.clock += 2500;
        return { outcome: "failed", code: "failed" };
      };
      await thumbs.last("run-a", { window: "w2" });
      expect(world.calls).toHaveLength(1);
      world.calls.length = 0;
      world.answer = () => ({ outcome: "failed", code: "failed" });
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS);
      await world.advance(1000);
      expect(world.calls).toHaveLength(1);
    });
  });

  it("says in the log why a task that ended keeps no last page: no keys, a box that is not there, or its thread erased", async () => {
    await inObject("why", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.keys = false;
      await thumbs.last("run-a", { window: "w2" });
      world.keys = true;
      world.endpoint = undefined;
      await thumbs.last("run-a", { window: "w2" });
      world.endpoint = { start: "s1" };
      thumbs.erased("th-1");
      await thumbs.last("run-a", { window: "w2" }, "th-1");
      expect(world.calls).toHaveLength(0);
      expect(world.logs.filter((entry) => entry.fields.step === "none").map((entry) => entry.fields.outcome)).toEqual(["keys", "box", "erased"]);
    });
  });
});

describe("what is kept", () => {
  it("goes with its thread, with its task, after 24 hours, and past the most tasks kept the oldest first", async () => {
    await inObject("purge", async (sql) => {
      const thumbs = world.thumbs(sql);
      await thumbs.last("run-a", { window: "w2" });
      world.tasks = [{ runId: "run-b" }];
      await world.advance(1000);
      await thumbs.last("run-b", {});
      expect(sql.exec("SELECT run FROM box_thumbs ORDER BY run").toArray()).toEqual([{ run: "run-a" }, { run: "run-b" }]);
      thumbs.erased("th-1");
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([{ run: "run-b" }]);
      sql.exec("DELETE FROM box_thumbs");
      await thumbs.last("run-b", {});
      await world.advance(THUMB_KEPT_MS - 1000);
      thumbs.sweep();
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toHaveLength(1);
      await world.advance(1000);
      thumbs.sweep();
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
      for (let index = 0; index < MAX_THUMB_RUNS + 3; index++) {
        world.tasks = [{ runId: `run-${index}`, window: "w1" }];
        await world.advance(10);
        await thumbs.last(`run-${index}`, { window: "w1" });
      }
      const runs = sql.exec("SELECT run FROM box_thumbs ORDER BY at").toArray();
      expect(runs).toHaveLength(MAX_THUMB_RUNS);
      expect(runs[0]).toEqual({ run: "run-3" });
    });
  });
});

describe("what a review found", () => {
  it("keeps the thread of a task whose end finds it gone from the live runs, so its thread's erasure takes its last still", async () => {
    await inObject("thread", async (sql) => {
      const thumbs = world.thumbs(sql);
      thumbs.launched("run-a");
      // The loop has dropped the run before the end hook runs: no thread to read.
      world.tasks = [];
      await thumbs.last("run-a", { window: "w2" });
      expect(sql.exec("SELECT run, thread FROM box_thumbs").toArray()).toEqual([{ run: "run-a", thread: "th-1" }]);
      thumbs.erased("th-1");
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
    });
  });

  it("takes the thread of a task reloaded after a restart from its end, which never saw it launched, so its erasure still takes the last still and stops a late one", async () => {
    await inObject("restart", async (sql) => {
      const thumbs = world.thumbs(sql);
      // No `launched` (a waiting task the loop reloaded) and no live run: only the end knows the thread.
      world.tasks = [];
      await thumbs.last("run-a", { window: "w2" }, "th-1");
      expect(sql.exec("SELECT run, thread FROM box_thumbs").toArray()).toEqual([{ run: "run-a", thread: "th-1" }]);
      thumbs.erased("th-1");
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
      const before = world.calls.length;
      await thumbs.last("run-a", { window: "w2" }, "th-1");
      expect(world.calls).toHaveLength(before);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
    });
  });

  it("drops a last still that lands after its thread was erased, and takes none for a thread already erased", async () => {
    await inObject("erased", async (sql) => {
      const thumbs = world.thumbs(sql);
      let release: () => void = () => undefined;
      world.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const taking = thumbs.last("run-a", { window: "w2" });
      await settle();
      // The erasure finds no row yet: the picture is still on its way from the box.
      thumbs.erased("th-1");
      release();
      await taking;
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
      expect(world.logs.some((entry) => entry.fields.step === "none" && entry.fields.outcome === "erased")).toBe(true);
      // And a task that ends after its thread is gone is not asked for a picture at all.
      world.gate = undefined;
      const before = world.calls.length;
      await thumbs.last("run-a", { window: "w2" });
      expect(world.calls).toHaveLength(before);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
    });
  });

  it("keeps an earlier still's thread when a later one is taken with none", async () => {
    await inObject("thread2", async (sql) => {
      const thumbs = world.thumbs(sql);
      await thumbs.last("run-a", { window: "w2" });
      world.tasks = [];
      await world.advance(1000);
      await thumbs.last("run-a", { window: "w2" });
      expect(sql.exec("SELECT thread FROM box_thumbs").toArray()).toEqual([{ thread: "th-1" }]);
    });
  });

  it("runs no timer for a box that is parked, not there, too old or without keys, and wake starts it once all are so", async () => {
    await inObject("quiet", async (sql) => {
      const thumbs = world.thumbs(sql);
      thumbs.watch(world.socket(), true);
      expect(world.live()).toHaveLength(1);
      world.endpoint = undefined;
      await world.advance(THUMB_TICK_MS);
      expect(world.live()).toHaveLength(0);
      for (const [set, restore] of [
        [() => (world.connected = false), () => (world.connected = true)],
        [() => (world.minor = 17), () => (world.minor = 18)],
        [() => (world.keys = false), () => (world.keys = true)],
      ] as const) {
        set();
        thumbs.wake();
        expect(world.live()).toHaveLength(0);
        restore();
      }
      world.endpoint = { start: "s1" };
      thumbs.wake();
      expect(world.live()).toHaveLength(1);
    });
  });

  it("runs no timer for a Sylo whose tasks all wait on the person, pictures such a task once for a screen that shows it, and wake arms the timer when one works again", async () => {
    await inObject("waiting", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.tasks = [{ runId: "run-a", thread: "th-1", window: "w2", waiting: true }];
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS * 3);
      expect(world.live()).toHaveLength(0);
      // Once, because it has no still yet; a second screen finds the kept one and asks nothing.
      expect(world.calls).toHaveLength(1);
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS);
      expect(world.calls).toHaveLength(1);
      world.tasks = [{ runId: "run-a", thread: "th-1", window: "w2" }];
      thumbs.wake();
      await world.advance(THUMB_EVERY_MS);
      expect(world.calls).toHaveLength(2);
    });
  });

  it("lets go of stills past their day when it wakes, with nobody watching and no task ending", async () => {
    await inObject("sweep", async (sql) => {
      const first = world.thumbs(sql);
      await first.last("run-a", { window: "w2" });
      world.clock += THUMB_KEPT_MS + 1;
      world.thumbs(sql);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
    });
  });

  it("hears a connection's thumbs on only so many times a minute, and sends the kept stills each time it is heard", async () => {
    await inObject("limit", async (sql) => {
      const thumbs = world.thumbs(sql);
      await thumbs.last("run-a", { window: "w2" });
      const socket = world.socket();
      for (let turn = 0; turn < THUMBS_PER_MINUTE + 5; turn++) {
        thumbs.watch(socket, true);
        thumbs.watch(socket, false);
      }
      expect(world.thumbFrames(socket)).toHaveLength(THUMBS_PER_MINUTE);
      expect(world.logs.filter((entry) => entry.fields.step === "limited")).toHaveLength(5);
      await world.advance(61_000);
      thumbs.watch(socket, true);
      expect(world.thumbFrames(socket)).toHaveLength(THUMBS_PER_MINUTE + 1);
    });
  });

  it("cuts a periodic still short when its task ends, so the window's close waits for the last one only", async () => {
    await inObject("cut", async (sql) => {
      const thumbs = world.thumbs(sql);
      let release: () => void = () => undefined;
      world.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS);
      expect(world.calls).toHaveLength(1);
      expect(world.signals[0]?.aborted).toBe(false);
      const ending = thumbs.last("run-a", { window: "w2" });
      await settle();
      expect(world.signals[0]?.aborted).toBe(true);
      release();
      await ending;
      expect(world.calls).toHaveLength(2);
      expect(world.thumbFrames()).toHaveLength(1);
    });
  });

  it("logs the box's code as the calls' log has it, and a code it should not send as other; bytes that are no JPEG of the size said are no still", async () => {
    await inObject("codes", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.answer = () => ({ outcome: "refused", code: "made up" as never });
      await thumbs.last("run-a", { window: "w2" });
      world.answer = () => ({ outcome: "refused", code: "secret_field" });
      await thumbs.last("run-a", { window: "w2" });
      world.answer = () => ({
        outcome: "done",
        text: JSON.stringify({ window: "w2", tab: "t1", w: 128, h: 90, type: "jpeg", data: encodeBase64url(new TextEncoder().encode("<svg/>")) }),
      });
      await thumbs.last("run-a", { window: "w2" });
      const none = world.logs.filter((entry) => entry.fields.step === "none").map((entry) => entry.fields);
      expect(none.map((fields) => fields.code ?? fields.outcome)).toEqual(["other", "secret_field", "unreadable"]);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
    });
  });
});

describe("the last still waits for its turn in a busy box line", () => {
  it("counts its 3.5 seconds from when it goes out, not from when it queued, and says how long it waited", async () => {
    await inObject("turn", async (sql) => {
      const thumbs = world.thumbs(sql);
      let open: () => void = () => undefined;
      world.turn = new Promise<void>((resolve) => {
        open = resolve;
      });
      world.idle = false;
      const ending = thumbs.last("run-a", { window: "w2" });
      await settle();
      expect(world.calls).toHaveLength(1);
      // Well past the 3.5 seconds it has once it is out, and still waiting for its turn behind a page load.
      await world.advance(20_000);
      expect(world.signals[0]?.aborted).toBe(false);
      open();
      await settle();
      expect(world.signals[0]?.aborted).toBe(false);
      await ending;
      expect(world.thumbFrames()).toHaveLength(0);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toHaveLength(1);
      expect(world.logs.at(-1)).toEqual({ event: "box.thumb", fields: expect.objectContaining({ step: "kept", why: "end", waited_ms: 20_000 }) });
    });
  });

  it("gives a still the box never answers up 3.5 seconds after it went out", async () => {
    await inObject("sent", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.gate = new Promise<void>(() => undefined);
      const ending = thumbs.last("run-a", { window: "w2" });
      await settle();
      await world.advance(3_400);
      expect(world.signals[0]?.aborted).toBe(false);
      await world.advance(200);
      expect(world.signals[0]?.aborted).toBe(true);
      await ending;
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
      expect(world.logs.at(-1)).toEqual({
        event: "box.thumb",
        fields: { step: "none", why: "end", outcome: "lost", waited_ms: 0, busy: false },
      });
    });
  });

  it("gives up a still that never gets its turn after 35 seconds, and logs that the line was busy", async () => {
    await inObject("never", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.turn = new Promise<void>(() => undefined);
      world.idle = false;
      const ending = thumbs.last("run-a", { window: "w2" });
      await settle();
      await world.advance(34_900);
      expect(world.signals[0]?.aborted).toBe(false);
      await world.advance(200);
      expect(world.signals[0]?.aborted).toBe(true);
      await ending;
      expect(world.logs.at(-1)).toEqual({
        event: "box.thumb",
        fields: { step: "none", why: "end", outcome: "lost", waited_ms: 35_100, busy: true },
      });
    });
  });

  it("keeps a periodic still to its 4 seconds in all even when it queued most of them before it went out", async () => {
    await inObject("watch-late", async (sql) => {
      const thumbs = world.thumbs(sql);
      let open: () => void = () => undefined;
      world.turn = new Promise<void>((resolve) => {
        open = resolve;
      });
      world.gate = new Promise<void>(() => undefined);
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS);
      await world.advance(3_000);
      open();
      await settle();
      await world.advance(900);
      expect(world.signals[0]?.aborted).toBe(false);
      await world.advance(200);
      expect(world.signals[0]?.aborted).toBe(true);
    });
  });

  it("asks again for a last still that failed even when another task's call took the line meanwhile, within the same 35 seconds", async () => {
    await inObject("retry-queue", async (sql) => {
      const thumbs = world.thumbs(sql);
      let open: () => void = () => undefined;
      let asked = 0;
      world.answer = (call) => {
        asked += 1;
        if (asked === 1) {
          // The line is taken by a page load before the second ask is made.
          world.turn = new Promise<void>((resolve) => {
            open = resolve;
          });
          return { outcome: "failed", code: "failed" };
        }
        return { outcome: "done", text: stillText(String(call.args.window ?? "w1")) };
      };
      const ending = thumbs.last("run-a", { window: "w2" });
      await settle();
      await world.advance(300);
      await world.advance(10_000);
      expect(world.calls).toHaveLength(2);
      expect(world.signals[1]?.aborted).toBe(false);
      open();
      await ending;
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toHaveLength(1);
    });
  });

  it("asks a periodic still no longer than before: 4 seconds in all, from the start", async () => {
    await inObject("watch-wait", async (sql) => {
      const thumbs = world.thumbs(sql);
      world.turn = new Promise<void>(() => undefined);
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS);
      expect(world.calls).toHaveLength(1);
      await world.advance(3_900);
      expect(world.signals[0]?.aborted).toBe(false);
      await world.advance(200);
      expect(world.signals[0]?.aborted).toBe(true);
    });
  });
});

/** What a page still seals, taken out of the stand-in seal: the host and the picture. */
function openStill(sql: SqlStorage, run: string): { host: string; picture: Uint8Array; w: number } | undefined {
  const row = sql.exec("SELECT w, sealed FROM box_stills WHERE run = ?", run).toArray()[0];
  if (row === undefined || !(row.sealed instanceof ArrayBuffer)) {
    return undefined;
  }
  const clear = [...new Uint8Array(row.sealed)].map((byte) => byte ^ 0xa5);
  const packed = Uint8Array.from(clear.slice(clear.indexOf(0) + 1, clear.length - world.sealedBytes));
  const opened = unpackStill(packed);
  return opened === undefined ? undefined : { ...opened, w: Number(row.w) };
}

describe("a task's page still at near full size", () => {
  const FullW = 768;
  const FullH = 1536;
  let picture = fakeJpeg(FullW, FullH, "FULLPAGE", FULL_PAINTED);

  /** A box of the stills' minor: the small picture, then the page at near full size in as many parts as its bytes need. */
  function boxOfStills(options: { still?: (call: BrowserCall) => BrowserAnswer; part?: (call: BrowserCall) => BrowserAnswer } = {}): void {
    world.minor = BOX_STILL_MINOR;
    picture = fakeJpeg(FullW, FullH, "FULLPAGE", FULL_PAINTED);
    world.answer = (call) => {
      switch (call.op) {
        case "window_still":
          return (
            options.still?.(call) ?? {
              outcome: "done",
              text: JSON.stringify({
                window: String(call.args.window ?? "w1"),
                tab: "t1",
                w: FullW,
                h: FullH,
                still: "s1",
                size: picture.length,
                parts: Math.ceil(picture.length / STILL_PART_BYTES),
              }),
            }
          );
        case "still_part":
          return (
            options.part?.(call) ?? {
              outcome: "done",
              text: encodeBase64url(picture.slice((Number(call.args.part) - 1) * STILL_PART_BYTES, Number(call.args.part) * STILL_PART_BYTES)),
            }
          );
        default:
          return { outcome: "done", text: stillText(String(call.args.window ?? "w1")) };
      }
    };
  }

  it("is taken after the small one, in its parts, and kept with the host the task was on and no word of it in the clear", async () => {
    await inObject("full", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      await thumbs.last("run-a", { window: "w2" });
      await settle();
      expect(world.calls.map((call) => call.op)).toEqual(["window_thumb", "window_still", "still_part", "still_part"]);
      expect(world.calls[1]).toEqual({ op: "window_still", args: { window: "w2" } });
      expect(world.calls[2]).toEqual({ op: "still_part", args: { still: "s1", part: 1 } });
      const opened = openStill(sql, "run-a");
      expect(opened?.w).toBe(FullW);
      expect(opened?.host).toBe("news.example.com");
      expect([...(opened?.picture ?? [])]).toEqual([...picture]);
      // The small picture is kept as it was.
      expect(sql.exec("SELECT w FROM box_thumbs WHERE run = 'run-a'").toArray()).toEqual([{ w: 128 }]);
      expect(clearRows(sql)).not.toContain("FULLPAGE");
    });
  });

  it("joins a picture of several parts, in order, and asks for each one box line turn after the other", async () => {
    await inObject("parts", async (sql) => {
      const big = new Uint8Array(32_000);
      big.set(fakeJpeg(FullW, FullH, "BIG"));
      big[big.length - 2] = 0xff;
      big[big.length - 1] = 0xd9;
      boxOfStills({
        still: (call) => ({
          outcome: "done",
          text: JSON.stringify({ window: String(call.args.window), tab: "t1", w: FullW, h: FullH, still: "s1", size: big.length, parts: 3 }),
        }),
        part: (call) => ({ outcome: "done", text: encodeBase64url(big.subarray((Number(call.args.part) - 1) * 15_000, Number(call.args.part) * 15_000)) }),
      });
      const thumbs = world.thumbs(sql);
      await thumbs.last("run-a", { window: "w2" });
      await settle();
      expect(world.calls.filter((call) => call.op === "still_part").map((call) => call.args.part)).toEqual([1, 2, 3]);
      expect([...(openStill(sql, "run-a")?.picture ?? [])]).toEqual([...big]);
    });
  });

  it("keeps the small picture as the page still when the box takes the big one badly: bytes that are no JPEG of the size said, a part of the wrong length, a refusal", async () => {
    await inObject("bad", async (sql) => {
      const cases: Record<string, (call: BrowserCall) => BrowserAnswer> = {
        notJpeg: () => ({ outcome: "done", text: encodeBase64url(new Uint8Array(picture.length).fill(7)) }),
        wrongSize: () => ({ outcome: "done", text: encodeBase64url(picture.subarray(0, picture.length - 3)) }),
        refused: () => ({ outcome: "failed", code: "not_found" }),
      };
      for (const [name, part] of Object.entries(cases)) {
        boxOfStills({ part });
        const thumbs = world.thumbs(sql);
        sql.exec("DELETE FROM box_stills");
        sql.exec("DELETE FROM box_thumbs");
        world.logs.length = 0;
        await thumbs.last("run-a", { window: "w2" });
        await settle();
        // The small one's copy as the page still: a picture is always there for a task that reached a page.
        expect(openStill(sql, "run-a")?.w, name).toBe(128);
        expect(
          world.logs.some((entry) => entry.fields.why === "still" && entry.fields.step === "none"),
          name,
        ).toBe(true);
      }
    });
  });

  it("keeps the small picture and asks no more when the box refuses the big one, and takes no big one from a box of an older minor or for a page it refused", async () => {
    await inObject("fallback", async (sql) => {
      boxOfStills({ still: () => ({ outcome: "failed", code: "failed" }) });
      const ended = world.thumbs(sql).last("run-a", { window: "w2" });
      await settle();
      await world.advance(300);
      await ended;
      // asked for once more, and no more than that
      expect(world.calls.map((call) => call.op)).toEqual(["window_thumb", "window_still", "window_still"]);
      expect(openStill(sql, "run-a")?.w).toBe(128);
      // an older box
      boxOfStills();
      world.minor = BOX_STILL_MINOR - 1;
      world.calls.length = 0;
      await world.thumbs(sql).last("run-b", { window: "w2" });
      await settle();
      expect(world.calls.map((call) => call.op)).toEqual(["window_thumb"]);
      expect(openStill(sql, "run-b")?.w).toBe(128);
      // a page the box won't picture for what it holds is refused at any size
      boxOfStills();
      world.answer = (call) => (call.op === "window_thumb" ? { outcome: "refused", code: "blocked" } : { outcome: "failed", code: "failed" });
      world.calls.length = 0;
      await world.thumbs(sql).last("run-c", { window: "w2" });
      await settle();
      expect(world.calls.map((call) => call.op)).not.toContain("window_still");
      expect(openStill(sql, "run-c")).toBeUndefined();
    });
  });

  it("is asked for once more when the box dropped it or the page moved as it was taken (a stop right after a hand back), and the second is kept in full", async () => {
    await inObject("fullagain", async (sql) => {
      for (const first of [{ outcome: "failed", code: "failed" }, { outcome: "refused", code: "changed" }, { outcome: "lost" }] as const) {
        let asks = 0;
        boxOfStills();
        const answer = world.answer;
        world.answer = (call) => (call.op === "window_still" && ++asks === 1 ? first : answer(call));
        const thumbs = world.thumbs(sql);
        sql.exec("DELETE FROM box_stills");
        world.calls.length = 0;
        const ended = thumbs.last("run-a", { window: "w2" });
        await settle();
        await world.advance(300);
        await ended;
        await settle();
        expect(
          world.calls.map((call) => call.op),
          first.outcome,
        ).toEqual(["window_thumb", "window_still", "window_still", "still_part", "still_part"]);
        expect(openStill(sql, "run-a")?.w, first.outcome).toBe(FullW);
      }
    });
  });

  it("is asked for once only when the box never answers: the window is not held open for a second wait", async () => {
    await inObject("fullsilent", async (sql) => {
      boxOfStills();
      const answer = world.answer;
      // the small picture answers, and the box then goes quiet
      world.answer = (call) => {
        const given = answer(call);
        if (call.op === "window_thumb") {
          world.gate = new Promise<void>(() => undefined);
        }
        return given;
      };
      const ended = world.thumbs(sql).last("run-a", { window: "w2" });
      await settle();
      await world.advance(STILL_LAST_MS + 100);
      await ended;
      expect(world.calls.filter((call) => call.op === "window_still")).toHaveLength(1);
      expect(world.logs.map((entry) => entry.fields.step)).not.toContain("again");
    });
  });

  it("asks for the page at full size when the end finds the page unpainted, and keeps it only if it has painted by then", async () => {
    await inObject("blankfull", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      thumbs.watch(world.socket(), true);
      await world.advance(THUMB_TICK_MS * 2);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([{ run: "run-a" }]);
      const flat = JSON.stringify({ window: "w2", tab: "t1", w: 128, h: 90, type: "jpeg", data: encodeBase64url(fakeJpeg(128, 90, "FLAT")) });
      const base = world.answer;
      world.answer = (call) => (call.op === "window_thumb" ? { outcome: "done", text: flat } : base(call));
      // the page has painted at full size a moment later: it is kept, and the kept thumb is not replaced by the flat small one
      world.calls.length = 0;
      await thumbs.last("run-a", { window: "w2" });
      await settle();
      expect(world.calls.map((call) => call.op)).toEqual(["window_thumb", "window_still", "still_part", "still_part"]);
      expect(openStill(sql, "run-a")?.w).toBe(FullW);
      // it has not painted at full size either: no page still is kept of it, and the thumb stays
      sql.exec("DELETE FROM box_stills");
      picture = fakeJpeg(FullW, FullH, "FLATFULL");
      await thumbs.last("run-a", { window: "w2" });
      await settle();
      expect(sql.exec("SELECT run FROM box_stills").toArray()).toEqual([]);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([{ run: "run-a" }]);
    });
  });

  it("is not asked for again when the page is too large for the limit at every width", async () => {
    await inObject("toolarge", async (sql) => {
      boxOfStills({ still: () => ({ outcome: "failed", code: "too_large" }) });
      await world.thumbs(sql).last("run-a", { window: "w2" });
      await settle();
      expect(world.calls.map((call) => call.op)).toEqual(["window_thumb", "window_still"]);
    });
  });

  it("never lets a later small picture take the place of the page at near full size, and a bigger one takes the place of a small", async () => {
    await inObject("noreplace", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      await thumbs.last("run-a", { window: "w2" });
      await settle();
      expect(openStill(sql, "run-a")?.w).toBe(FullW);
      // A second last still of the same task whose big one fails keeps the first.
      boxOfStills({ still: () => ({ outcome: "failed", code: "failed" }) });
      world.clock += 1000;
      const again = world.thumbs(sql).last("run-a", { window: "w2" });
      await settle();
      await world.advance(300);
      await again;
      await settle();
      expect(openStill(sql, "run-a")?.w).toBe(FullW);
    });
  });

  it("is sent sealed to a device that asks for it, with the size it was taken at, and `still_none` when none is held, the keys are not, or it asks too often", async () => {
    await inObject("get", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      const socket = world.socket();
      thumbs.still(socket, "run-a");
      expect(world.frames.map((each) => each.frame.type)).toEqual(["still_none"]);
      await thumbs.last("run-a", { window: "w2" });
      await settle();
      world.frames.length = 0;
      thumbs.still(socket, "run-a");
      const sent = world.frames[0]?.frame;
      expect(sent?.type).toBe("still");
      expect(sent?.type === "still" ? [sent.w, sent.h] : []).toEqual([FullW, FullH]);
      // no word of the picture in what is sent
      expect(JSON.stringify(sent)).not.toContain("FULLPAGE");
      world.keys = false;
      world.frames.length = 0;
      thumbs.still(socket, "run-a");
      expect(world.frames.map((each) => each.frame.type)).toEqual(["still_none"]);
      world.keys = true;
      world.frames.length = 0;
      for (let ask = 0; ask < STILLS_PER_MINUTE + 5; ask++) {
        thumbs.still(socket, "run-a");
      }
      // Three were heard before, so the allowance is spent after STILLS_PER_MINUTE - 3 more.
      expect(world.frames.filter((each) => each.frame.type === "still_none")).toHaveLength(STILLS_PER_MINUTE + 5 - (STILLS_PER_MINUTE - 3));
      // a companion browser without the grant hears none
      const companion = world.socket();
      world.companions.add(companion);
      world.frames.length = 0;
      thumbs.still(companion, "run-a");
      expect(world.frames.map((each) => each.frame.type)).toEqual(["still_none"]);
    });
  });

  it("sends the page at near full size to a device that asked while it was being taken, and to none that went or asked after", async () => {
    await inObject("waiting", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      const [waiting, gone, late] = [world.socket(), world.socket(), world.socket()];
      const ending = thumbs.last("run-a", { window: "w2" });
      thumbs.still(waiting, "run-a");
      thumbs.still(gone, "run-a");
      thumbs.closed(gone);
      await ending;
      await settle();
      const sentTo = (socket: WebSocket) => world.frames.filter((each) => each.socket === socket).map((each) => each.frame.type);
      // None at once, then the small picture the end kept, then the page at near full size.
      expect(sentTo(waiting)).toEqual(["still_none", "still", "still"]);
      const last = world.frames.filter((each) => each.socket === waiting).at(-1)?.frame;
      expect(last?.type === "still" ? last.w : undefined).toBe(FullW);
      expect(sentTo(gone)).toEqual(["still_none"]);
      thumbs.still(late, "run-a");
      expect(sentTo(late)).toEqual(["still"]);
    });
  });

  it("sends the page still to a device that asked before the task's end was heard, as a person who stopped it does", async () => {
    await inObject("early", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      const socket = world.socket();
      // run-a works in the box (the world's live runs), and has not ended.
      thumbs.still(socket, "run-a");
      await thumbs.last("run-a", { window: "w2" });
      await settle();
      expect(world.frames.filter((each) => each.socket === socket).map((each) => each.frame.type)).toEqual(["still_none", "still", "still"]);
    });
  });

  it("asks no more parts of a box that started again after it took the picture", async () => {
    await inObject("restart", async (sql) => {
      const big = new Uint8Array(32_000);
      big.set(fakeJpeg(FullW, FullH, "BIG"));
      big[big.length - 2] = 0xff;
      big[big.length - 1] = 0xd9;
      boxOfStills({
        still: (call) => ({
          outcome: "done",
          text: JSON.stringify({ window: String(call.args.window), tab: "t1", w: FullW, h: FullH, still: "s1", size: big.length, parts: 3 }),
        }),
        part: (call) => {
          // The box restarts as it hands out the first part: the rest of the picture went with it.
          world.endpoint = { start: "s2" };
          return { outcome: "done", text: encodeBase64url(big.subarray((Number(call.args.part) - 1) * 15_000, Number(call.args.part) * 15_000)) };
        },
      });
      const thumbs = world.thumbs(sql);
      await thumbs.last("run-a", { window: "w2" });
      await settle();
      expect(world.calls.filter((call) => call.op === "still_part").map((call) => call.args.part)).toEqual([1]);
      expect(openStill(sql, "run-a")?.w).toBe(128);
    });
  });

  it("stops waiting for a page still the box gave up, so a device that asks after is not sent a late one", async () => {
    await inObject("gaveup", async (sql) => {
      boxOfStills({ still: () => ({ outcome: "refused", code: "unsupported" }) });
      const thumbs = world.thumbs(sql);
      const socket = world.socket();
      const ending = thumbs.last("run-a", { window: "w2" });
      thumbs.still(socket, "run-a");
      await ending;
      await settle();
      // The small picture was kept and is what the waiting device is sent; no second comes.
      expect(world.frames.filter((each) => each.socket === socket).map((each) => each.frame.type)).toEqual(["still_none", "still"]);
    });
  });

  it("is lost with its thread and after its day, as the small one is", async () => {
    await inObject("gone", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      await thumbs.last("run-a", { window: "w2" }, "th-1");
      await settle();
      expect(openStill(sql, "run-a")).toBeDefined();
      thumbs.erased("th-1");
      expect(openStill(sql, "run-a")).toBeUndefined();
      await world.thumbs(sql).last("run-b", { window: "w2" });
      await settle();
      expect(openStill(sql, "run-b")).toBeDefined();
      // past the small stills' day the page still is still held: it lives as long as the task's own record
      world.clock += THUMB_KEPT_MS + 1;
      world.thumbs(sql).wake();
      expect(openStill(sql, "run-b")).toBeDefined();
      world.clock += STILL_KEPT_MS;
      world.thumbs(sql).wake();
      expect(openStill(sql, "run-b")).toBeUndefined();
    });
  });

  it("keeps the last page of every task listed, 25 on one account and then well past the 20 the small stills keep, the newest STILL_KEPT_RUNS in all", async () => {
    await inObject("many", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      for (let index = 0; index < 25; index++) {
        world.tasks = [{ runId: `run-${index}`, window: "w1" }];
        await world.advance(10);
        await thumbs.last(`run-${index}`, { window: "w1" });
        await settle();
      }
      // the small stills keep the newest 20, as the screens' live pictures; the page stills keep all 25, each at near full size
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toHaveLength(MAX_THUMB_RUNS);
      for (let index = 0; index < 25; index++) {
        expect(openStill(sql, `run-${index}`)?.w).toBe(FullW);
      }
      // a day and a week on, they are all still there; a device that asks for the oldest is sent it
      world.clock += 7 * 24 * 60 * 60_000;
      const socket = world.socket();
      world.frames.length = 0;
      world.thumbs(sql).still(socket, "run-0");
      expect(world.frames.map((each) => each.frame.type)).toEqual(["still"]);
      for (let index = 25; index < STILL_KEPT_RUNS + 5; index++) {
        world.tasks = [{ runId: `run-${index}`, window: "w1" }];
        await world.advance(10);
        await thumbs.last(`run-${index}`, { window: "w1" });
        await settle();
      }
      const kept = sql.exec("SELECT run FROM box_stills ORDER BY at").toArray();
      expect(kept).toHaveLength(STILL_KEPT_RUNS);
      expect(kept[0]).toEqual({ run: "run-5" });
    });
  });

  it("has the page kept by the time the end resolves when its parts come in time, so a device that watched the end has it as the stream drops", async () => {
    await inObject("inline", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      const socket = world.socket();
      world.frames.length = 0;
      await thumbs.last("run-a", { window: "w2" });
      // no settling: the window's close waits for the parts, a moment at the most
      expect(openStill(sql, "run-a")?.w).toBe(FullW);
      world.thumbs(sql).still(socket, "run-a");
      expect(world.frames.filter((each) => each.socket === socket).map((each) => each.frame.type)).toEqual(["still"]);
    });
  });

  it("never keeps a still for a task that is no longer listed: its record went with its thread or its days, whatever thread the still was filed under", async () => {
    await inObject("unlisted", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      // two tasks of the main thread (no thread filed) and one of a side thread
      for (const [run, thread] of [
        ["run-main-1", undefined],
        ["run-main-2", undefined],
        ["run-side", "th-9"],
      ] as const) {
        world.tasks = [{ runId: run, window: "w1", ...(thread === undefined ? {} : { thread }) }];
        await world.advance(10);
        await thumbs.last(run, { window: "w1" }, thread);
        await settle();
      }
      const held = () => (sql.exec("SELECT run FROM box_stills ORDER BY run").toArray() as { run: string }[]).map((row) => row.run);
      expect(held()).toEqual(["run-main-1", "run-main-2", "run-side"]);
      // a record pruned for its age: the next sweep takes its still
      world.gone.add("run-main-1");
      world.clock += 2 * 60_000;
      world.thumbs(sql).wake();
      expect(held()).toEqual(["run-main-2", "run-side"]);
      // a thread erased: the runs of it go from the record, and a still that was filed under no thread goes too
      world.gone.add("run-main-2");
      world.thumbs(sql).erased("th-other");
      expect(held()).toEqual(["run-side"]);
      world.gone.add("run-side");
      world.thumbs(sql).erased("th-9");
      expect(held()).toEqual([]);
      expect(sql.exec("SELECT run FROM box_thumbs").toArray()).toEqual([]);
    });
  });

  it("thirty tasks on one account all keep their last page, as each finishes, half an hour on, a day on and a week on", async () => {
    await inObject("thirty", async (sql) => {
      boxOfStills();
      const thumbs = world.thumbs(sql);
      const held = () => Array.from({ length: 30 }, (_, k) => k).filter((k) => openStill(sql, `run-${k}`) !== undefined).length;
      for (let index = 0; index < 30; index++) {
        world.tasks = [{ runId: `run-${index}`, window: "w1" }];
        await world.advance(10);
        await thumbs.last(`run-${index}`, { window: "w1" });
        await settle();
      }
      const seen = { atCapture: held() } as Record<string, number>;
      world.clock += 30 * 60_000;
      world.thumbs(sql).wake();
      seen.halfHourOn = held();
      world.clock += 25 * 60 * 60_000;
      world.thumbs(sql).wake();
      seen.dayOn = held();
      world.clock += 7 * 24 * 60 * 60_000;
      world.thumbs(sql).wake();
      seen.weekOn = held();
      // before this was 21, 20, 0 and 0: the oldest ten lost at once, then every one after a day
      expect(seen).toEqual({ atCapture: 30, halfHourOn: 30, dayOn: 30, weekOn: 30 });
    });
  });
});
