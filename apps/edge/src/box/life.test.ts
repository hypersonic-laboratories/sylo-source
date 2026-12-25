import { BOX_PATH, BOX_PORT, BOX_SUBPROTOCOL, LOGINS_COMING_ENV, SECRET_ENV, START_ENV } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import type { LogFields } from "../log.ts";
import { bookBox } from "../run-work.ts";
import { testPersonGuard, testRunGuard } from "../test-guards.ts";
import {
  type BoxHolders,
  type BoxHost,
  BoxLife,
  type BoxMeter,
  BROKER_GRACE_MS,
  HEALTH_DEADLINE_MS,
  HOLD_BOUND_MS,
  INACTIVITY_TIMEOUT_MS,
  KEEPALIVE_MS,
  MOST_BOX_TASKS,
  START_GRACE_MS,
  type StopReason,
  TASK_TAIL_MS,
  WAITING_TAIL_MS,
} from "./life.ts";
import { type BoxIdentity, type BoxPlatform, INSTANCE_USD_PER_SECOND, NEKO_PORT, type StartRequest } from "./platform.ts";
import type { BoxReach } from "./reach.ts";
import { VIEWER_RELAY_TTL_S } from "./relay.ts";

const IMAGE_A = "registry.example.invalid/acct/box@sha256:aaaa";
const IMAGE_B = "registry.example.invalid/acct/box@sha256:bbbb";
const MINUTE = 60_000;

interface Asked {
  readonly port: number;
  readonly path: string;
  readonly headers: Headers;
}

/** A container that does what the runtime's does, as far as the box's life can tell, and answers its ports as a test says. */
class FakeContainer implements BoxPlatform {
  kind: "container" | "docker" = "container";
  images: { box?: string } = { box: IMAGE_A };
  isRunning: boolean = false;
  given: BoxIdentity | undefined;
  readonly started: StartRequest[] = [];
  readonly timeouts: number[] = [];
  readonly asked: Asked[] = [];
  destroyed = 0;
  monitors = 0;
  destroyFails = 0;
  /** What the broker's and neko's ports answer, by probe number from 1: a status, or nothing (the request fails). */
  broker: (probe: number) => number | undefined = () => 400;
  display: (probe: number) => number | undefined = () => undefined;
  onProbe: (probe: number) => void = () => undefined;
  probes = 0;
  #runningImage: string | undefined;
  readonly #settle: { resolve: () => void; reject: (error: Error) => void }[] = [];

  image(): string | undefined {
    return this.images.box;
  }

  running(): boolean {
    return this.isRunning;
  }

  identity(): BoxIdentity | undefined {
    return this.given;
  }

  start(request: StartRequest): void {
    if (this.isRunning) {
      throw new Error("start() cannot be called on a container that is already running");
    }
    this.isRunning = true;
    this.#runningImage = request.image;
    this.started.push(request);
  }

  async inspect(): Promise<string | undefined> {
    return this.isRunning ? this.#runningImage : undefined;
  }

  monitor(): Promise<void> {
    this.monitors += 1;
    return new Promise((resolve, reject) => this.#settle.push({ resolve, reject }));
  }

  async destroy(): Promise<void> {
    if (this.destroyFails > 0) {
      this.destroyFails -= 1;
      throw new Error("destroy failed");
    }
    this.destroyed += 1;
    this.isRunning = false;
    for (const settle of this.#settle.splice(0)) {
      settle.resolve();
    }
  }

  /** The box exits on its own, as `monitor()` reports a nonzero exit. */
  exit(): void {
    this.isRunning = false;
    for (const settle of this.#settle.splice(0)) {
      settle.reject(Object.assign(new Error("Container exited with unexpected exit code: 3"), { exitCode: 3 }));
    }
  }

  /** How many of the next idle limits the runtime refuses, as it may while it still places a start. */
  timeoutFails = 0;

  async setInactivityTimeout(ms: number): Promise<void> {
    if (this.timeoutFails > 0) {
      this.timeoutFails -= 1;
      throw new Error("the container is not running");
    }
    this.timeouts.push(ms);
  }

  async fetch(port: number, path: string, init?: RequestInit): Promise<Response> {
    this.asked.push({ port, path, headers: new Headers(init?.headers) });
    if (port === BOX_PORT) {
      this.probes += 1;
      this.onProbe(this.probes);
    }
    const answers: Readonly<Record<number, (probe: number) => number | undefined>> = { [BOX_PORT]: this.broker, [NEKO_PORT]: this.display };
    const status = answers[port]?.(this.probes);
    if (status === undefined) {
      throw new Error("connection refused");
    }
    return new Response(null, { status });
  }
}

/** The username of a relay credential the box's views stream through. */
const RELAY = "relay-user-1";

interface Harness {
  readonly life: BoxLife;
  readonly box: FakeContainer;
  readonly kept: Map<string, unknown>;
  readonly wakes: number[];
  readonly logs: (readonly [string, LogFields])[];
  readonly failures: unknown[];
  readonly hooks: {
    started: number;
    starting: number;
    startFailed: number;
    readonly stopped: StopReason[];
    readonly parked: StopReason[];
    readonly lost: string[];
  };
  /** How many containers had been started each time the `starting` hook ran: it comes before the container does. */
  readonly startingAt: number[];
  readonly revoked: string[];
  /** What the box's stops booked against the person's Sparks, in USD, and whether a start is let through. */
  readonly booked: number[];
  /** What kept the box up in each of those bookings, as the box's record had it then. */
  readonly holders: BoxHolders[];
  allowing: boolean;
  now(): number;
  advance(ms: number): void;
  setReach(reach: BoxReach): void;
  /** Another instance of the same object, as after a restart: the same storage, clock and container, nothing in memory. */
  restart(): BoxLife;
}

function harness(options: { readonly box?: FakeContainer; readonly loginsKept?: boolean } = {}): Harness {
  const box = options.box ?? new FakeContainer();
  const kept = new Map<string, unknown>();
  const wakes: number[] = [];
  const logs: (readonly [string, LogFields])[] = [];
  const failures: unknown[] = [];
  const hooks = { started: 0, starting: 0, startFailed: 0, stopped: [] as StopReason[], parked: [] as StopReason[], lost: [] as string[] };
  const startingAt: number[] = [];
  const revoked: string[] = [];
  const booked: number[] = [];
  const holders: BoxHolders[] = [];
  const sparks = { allowing: true };
  let now = Date.UTC(2026, 9, 16, 12);
  let reach: BoxReach = { platform: box };
  const host: BoxHost = {
    reach: () => reach,
    kept: { get: (key) => kept.get(key), put: (key, value) => kept.set(key, structuredClone(value)), delete: (key) => kept.delete(key) },
    log: (event, fields) => logs.push([event, fields]),
    hooks: {
      starting: () => {
        hooks.starting += 1;
        startingAt.push(box.started.length);
        return { logins: options.loginsKept === true };
      },
      startFailed: () => {
        hooks.startFailed += 1;
      },
      afterStart: async () => {
        hooks.started += 1;
      },
      beforeStop: async (_box, why) => {
        hooks.stopped.push(why);
      },
      beforePark: async (_box, why) => {
        hooks.parked.push(why);
      },
      lost: (why) => hooks.lost.push(why),
    },
    now: () => now,
    wait: async (ms) => {
      now += ms;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    timeout: () => new Promise((resolve) => setTimeout(resolve, 0)),
    wakeAt: (at) => wakes.push(at),
    random: (bytes) => crypto.getRandomValues(new Uint8Array(bytes)),
    zone: () => "Europe/Madrid",
    revoke: async (username) => {
      revoked.push(username);
    },
    failed: (error) => failures.push(error),
    allows: () => sparks.allowing,
    book: (usd, holding) => {
      booked.push(usd);
      holders.push(holding);
    },
  };
  return {
    life: new BoxLife(host),
    box,
    kept,
    wakes,
    logs,
    failures,
    hooks,
    startingAt,
    revoked,
    booked,
    holders,
    get allowing() {
      return sparks.allowing;
    },
    set allowing(next: boolean) {
      sparks.allowing = next;
    },
    now: () => now,
    advance: (ms) => {
      now += ms;
    },
    setReach: (next) => {
      reach = next;
    },
    restart: () => new BoxLife(host),
  };
}

interface KeptBox {
  readonly start: string;
  readonly secret: string;
  readonly held: string;
  readonly startedAt: number;
  readonly tailEndsAt?: number;
  readonly seenAt: number;
  readonly holds?: readonly { readonly kind: string; readonly id: string; readonly at: number }[];
  readonly leases?: readonly { readonly kind: string; readonly id: string; readonly app?: string; readonly until: number }[];
  readonly bookedTo?: number;
  readonly taskless?: true;
  readonly tasks?: readonly string[];
}

function keptBox(h: Harness): KeptBox | undefined {
  return h.kept.get("box") as KeptBox | undefined;
}

function meter(h: Harness): BoxMeter {
  return h.life.meter();
}

const MONTH = "2026-10";

describe("a box's start", () => {
  it("tells a task's box that the person's logins are coming when some are kept, so it starts Chrome with them, and a coding run's box never", async () => {
    const task = harness({ loginsKept: true });
    await task.life.taskStarted();
    expect(task.box.started[0]?.env[LOGINS_COMING_ENV]).toBe("1");
    const code = harness({ loginsKept: true });
    await code.life.takeHold("code", "run-a");
    expect(code.box.started[0]?.env).not.toHaveProperty(LOGINS_COMING_ENV);
  });

  it("tells the hooks a start for a task is beginning before it creates the container, and none for a coding run's", async () => {
    const h = harness();
    await h.life.takeHold("code", "run-a");
    expect(h.hooks.starting).toBe(0);
    await h.life.stop();
    const task = harness();
    await task.life.taskStarted();
    expect(task.hooks.starting).toBe(1);
    expect(task.startingAt).toEqual([0]);
    expect(task.hooks.started).toBe(1);
  });

  it("starts the container with the start's id and secret, neko's logins, the time zone and Chrome's sandbox, and no relay", async () => {
    const h = harness();
    const status = await h.life.taskStarted();
    expect(status).toMatchObject({ state: "running", platform: "container", held: "task", health: "broker", image: "sha256:aaaa" });
    const [started] = h.box.started;
    expect(started?.image).toBe(IMAGE_A);
    const env = started?.env ?? {};
    expect(env[START_ENV]).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(env[SECRET_ENV]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(env.TZ).toBe("Europe/Madrid");
    expect(env.CHROME_SANDBOX).toBe("1");
    // No logins are kept, so the box starts Chrome as it starts.
    expect(env).not.toHaveProperty(LOGINS_COMING_ENV);
    expect(env.NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(env.NEKO_MEMBER_MULTIUSER_USER_PASSWORD).not.toBe(env.NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD);
    // The box gets a relay when its first view opens, never in an environment every process in it can read.
    expect(env).not.toHaveProperty("NEKO_WEBRTC_ICESERVERS_BACKEND");
    expect(env).not.toHaveProperty("NEKO_WEBRTC_ICESERVERS_FRONTEND");
    // Kept so a restarted object reaches the box again, and never logged.
    expect(keptBox(h)).toMatchObject({ start: env[START_ENV], secret: env[SECRET_ENV], held: "task" });
    expect(JSON.stringify(h.logs)).not.toContain(env[SECRET_ENV]);
    expect(JSON.stringify(h.logs)).not.toContain(env[START_ENV]);
    expect(JSON.stringify(status)).not.toContain(env[SECRET_ENV]);
    expect(h.box.timeouts).toEqual([INACTIVITY_TIMEOUT_MS]);
    expect(h.hooks.started).toBe(1);
    expect(meter(h)).toEqual({ [MONTH]: { starts: 1, ms: 0 } });
    expect(Math.min(...h.wakes)).toBeLessThanOrEqual(h.now() + KEEPALIVE_MS);
  });

  it("goes on when the runtime refuses its idle limit as the start is placed, and asks for it again once the box answers", async () => {
    const h = harness();
    h.box.timeoutFails = 1;
    expect(await h.life.startForDev()).toMatchObject({ state: "running", health: "broker" });
    expect(h.box.timeouts).toEqual([INACTIVITY_TIMEOUT_MS]);
    expect(h.failures).toHaveLength(1);
    expect(h.logs.map(([event]) => event)).toContain("box.started");
    // Refused twice, the box still starts: the alarm parks it as ever.
    const again = harness();
    again.box.timeoutFails = 2;
    expect(await again.life.taskStarted()).toMatchObject({ state: "running", held: "task" });
    expect(again.box.timeouts).toEqual([]);
    expect(again.failures).toHaveLength(2);
  });

  it("waits for the broker, asking it with the start's secret", async () => {
    const h = harness();
    h.box.broker = (probe) => (probe < 5 ? undefined : 400);
    expect(await h.life.taskStarted()).toMatchObject({ state: "running", health: "broker" });
    const secret = h.box.started[0]?.env[SECRET_ENV];
    const brokerAsks = h.box.asked.filter((asked) => asked.port === BOX_PORT);
    expect(brokerAsks).toHaveLength(5);
    expect(brokerAsks.every((asked) => asked.path === BOX_PATH && asked.headers.get("authorization") === `Bearer ${secret}`)).toBe(true);
  });

  it("logs when a start was first seen running and with neko's page answering, beside the time to the broker", async () => {
    const h = harness();
    h.box.broker = (probe) => (probe < 5 ? undefined : 400);
    h.box.display = (probe) => (probe < 3 ? undefined : 200);
    expect(await h.life.taskStarted()).toMatchObject({ state: "running", health: "broker" });
    const started = h.logs.find(([event]) => event === "box.started")?.[1];
    expect(started).toMatchObject({ running_ms: 0, display_ms: 500, ready_ms: 1000 });
  });

  it("leaves out the phase a start never showed", async () => {
    const h = harness();
    expect(await h.life.taskStarted()).toMatchObject({ state: "running", health: "broker" });
    const started = h.logs.find(([event]) => event === "box.started")?.[1];
    expect(started).toHaveProperty("running_ms", 0);
    expect(started).not.toHaveProperty("display_ms");
  });

  it("waits for a broker that Chrome's slow start holds up, while neko's page answers from the start", async () => {
    expect(BROKER_GRACE_MS).toBeGreaterThan(30_000);
    const h = harness();
    // 250 ms a probe: the broker listens 25 seconds in, neko's page from the first look.
    h.box.broker = (probe) => (probe < 100 ? undefined : 400);
    h.box.display = () => 200;
    expect(await h.life.taskStarted()).toMatchObject({ state: "running", health: "broker" });
  });

  it("takes neko's page alone as up once it has answered for a while, for an image with no broker yet", async () => {
    const h = harness();
    h.box.broker = () => undefined;
    h.box.display = (probe) => (probe < 3 ? undefined : 200);
    const startedAt = h.now();
    expect(await h.life.taskStarted()).toMatchObject({ state: "running", health: "display" });
    expect(h.now() - startedAt).toBeGreaterThanOrEqual(BROKER_GRACE_MS);
  });

  it("fails a box that holds another start's secret, and stops it, with no second start", async () => {
    const h = harness();
    h.box.broker = () => 401;
    expect(await h.life.taskStarted()).toEqual({ state: "failed", code: "wrong_start" });
    expect(h.box.destroyed).toBe(1);
    expect(h.box.started).toHaveLength(1);
    expect(keptBox(h)).toBeUndefined();
    // A failed start runs no parking hook: it held nothing to save.
    expect(h.hooks.stopped).toEqual([]);
  });

  it("fails a box that doesn't answer by the deadline, and stops it: the developer's, with no second start", async () => {
    const h = harness();
    h.box.broker = () => undefined;
    const startedAt = h.now();
    expect(await h.life.startForDev()).toEqual({ state: "failed", code: "unhealthy" });
    expect(h.now() - startedAt).toBeGreaterThanOrEqual(HEALTH_DEADLINE_MS);
    expect(h.now() - startedAt).toBeLessThan(2 * HEALTH_DEADLINE_MS);
    expect(h.box.destroyed).toBe(1);
    expect(h.box.started).toHaveLength(1);
    expect(meter(h)[MONTH]?.starts).toBe(1);
    expect(h.logs).toContainEqual(["box.start_failed", { platform: "container", code: "unhealthy", ms: h.now() - startedAt, attempt: 1 }]);
  });

  it("starts a task's box once more, with a new start and secret, when the first stays silent past the deadline", async () => {
    const h = harness();
    // The broker answers only in the second start's box: a second start() on the first, still running, would throw.
    h.box.broker = () => (h.box.started.length < 2 ? undefined : 400);
    const startedAt = h.now();
    expect(await h.life.taskStarted()).toMatchObject({ state: "running", held: "task", health: "broker" });
    expect(h.now() - startedAt).toBeGreaterThanOrEqual(HEALTH_DEADLINE_MS);
    const [first, second] = h.box.started.map((started) => started.env);
    expect(h.box.started).toHaveLength(2);
    expect(second?.[START_ENV]).not.toBe(first?.[START_ENV]);
    expect(second?.[SECRET_ENV]).not.toBe(first?.[SECRET_ENV]);
    expect(h.box.destroyed).toBe(1);
    // The new start is the one kept, asked with its own secret, and the one the logins come into, once.
    expect(keptBox(h)).toMatchObject({ start: second?.[START_ENV], secret: second?.[SECRET_ENV], held: "task" });
    const lastAsked = h.box.asked.filter((asked) => asked.port === BOX_PORT).at(-1);
    expect(lastAsked?.headers.get("authorization")).toBe(`Bearer ${second?.[SECRET_ENV]}`);
    expect(h.hooks.started).toBe(1);
    expect(h.hooks.stopped).toEqual([]);
    expect(meter(h)[MONTH]?.starts).toBe(2);
    const events = h.logs.filter(([event]) => event.startsWith("box.start") || event === "box.stopped");
    expect(events).toEqual([
      ["box.start_failed", { platform: "container", code: "unhealthy", ms: expect.any(Number), attempt: 1 }],
      ["box.stopped", { platform: "container", reason: "failed", ms: expect.any(Number) }],
      ["box.started", { platform: "container", held: "task", health: "broker", ready_ms: expect.any(Number), running_ms: expect.any(Number), attempt: 2 }],
    ]);
    expect(JSON.stringify(h.logs)).not.toContain(first?.[SECRET_ENV]);
    expect(JSON.stringify(h.logs)).not.toContain(second?.[SECRET_ENV]);
  });

  it("starts a task's box once more when the first exits, and fails the task's start when the second does too", async () => {
    const h = harness();
    h.box.broker = () => undefined;
    h.box.onProbe = () => h.box.exit();
    expect(await h.life.taskStarted()).toEqual({ state: "failed", code: "exited" });
    expect(h.box.started).toHaveLength(2);
    expect(keptBox(h)).toBeUndefined();
    // What monitor() queued for each exit comes after the start, and finds nothing kept of either.
    await h.life.alarm();
    expect(h.hooks.lost).toEqual([]);
    expect(h.logs.filter(([event]) => event === "box.start_failed").map(([, fields]) => [fields.code, fields.attempt])).toEqual([
      ["exited", 1],
      ["exited", 2],
    ]);
  });

  it("gives a task's box two starts at most, the second only once the first is stopped", async () => {
    const h = harness();
    h.box.broker = () => undefined;
    const startedAt = h.now();
    expect(await h.life.taskStarted()).toEqual({ state: "failed", code: "unhealthy" });
    expect(h.box.started).toHaveLength(2);
    // Each try that came to nothing lets go of what the start fetched, and none that came up does.
    expect(h.hooks.startFailed).toBe(2);
    expect(h.box.destroyed).toBe(2);
    expect(h.now() - startedAt).toBeGreaterThanOrEqual(2 * HEALTH_DEADLINE_MS);
    expect(keptBox(h)).toBeUndefined();

    // A first start whose box couldn't be stopped gets no second: the platform refuses a start while one runs.
    const stuck = harness();
    stuck.box.broker = () => undefined;
    stuck.box.destroyFails = 1;
    expect(await stuck.life.taskStarted()).toEqual({ state: "failed", code: "unhealthy" });
    expect(stuck.box.started).toHaveLength(1);
    expect(stuck.logs.some(([event]) => event === "box.stop_failed")).toBe(true);
  });

  it("gives a read's box one start", async () => {
    const h = harness();
    h.box.broker = () => undefined;
    expect(await h.life.readStarted()).toEqual({ state: "failed", code: "unhealthy" });
    expect(h.box.started).toHaveLength(1);
  });

  it("refuses to start without an image, or while the container isn't there yet", async () => {
    const h = harness();
    h.box.images = {};
    expect(await h.life.taskStarted()).toEqual({ state: "unavailable", reason: "no_image" });
    h.setReach({ unavailable: "not_yet" });
    expect(await h.life.taskStarted()).toEqual({ state: "unavailable", reason: "not_yet" });
    expect(h.box.started).toEqual([]);
    expect(keptBox(h)).toBeUndefined();
  });

  it("first stops a box it lost the record of, which still holds the container", async () => {
    const h = harness();
    h.box.isRunning = true;
    expect(await h.life.taskStarted()).toMatchObject({ state: "running" });
    expect(h.box.destroyed).toBe(1);
    expect(h.box.started).toHaveLength(1);
  });

  it("holds monitor() while a task runs, and not for the developer's box", async () => {
    const dev = harness();
    await dev.life.startForDev();
    expect(dev.box.monitors).toBe(0);
    const task = harness();
    await task.life.taskStarted();
    expect(task.box.monitors).toBe(1);
  });
});

describe("a box's tails", () => {
  it("keeps a box up 30 minutes after its last hold, and 35 while a task waits on the person: a longer wait than an idle one", () => {
    expect(TASK_TAIL_MS).toBe(30 * MINUTE);
    expect(WAITING_TAIL_MS).toBe(35 * MINUTE);
    expect(WAITING_TAIL_MS).toBeGreaterThan(TASK_TAIL_MS);
  });

  it("parks 30 minutes after a task ends, the hooks before the container stops, and revokes the relay its views kept", async () => {
    const h = harness();
    await h.life.taskStarted();
    h.life.keepRelay(RELAY);
    const startedAt = h.now();
    await h.life.taskEnded();
    expect(keptBox(h)).toMatchObject({ held: "idle", tailEndsAt: startedAt + TASK_TAIL_MS });
    expect(h.wakes.at(-1)).toBe(startedAt + KEEPALIVE_MS);

    h.advance(KEEPALIVE_MS);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(0);
    expect(h.wakes.at(-1)).toBe(startedAt + 2 * KEEPALIVE_MS);

    h.advance(KEEPALIVE_MS);
    await h.life.alarm();
    expect(h.wakes.at(-1)).toBe(startedAt + 3 * KEEPALIVE_MS);

    h.advance(TASK_TAIL_MS - 2 * KEEPALIVE_MS);
    await h.life.alarm();
    expect(h.hooks.stopped).toEqual(["tail"]);
    expect(h.box.destroyed).toBe(1);
    expect(keptBox(h)).toBeUndefined();
    expect(h.revoked).toEqual([RELAY]);
    expect(meter(h)[MONTH]).toEqual({ starts: 1, ms: TASK_TAIL_MS });
    expect(h.logs).toContainEqual(["box.stopped", { platform: "container", reason: "tail", ms: TASK_TAIL_MS }]);
  });

  it("parks 15 minutes after a task starts waiting on the person, and the answer then starts a new box", async () => {
    const h = harness();
    await h.life.taskStarted();
    const waitingFrom = h.now();
    await h.life.taskWaiting();
    expect(keptBox(h)).toMatchObject({ held: "waiting", tailEndsAt: waitingFrom + WAITING_TAIL_MS });
    h.advance(WAITING_TAIL_MS);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(1);
    expect(await h.life.taskResumed()).toMatchObject({ state: "running", held: "task" });
    expect(h.box.started).toHaveLength(2);
    expect(h.box.started[1]?.env[START_ENV]).not.toBe(h.box.started[0]?.env[START_ENV]);
  });

  it("holds a waiting task's box again only while it is up when asked so, and starts none for one that parked or is on its way out", async () => {
    const h = harness();
    await h.life.taskStarted("a");
    await h.life.taskWaiting();
    h.advance(5 * MINUTE);
    expect(await h.life.taskResumed("a", { ifUp: true })).toMatchObject({ state: "running", held: "task" });
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    await h.life.taskWaiting();
    h.advance(WAITING_TAIL_MS);
    // asked while the park is still under way: its own record still names the box then
    const parking = h.life.alarm();
    expect(h.life.endpoint()).toBeDefined();
    expect(await h.life.taskResumed("a", { ifUp: true })).toEqual({ state: "none" });
    await parking;
    expect(await h.life.taskResumed("a", { ifUp: true })).toEqual({ state: "none" });
    expect(h.box.started).toHaveLength(1);
    expect(keptBox(h)).toBeUndefined();
  });

  it("stays up while a viewer watches a task that waits, and parks 15 minutes after the last viewer leaves", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.taskWaiting();
    h.life.viewers(1);
    for (let alarm = 0; alarm < 10; alarm++) {
      h.advance(KEEPALIVE_MS);
      await h.life.alarm();
    }
    expect(h.box.destroyed).toBe(0);
    h.life.viewers(2);
    h.life.viewers(0);
    const leftAt = h.now();
    expect(keptBox(h)?.tailEndsAt).toBe(leftAt + WAITING_TAIL_MS);
    h.advance(WAITING_TAIL_MS - 1);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(0);
    h.advance(1);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(1);
    expect(h.hooks.stopped).toEqual(["tail"]);
  });

  it("leaves a working task's box and an idle tail as they are while viewers come and go", async () => {
    const h = harness();
    await h.life.taskStarted();
    h.life.viewers(1);
    h.life.viewers(0);
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    const endedAt = h.now();
    await h.life.taskEnded();
    h.life.viewers(1);
    h.life.viewers(0);
    expect(keptBox(h)?.tailEndsAt).toBe(endedAt + TASK_TAIL_MS);
  });

  it("keeps the relay its views stream through and hands out view ids unique in its start, which a restarted object can read", async () => {
    const h = harness();
    expect(h.life.nextView()).toBeUndefined();
    await h.life.taskStarted();
    expect(h.life.keptRelay()).toBeUndefined();
    h.life.keepRelay(RELAY);
    expect(h.life.keptRelay()).toBe(RELAY);
    const first = h.life.nextView();
    const second = h.life.nextView();
    expect(first).toMatch(/^[A-Za-z0-9_-]{8}-1$/);
    expect(second).toBe(`${first?.slice(0, 8)}-2`);
    expect(h.restart().startViews()).toEqual([first, second]);
    h.life.keepRelay(undefined);
    expect(h.life.keptRelay()).toBeUndefined();
    // A stop revokes the relay kept when it ends, not one its views revoked meanwhile.
    h.life.keepRelay("relay-user-2");
    await h.life.stop();
    expect(h.revoked).toEqual(["relay-user-2"]);
    await h.life.taskStarted();
    expect(h.life.startViews()).toEqual([]);
  });

  it("keeps the credentials lent to viewers across a restart until each is revoked, and the stop revokes the rest", async () => {
    const h = harness();
    h.life.lendRelay("viewer-0");
    expect(h.life.lentRelays()).toEqual([]);
    await h.life.taskStarted();
    h.life.keepRelay(RELAY);
    h.life.lendRelay("viewer-1");
    h.life.lendRelay("viewer-2");
    h.life.relayRevoked("viewer-1");
    h.life.relayRevoked("viewer-9");
    const again = h.restart();
    expect(again.lentRelays()).toEqual(["viewer-2"]);
    expect(again.keptRelay()).toBe(RELAY);
    await again.stop();
    expect(h.revoked).toEqual([RELAY, "viewer-2"]);
    expect(again.lentRelays()).toEqual([]);
  });

  it("forgets a lent credential once it has lapsed by itself, and reads past one kept in a shape it doesn't know", async () => {
    const h = harness();
    await h.life.taskStarted();
    h.life.lendRelay("viewer-1");
    h.advance(VIEWER_RELAY_TTL_S * 1000);
    h.life.lendRelay("viewer-2");
    expect(h.life.lentRelays()).toEqual(["viewer-2"]);
    const [key, record] = [...h.kept.entries()].find(([, value]) => (value as { lent?: unknown }).lent !== undefined) ?? [];
    h.kept.set(key as string, { ...(record as object), lent: ["viewer-3", { username: "viewer-4", at: h.now() }] });
    expect(h.life.lentRelays()).toEqual(["viewer-4"]);
  });

  it("keeps a box whose task resumes before its tail ends, with no tail", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.taskWaiting();
    h.advance(5 * MINUTE);
    expect(await h.life.taskResumed()).toMatchObject({ state: "running", held: "task" });
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    h.advance(WAITING_TAIL_MS);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(0);
    expect(h.box.started).toHaveLength(1);
  });

  it("parks the developer's box at the end of its idle tail", async () => {
    const h = harness();
    expect(await h.life.startForDev()).toMatchObject({ state: "running", held: "idle", tailEndsAt: h.now() + TASK_TAIL_MS });
    h.advance(TASK_TAIL_MS);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(1);
  });

  it("tries a stop that failed again at the next alarm", async () => {
    const h = harness();
    await h.life.startForDev();
    h.box.destroyFails = 1;
    expect(await h.life.stop()).toMatchObject({ state: "running" });
    expect(h.logs.some(([event]) => event === "box.stop_failed")).toBe(true);
    expect(h.wakes.at(-1)).toBe(h.now() + 60_000);
    h.advance(60_000);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(1);
    expect(keptBox(h)).toBeUndefined();
  });
});

describe("a box across restarts", () => {
  it("reattaches when the object starts again: the timeout set again, monitor() again for a task, the alarm kept", async () => {
    const h = harness();
    await h.life.taskStarted();
    h.advance(3 * MINUTE);
    const after = h.restart();
    await after.wake();
    expect(h.box.timeouts).toEqual([INACTIVITY_TIMEOUT_MS, INACTIVITY_TIMEOUT_MS]);
    expect(h.box.monitors).toBe(2);
    expect(h.wakes.at(-1)).toBe(h.now() + KEEPALIVE_MS);
    expect(h.logs).toContainEqual(["box.reattached", { platform: "container", held: "task" }]);
    // The keep-alive alarm of the same instance sets nothing twice.
    h.advance(KEEPALIVE_MS);
    await after.alarm();
    expect(h.box.timeouts).toHaveLength(2);
    expect(h.box.monitors).toBe(2);
    expect(after.endpoint()?.start).toBe(h.box.started[0]?.env[START_ENV]);
  });

  it("forgets a box that went while nothing watched, metered to when it was last seen", async () => {
    const h = harness();
    await h.life.taskStarted();
    const startedAt = keptBox(h)?.startedAt ?? 0;
    h.advance(KEEPALIVE_MS);
    await h.life.alarm();
    const seenAt = h.now();
    h.box.isRunning = false;
    h.advance(START_GRACE_MS + 20 * MINUTE);
    await h.restart().wake();
    expect(keptBox(h)).toBeUndefined();
    expect(h.hooks.lost).toEqual(["gone"]);
    expect(meter(h)[MONTH]?.ms).toBe(seenAt - startedAt);
    expect(h.logs.some(([event, fields]) => event === "box.lost" && fields.reason === "gone")).toBe(true);
  });

  it("forgets a box that exits while a task runs in it", async () => {
    const h = harness();
    await h.life.taskStarted();
    h.box.exit();
    await h.life.alarm();
    expect(h.hooks.lost).toEqual(["exited"]);
    expect(keptBox(h)).toBeUndefined();
  });

  it("keeps a box's record while the container isn't there yet, and looks again at the next alarm", async () => {
    const h = harness();
    await h.life.taskStarted();
    h.setReach({ unavailable: "not_yet" });
    const after = h.restart();
    await after.wake();
    expect(keptBox(h)).toBeDefined();
    expect(h.wakes.at(-1)).toBe(h.now() + KEEPALIVE_MS);
    expect(h.logs).toContainEqual(["box.unavailable", { reason: "not_yet" }]);
    expect(await after.status(false)).toEqual({ state: "unavailable", reason: "not_yet" });
    h.setReach({ platform: h.box });
    await after.alarm();
    expect(h.box.timeouts).toHaveLength(2);
  });
});

describe("a box an earlier instance of the object left held by a task", () => {
  it("goes on its waiting tail at the next alarm and parks when no task takes it", async () => {
    const h = harness();
    await h.life.taskStarted("a");
    await h.restart().alarm();
    expect(keptBox(h)).toMatchObject({ held: "waiting", tasks: ["a"], tailEndsAt: h.now() + 35 * MINUTE });
    h.advance(35 * MINUTE);
    await h.restart().alarm();
    expect(keptBox(h)).toBeUndefined();
    expect(h.hooks.stopped).toEqual(["tail"]);
  });

  it("goes on a task's tail when it was started ahead of one that never launched", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.restart().alarm();
    expect(keptBox(h)).toMatchObject({ held: "idle", tailEndsAt: h.now() + 30 * MINUTE });
  });

  it("is held with no tail by the task that goes on in it, before or after that alarm", async () => {
    for (const first of ["task", "alarm"]) {
      const h = harness();
      await h.life.taskStarted("a");
      const after = h.restart();
      if (first === "alarm") {
        await after.alarm();
      }
      await after.taskResumed("a", { ifUp: true });
      await after.alarm();
      expect(keptBox(h)).toMatchObject({ held: "task", tasks: ["a"] });
      expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    }
  });

  it("stays up while a coding run holds it, and parks after that", async () => {
    const h = harness();
    await h.life.taskStarted("a");
    await h.life.takeHold("code", "run-1");
    const after = h.restart();
    await after.alarm();
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    await after.dropHold("code", "run-1");
    expect(keptBox(h)?.tailEndsAt).toBe(h.now() + 35 * MINUTE);
  });

  it("goes on a task's tail, which costs nobody, when the task that alone held it ends after that alarm", async () => {
    const h = harness();
    await h.life.taskStarted("a");
    const after = h.restart();
    await after.alarm();
    await after.taskLeft("a", { alone: true });
    const spent = Object.values(shares(h)).reduce((sum, usd) => sum + usd, 0);
    h.advance(30 * MINUTE);
    await after.alarm();
    expect(h.hooks.stopped).toEqual(["tail"]);
    expect(Object.values(shares(h)).reduce((sum, usd) => sum + usd, 0)).toBeCloseTo(spent, 9);
  });

  it("is stopped again at the next alarm when its stop failed", async () => {
    const h = harness();
    await h.life.taskStarted("a");
    h.box.destroyFails = 1;
    await h.life.stop();
    expect(keptBox(h)).toMatchObject({ held: "task", stopRetry: true });
    await h.restart().alarm();
    expect(keptBox(h)).toBeUndefined();
  });

  it("is left as it is by an instance whose own task works in it", async () => {
    const h = harness();
    await h.life.taskStarted("a");
    await ticks(h, 3);
    expect(keptBox(h)?.held).toBe("task");
  });
});

describe("a box that restarted under the record of it", () => {
  it("is let go of at a task's start, and a new box with a secret of its own takes the task", async () => {
    const h = harness();
    await h.life.taskStarted();
    const first = keptBox(h);
    // The container came back with another start's secret: the broker refuses this one's (rule 7).
    h.box.broker = () => (h.box.started.length === 1 ? 401 : 400);
    await h.life.taskEnded();
    expect(await h.life.taskStarted()).toMatchObject({ state: "running", held: "task" });
    expect(h.box.destroyed).toBe(1);
    expect(h.box.started).toHaveLength(2);
    expect(keptBox(h)?.secret).not.toBe(first?.secret);
    expect(h.hooks.lost).toEqual(["gone"]);
    expect(h.logs.some(([event, fields]) => event === "box.lost" && fields.reason === "restarted")).toBe(true);
  });

  it("is let go of when a waiting task is answered, and when a read starts", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.taskWaiting();
    h.box.broker = () => (h.box.started.length === 1 ? 401 : 400);
    expect(await h.life.taskResumed()).toMatchObject({ state: "running", held: "task" });
    expect(h.box.started).toHaveLength(2);
    await h.life.taskEnded();
    h.box.broker = () => (h.box.started.length === 2 ? 401 : 400);
    expect(await h.life.readStarted()).toMatchObject({ state: "running", held: "idle" });
    expect(h.box.started).toHaveLength(3);
  });

  it("keeps a box that answers with this start's secret, or does not answer", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.taskEnded();
    await h.life.taskStarted();
    await h.life.taskEnded();
    h.box.broker = () => undefined;
    await h.life.taskStarted();
    expect(h.box.started).toHaveLength(1);
    expect(h.box.destroyed).toBe(0);
  });

  it("fails the task's start when it can't be let go of, and keeps the record for the alarm", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.taskEnded();
    h.box.broker = () => 401;
    h.box.destroyFails = 1;
    expect(await h.life.taskStarted()).toEqual({ state: "failed", code: "start_refused" });
    expect(keptBox(h)).toBeDefined();
    expect(h.box.started).toHaveLength(1);
  });

  it("is a start that fails as wrong_start in the runner's box, which keeps the secret the runner gave it", async () => {
    const box = new FakeContainer();
    box.kind = "docker";
    box.given = { start: "A".repeat(22), secret: "B".repeat(43) };
    box.broker = () => 401;
    const h = harness({ box });
    expect(await h.life.taskStarted()).toEqual({ state: "failed", code: "wrong_start" });
    box.broker = () => 400;
    expect(await h.life.taskStarted()).toMatchObject({ state: "running" });
    box.broker = () => 401;
    await h.life.taskEnded();
    expect(await h.life.taskStarted()).toEqual({ state: "failed", code: "wrong_start" });
  });
});

describe("a box's image", () => {
  it("moves to a new image only at a task's start, and only when nothing held the box", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.taskEnded();
    h.box.images = { box: IMAGE_B };
    expect(await h.life.taskStarted()).toMatchObject({ state: "running", held: "task", image: "sha256:bbbb" });
    expect(h.hooks.stopped).toEqual(["image"]);
    expect(h.box.started.map((started) => started.image)).toEqual([IMAGE_A, IMAGE_B]);

    // A waiting task's answer keeps the box it has, whatever the newest image.
    await h.life.taskWaiting();
    h.box.images = { box: IMAGE_A };
    expect(await h.life.taskResumed()).toMatchObject({ state: "running", image: "sha256:bbbb" });
    expect(h.box.started).toHaveLength(2);
  });
});

describe("a box for a read", () => {
  it("comes up on its idle tail without the logins, and parks with nothing saved", async () => {
    const h = harness();
    expect(await h.life.readStarted()).toMatchObject({ state: "running", held: "idle", tailEndsAt: h.now() + TASK_TAIL_MS });
    expect(h.hooks.started).toBe(0);
    expect(h.box.monitors).toBe(0);
    h.advance(TASK_TAIL_MS);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(1);
    expect(h.hooks.stopped).toEqual([]);
  });

  it("keeps an idle box up 30 minutes more, and leaves a task's hold as it is", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.taskEnded();
    h.advance(6 * MINUTE);
    expect(await h.life.readStarted()).toMatchObject({ state: "running", held: "idle", tailEndsAt: h.now() + TASK_TAIL_MS });
    await h.life.taskStarted();
    expect(await h.life.readStarted()).toMatchObject({ state: "running", held: "task" });
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    expect(h.box.started).toHaveLength(1);
    expect(h.hooks.started).toBe(1);
  });

  it("brings the logins in when a task first holds a box a read started, and saves them before it parks", async () => {
    const h = harness();
    await h.life.readStarted();
    expect(await h.life.taskStarted()).toMatchObject({ state: "running", held: "task" });
    expect(h.box.started).toHaveLength(1);
    expect(h.hooks.started).toBe(1);
    await h.life.taskEnded();
    await h.life.taskStarted();
    expect(h.hooks.started).toBe(1);
    await h.life.stop();
    expect(h.hooks.stopped).toEqual(["asked"]);
  });

  it("waits while the container isn't there yet", async () => {
    const h = harness();
    h.setReach({ unavailable: "not_yet" });
    expect(await h.life.readStarted()).toEqual({ state: "unavailable", reason: "not_yet" });
    expect(h.box.started).toEqual([]);
  });
});

describe("wiping a box", () => {
  it("discards the box with no hook, and one the object has no record of", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.discard();
    expect(h.box.destroyed).toBe(1);
    expect(h.hooks.stopped).toEqual([]);
    expect(keptBox(h)).toBeUndefined();

    const orphan = harness();
    orphan.box.isRunning = true;
    await orphan.life.discard();
    expect(orphan.box.destroyed).toBe(1);
  });
});

describe("the box's endpoint", () => {
  it("upgrades as the broker takes your Sylo's connection: the subprotocol, the start's secret, no Origin", async () => {
    const h = harness();
    expect(h.life.endpoint()).toBeUndefined();
    await h.life.taskStarted();
    const endpoint = h.life.endpoint();
    expect(endpoint).toMatchObject({ port: BOX_PORT, start: h.box.started[0]?.env[START_ENV], secret: h.box.started[0]?.env[SECRET_ENV] });
    await endpoint?.upgrade();
    const upgrade = h.box.asked.at(-1);
    expect(upgrade?.path).toBe(BOX_PATH);
    expect(upgrade?.headers.get("upgrade")).toBe("websocket");
    expect(upgrade?.headers.get("sec-websocket-protocol")).toBe(BOX_SUBPROTOCOL);
    expect(upgrade?.headers.get("authorization")).toBe(`Bearer ${endpoint?.secret}`);
    expect(upgrade?.headers.has("origin")).toBe(false);
  });
});

describe("the box's meter", () => {
  it("keeps each month's starts and running time, the latest 13 months", async () => {
    const h = harness();
    // September 2025 to September 2026.
    const months = Array.from({ length: 13 }, (_, i) => new Date(Date.UTC(2025, 8 + i, 1)).toISOString().slice(0, 7));
    h.kept.set("box.meter", Object.fromEntries(months.map((month) => [month, { starts: 1, ms: 1 }])));
    await h.life.startForDev();
    const kept = meter(h);
    expect(Object.keys(kept)).toHaveLength(13);
    expect(kept).not.toHaveProperty("2025-09");
    expect(kept).toHaveProperty("2025-10");
    expect(kept[MONTH]).toEqual({ starts: 1, ms: 0 });
  });
});

describe("the box in Docker", () => {
  it("takes the start and secret the runner gave the box", async () => {
    const box = new FakeContainer();
    box.kind = "docker";
    box.given = { start: "A".repeat(22), secret: "B".repeat(43) };
    const h = harness({ box });
    expect(await h.life.startForDev()).toMatchObject({ state: "running", platform: "docker" });
    expect(keptBox(h)).toMatchObject({ start: "A".repeat(22), secret: "B".repeat(43) });
    expect(h.box.started[0]?.env).not.toHaveProperty("NEKO_WEBRTC_ICESERVERS_BACKEND");
  });

  it("gives a task one start in the runner's box, whose start and secret only the runner can change", async () => {
    const box = new FakeContainer();
    box.kind = "docker";
    box.given = { start: "A".repeat(22), secret: "B".repeat(43) };
    box.broker = () => undefined;
    const h = harness({ box });
    expect(await h.life.taskStarted()).toEqual({ state: "failed", code: "unhealthy" });
    expect(h.box.started).toHaveLength(1);
  });
});

describe("a box and the person's Sparks", () => {
  it("books the seconds a task held a box, at the instance's rate, and not the idle tail after it", async () => {
    const h = harness();
    await h.life.taskStarted();
    expect(h.booked).toEqual([]);
    h.advance(5 * MINUTE);
    await h.life.taskEnded();
    h.advance(TASK_TAIL_MS);
    await h.life.alarm();
    expect(h.hooks.stopped).toEqual(["tail"]);
    expect(h.booked).toHaveLength(1);
    expect(h.booked[0]).toBeCloseTo(((5 * MINUTE) / 1000) * INSTANCE_USD_PER_SECOND, 9);
    // The platform ran it all, and the meter says so.
    expect(meter(h)[MONTH]?.ms).toBe(5 * MINUTE + TASK_TAIL_MS);
    // About twenty-two cents an hour of box.
    expect(INSTANCE_USD_PER_SECOND * 3600).toBeCloseTo(0.22, 2);
  });

  it("starts no box where the person's Sylo lives on their computer, before its Sparks or its day are asked, for any start", async () => {
    const h = harness();
    h.allowing = false;
    h.setReach({ unavailable: "home" });
    const home = { state: "unavailable", reason: "home" };
    expect(await h.life.taskStarted()).toEqual(home);
    expect(await h.life.taskResumed()).toEqual(home);
    expect(await h.life.takeHold("computer", "run-1")).toEqual(home);
    expect(h.box.started).toHaveLength(0);
    expect(h.logs.filter(([event]) => event === "box.unavailable").map(([, fields]) => fields.reason)).toEqual(["home", "home", "home"]);
  });

  it("starts no box for a person whose Sparks are used up, and says why without starting anything", async () => {
    const h = harness();
    h.allowing = false;
    expect(await h.life.taskStarted()).toEqual({ state: "unavailable", reason: "no_sparks" });
    expect(h.box.started).toHaveLength(0);
    expect(meter(h)).toEqual({});
    h.allowing = true;
    expect(await h.life.taskStarted()).toMatchObject({ state: "running" });
  });
});

/** What the box's bookings logged, in order: their running time and whether each was the stop's. */
const byKind = (x: { readonly kind: string }, y: { readonly kind: string }): number => x.kind.localeCompare(y.kind);

function bookings(h: Harness): { readonly ms: number; readonly final: boolean }[] {
  return h.logs.filter(([event]) => event === "spend.box").map(([, fields]) => ({ ms: Number(fields.ms), final: fields.final === true }));
}

async function ticks(h: Harness, count: number, life: BoxLife = h.life): Promise<void> {
  for (let tick = 0; tick < count; tick++) {
    h.advance(KEEPALIVE_MS);
    await life.alarm();
  }
}

describe("a box's holds", () => {
  it("keeps a box a coding run holds up when the browser task in it ends, and parks it the task's tail after the run ends", async () => {
    const h = harness();
    await h.life.taskStarted();
    expect(await h.life.takeHold("code", "run-a")).toMatchObject({ state: "running", held: "task", holds: { code: 1 } });
    await h.life.taskEnded();
    expect(keptBox(h)).toMatchObject({ held: "idle", holds: [{ kind: "code", id: "run-a" }] });
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    // Well past the task's tail, and the box is still up for the run.
    await ticks(h, 10);
    expect(h.box.destroyed).toBe(0);
    const endedAt = h.now();
    await h.life.dropHold("code", "run-a");
    expect(keptBox(h)).toMatchObject({ held: "idle", tailEndsAt: endedAt + TASK_TAIL_MS });
    expect(keptBox(h)?.holds).toBeUndefined();
    h.advance(TASK_TAIL_MS - 1);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(0);
    h.advance(1);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(1);
    expect(h.hooks.stopped).toEqual(["tail"]);
    expect(h.logs).toContainEqual(["box.hold", { kind: "code", step: "dropped", holds: 0, tail_ms: TASK_TAIL_MS }]);
  });

  it("keeps a box a viewer watches up past its task's end, and parks it the task's tail after the last viewer leaves", async () => {
    const h = harness();
    await h.life.taskStarted();
    h.life.viewers(1);
    await h.life.taskEnded();
    await ticks(h, 5);
    expect(h.box.destroyed).toBe(0);
    h.life.viewers(0);
    const leftAt = h.now();
    expect(keptBox(h)?.tailEndsAt).toBe(leftAt + TASK_TAIL_MS);
    h.advance(TASK_TAIL_MS - 1);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(0);
    h.advance(1);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(1);
  });

  it("starts the tail only once the last hold goes, the waiting tail while a browser task waits on the person", async () => {
    const h = harness();
    expect(await h.life.takeHold("code", "run-a")).toMatchObject({ state: "running", held: "idle", holds: { code: 1 } });
    await h.life.takeHold("computer", "call-1");
    await h.life.taskStarted();
    await h.life.taskWaiting();
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    await h.life.dropHold("code", "run-a");
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    const lastAt = h.now();
    await h.life.dropHold("computer", "call-1");
    expect(keptBox(h)?.tailEndsAt).toBe(lastAt + WAITING_TAIL_MS);
    // A browser task's end with nothing else holding the box starts the task's tail, as ever.
    await h.life.taskEnded();
    expect(keptBox(h)?.tailEndsAt).toBe(h.now() + TASK_TAIL_MS);
    // A hold dropped twice, or never taken, changes nothing.
    await h.life.dropHold("code", "run-a");
    await h.life.dropHold("computer", "never");
    expect(keptBox(h)?.tailEndsAt).toBe(h.now() + TASK_TAIL_MS);
    expect(h.box.started).toHaveLength(1);
  });

  it("starts a box for a coding run with none of the person's logins, two starts at most, and brings them in when a browser task holds it", async () => {
    const h = harness();
    h.box.broker = () => (h.box.started.length < 2 ? undefined : 400);
    expect(await h.life.takeHold("code", "run-a")).toMatchObject({ state: "running", held: "idle", holds: { code: 1 } });
    expect(h.box.started).toHaveLength(2);
    expect(keptBox(h)).toMatchObject({ taskless: true, holds: [{ kind: "code", id: "run-a" }] });
    expect(h.hooks.started).toBe(0);
    expect(h.box.monitors).toBeGreaterThanOrEqual(1);
    expect(h.logs).toContainEqual([
      "box.started",
      { platform: "container", held: "idle", hold: "code", health: "broker", ready_ms: expect.any(Number), running_ms: expect.any(Number), attempt: 2 },
    ]);
    await h.life.taskStarted();
    expect(h.hooks.started).toBe(1);
    expect(keptBox(h)?.taskless).toBeUndefined();
  });

  it("keeps the box up under a coder's long build as a job past the two hours a coding run is held (a job's bound is four), and lets it park once the job's hold is dropped", async () => {
    const h = harness();
    await h.life.takeHold("job", "j1-a1b2c3");
    await ticks(h, (HOLD_BOUND_MS.code * 1.5) / KEEPALIVE_MS);
    expect(keptBox(h)?.holds).toHaveLength(1);
    expect(h.box.destroyed).toBe(0);
    await h.life.dropHold("job", "j1-a1b2c3");
    h.advance(TASK_TAIL_MS);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(1);
  });

  it("lets go of a hold whose holder never said it ended, past its bound, and logs it", async () => {
    const h = harness();
    await h.life.takeHold("code", "run-a");
    const takenAt = h.now();
    await ticks(h, HOLD_BOUND_MS.code / KEEPALIVE_MS - 1);
    expect(keptBox(h)?.holds).toHaveLength(1);
    await ticks(h, 1);
    expect(keptBox(h)?.holds).toBeUndefined();
    // The hold let go at its bound, not when the alarm found it, and the tail runs from there.
    expect(keptBox(h)?.tailEndsAt).toBe(takenAt + HOLD_BOUND_MS.code + TASK_TAIL_MS);
    expect(h.logs).toContainEqual(["box.hold", { kind: "code", step: "lapsed", ms: HOLD_BOUND_MS.code, holds: 0 }]);
    expect(h.box.destroyed).toBe(0);
    h.advance(TASK_TAIL_MS);
    await h.life.alarm();
    expect(h.box.destroyed).toBe(1);

    // A computer call holds the box for as long as its longest run.
    const call = harness();
    await call.life.takeHold("computer", "call-1");
    expect(KEEPALIVE_MS).toBeGreaterThan(HOLD_BOUND_MS.computer);
    await ticks(call, 1);
    expect(call.logs.some(([event, fields]) => event === "box.hold" && fields.step === "lapsed" && fields.kind === "computer")).toBe(true);
    expect(keptBox(call)?.tailEndsAt).toBe(call.now() - KEEPALIVE_MS + HOLD_BOUND_MS.computer + TASK_TAIL_MS);
  });

  it("keeps a box up for a job that goes on after its call, for the longest a job may run (browser-box rule 196)", async () => {
    const h = harness();
    expect(await h.life.takeHold("job", "job-1-j1")).toMatchObject({ state: "running", holds: { job: 1 } });
    await ticks(h, 20);
    expect(h.box.destroyed).toBe(0);
    expect(keptBox(h)?.holds).toHaveLength(1);
    await h.life.dropHold("job", "job-1-j1");
    expect(keptBox(h)?.holds).toBeUndefined();
    expect(keptBox(h)?.tailEndsAt).toBe(h.now() + TASK_TAIL_MS);
  });

  it("parks a box held by a job once the person has no Sparks left, and not one held by a coding run, whose own cap is its host's", async () => {
    const job = harness();
    await job.life.takeHold("job", "job-1-j1");
    job.allowing = false;
    await ticks(job, 1);
    expect(job.box.destroyed).toBe(1);
    expect(job.hooks.parked).toEqual(["cap"]);

    const code = harness();
    await code.life.takeHold("code", "run-a");
    code.allowing = false;
    await ticks(code, 1);
    expect(code.box.destroyed).toBe(0);
  });

  it("leaves a box a coding run holds up when an opened browser closes, and only the browser's hold goes", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.takeHold("code", "run-a");
    expect(await h.life.stop()).toMatchObject({ state: "running", held: "idle", holds: { code: 1 } });
    expect(h.box.destroyed).toBe(0);
    expect(h.hooks.stopped).toEqual([]);
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
  });

  it("moves no box a coding run holds to a new image, and keeps the holds across a restart of the object", async () => {
    const h = harness();
    await h.life.takeHold("code", "run-a");
    h.box.images = { box: IMAGE_B };
    expect(await h.life.taskStarted()).toMatchObject({ state: "running", image: "sha256:aaaa" });
    expect(h.box.started).toHaveLength(1);
    const after = h.restart();
    await after.wake();
    expect(h.box.monitors).toBe(2);
    expect(h.logs).toContainEqual(["box.reattached", { platform: "container", held: "task", holds: 1 }]);
    await after.taskEnded();
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    await after.dropHold("code", "run-a");
    expect(keptBox(h)?.tailEndsAt).toBe(h.now() + TASK_TAIL_MS);
  });

  it("lets go of a hold kept in a shape it can't read, so the box parks after its tail", async () => {
    const h = harness();
    await h.life.takeHold("code", "run-a");
    h.kept.set("box", { ...keptBox(h), holds: [{ kind: "elsewhere", id: 3 }] });
    await h.life.alarm();
    expect(keptBox(h)?.holds).toBeUndefined();
    expect(keptBox(h)?.tailEndsAt).toBe(h.now() + TASK_TAIL_MS);
    expect(await h.life.status(false)).not.toHaveProperty("holds");
  });
});

describe("the box's time booked as it runs", () => {
  it("books it at every keep-alive and only the rest at its stop, across a restart, adding up to one booking of the whole", async () => {
    const pieces = harness();
    await pieces.life.takeHold("code", "run-a");
    const startedAt = keptBox(pieces)?.startedAt ?? 0;
    await ticks(pieces, 4);
    expect(pieces.booked).toHaveLength(4);
    // A new instance books from where the last one did, never from the start again.
    const after = pieces.restart();
    await after.wake();
    await ticks(pieces, 3, after);
    pieces.advance(90_000);
    await after.dropHold("code", "run-a");
    pieces.advance(TASK_TAIL_MS);
    await after.alarm();
    expect(pieces.box.destroyed).toBe(1);
    const total = pieces.now() - startedAt;
    const logged = bookings(pieces);
    // The seven ticks, the span the hold's end settles as the hold's (its seconds are booked to the one that held the box, not to the tail after), and the tail's, which the
    // alarm that finds it ended settles as the lease of the tail lets go, so the stop has none left to book.
    expect(logged.map((each) => each.ms)).toEqual([...Array<number>(7).fill(KEEPALIVE_MS), 90_000, TASK_TAIL_MS]);
    expect(logged.reduce((sum, each) => sum + each.ms, 0)).toBe(total);
    expect(meter(pieces)[MONTH]?.ms).toBe(total);

    // The same box, with no tick between its start and its stop: one booking, of the same dollars.
    const once = harness();
    await once.life.takeHold("code", "run-a");
    once.advance(7 * KEEPALIVE_MS + 90_000);
    await once.life.dropHold("code", "run-a");
    once.advance(TASK_TAIL_MS);
    await once.life.alarm();
    // The hold's end settles the time it ran as the hold's, and the tail's end the time it ran: two bookings, of the same dollars as the ticks.
    expect(bookings(once)).toEqual([
      { ms: 7 * KEEPALIVE_MS + 90_000, final: false },
      { ms: TASK_TAIL_MS, final: false },
    ]);
    expect(pieces.booked.reduce((sum, usd) => sum + usd, 0)).toBeCloseTo(
      once.booked.reduce((sum, usd) => sum + usd, 0),
      9,
    );
  });

  it("books each span to what kept the box up in it: a hold's app, the span before a hold came to those that held it then, and the tail after the last hold to the last hold's", async () => {
    const h = harness();
    // A box the person's own turn read a page in: nothing holds it but that read, and the seconds to the time a hold comes are the reader's.
    await h.life.readStarted();
    h.advance(100_000);
    await h.life.takeHold("job", "job-1-j", "notes");
    expect(h.holders.at(-1)).toEqual([{ kind: "read", id: "person" }]);
    expect(bookings(h).at(-1)?.ms).toBe(100_000);
    await h.life.takeHold("code", "run-a");
    await ticks(h, 2);
    // Every tick since the second hold came is the three holders': the person's read (its tail runs 30 minutes), the app's job and the person's own coding run.
    const three = [
      { kind: "job", id: "job-1-j", app: "notes" },
      { kind: "code", id: "run-a" },
      { kind: "read", id: "person" },
    ];
    expect(h.holders.slice(-2).map((each) => [...each].sort(byKind))).toEqual([[...three].sort(byKind), [...three].sort(byKind)]);
    // A hold that goes settles its span to the holders it had, not to those left after it, and the app is kept in the box's record across a restart.
    const after = h.restart();
    await after.wake();
    h.advance(30_000);
    await after.dropHold("job", "job-1-j");
    expect(h.holders.at(-1)?.map((each) => each.app)).toEqual(expect.arrayContaining(["notes", undefined]));
    expect(bookings(h).at(-1)?.ms).toBe(30_000);
    h.advance(45_000);
    await after.dropHold("code", "run-a");
    expect(h.holders.at(-1)?.filter((each) => each.kind !== "read")).toEqual([{ kind: "code", id: "run-a" }]);
  });

  it("books a browser task's span to the browser, the person's own, and the span before it came to what held the box then", async () => {
    const h = harness();
    await h.life.takeHold("code", "run-a");
    h.advance(50_000);
    await h.life.taskStarted();
    expect(h.holders.at(-1)).toEqual([{ kind: "code", id: "run-a" }]);
    h.advance(60_000);
    await h.life.taskEnded();
    expect(h.holders.at(-1)).toEqual([
      { kind: "browser", id: "browser" },
      { kind: "code", id: "run-a" },
    ]);
    expect(bookings(h).map((each) => each.ms)).toEqual([50_000, 60_000]);
  });

  it("books nothing past when it was last seen for a box that is not known to run: one that died unwatched is metered to then, never to now, whichever write finds it", async () => {
    const h = harness();
    await h.life.taskStarted("r1");
    await ticks(h, 1);
    const booked = bookings(h).reduce((sum, each) => sum + each.ms, 0);
    h.box.isRunning = false;
    h.advance(10 * MINUTE);
    await h.life.taskEnded("r1");
    expect(bookings(h).reduce((sum, each) => sum + each.ms, 0)).toBe(booked);
  });

  it("books a box that went while nothing watched only up to when it was last seen, less what its ticks booked", async () => {
    const h = harness();
    await h.life.taskStarted();
    const startedAt = keptBox(h)?.startedAt ?? 0;
    await ticks(h, 2);
    const seenAt = h.now();
    h.box.isRunning = false;
    h.advance(START_GRACE_MS + 20 * MINUTE);
    await h.restart().wake();
    expect(keptBox(h)).toBeUndefined();
    expect(bookings(h).reduce((sum, each) => sum + each.ms, 0)).toBe(seenAt - startedAt);
    expect(bookings(h).every((each) => !each.final)).toBe(true);
  });
});

/** The box's running time booked to the person's day so far, from its `spend.box` lines. */
function bookedMs(h: Harness): number {
  return bookings(h).reduce((sum, each) => sum + each.ms, 0);
}

describe("the box's time and the account's ceiling", () => {
  it("keeps a box a task works in up past twelve hours of a day, every minute of it booked, and starts and holds it as ever after", async () => {
    const h = harness();
    await h.life.taskStarted();
    const startedAt = keptBox(h)?.startedAt ?? 0;
    await ticks(h, (13 * 60 * MINUTE) / KEEPALIVE_MS);
    expect(h.box.destroyed).toBe(0);
    expect(h.hooks.parked).toEqual([]);
    expect(h.now() - startedAt).toBeGreaterThan(12 * 60 * MINUTE);
    expect(bookedMs(h)).toBe(h.now() - startedAt);
    expect(h.booked.reduce((sum, usd) => sum + usd, 0)).toBeCloseTo(((h.now() - startedAt) / 1000) * INSTANCE_USD_PER_SECOND, 6);
    expect(await h.life.takeHold("code", "run-a")).toMatchObject({ state: "running", holds: { code: 1 } });
    expect(await h.life.readStarted()).toMatchObject({ state: "running" });
    expect(await h.life.status(false)).toMatchObject({ state: "running" });
    expect(h.logs.some(([event]) => event === "box.unavailable")).toBe(false);
    expect(h.kept.has("box.day")).toBe(false);
  });

  it("keeps a box a view holds up on a task waiting on the person past six hours, booked as any time is, and the answer finds it up", async () => {
    const h = harness();
    await h.life.taskStarted();
    const startedAt = keptBox(h)?.startedAt ?? 0;
    await h.life.taskWaiting();
    h.life.viewers(1);
    await ticks(h, (7 * 60 * MINUTE) / KEEPALIVE_MS);
    expect(h.box.destroyed).toBe(0);
    expect(bookedMs(h)).toBe(h.now() - startedAt);
    expect(bookedMs(h)).toBeGreaterThan(6 * 60 * MINUTE);
    expect(await h.life.taskResumed()).toMatchObject({ state: "running", held: "task" });
    expect(h.box.started).toHaveLength(1);
  });

  it("stops at the account's ceiling as before: no box starts with no Sparks left, and a running one a job holds parks, its home saved first", async () => {
    const h = harness();
    await h.life.taskStarted();
    const startedAt = keptBox(h)?.startedAt ?? 0;
    await ticks(h, (13 * 60 * MINUTE) / KEEPALIVE_MS);
    expect(await h.life.takeHold("job", "job-1-j1")).toMatchObject({ state: "running", holds: { job: 1 } });
    h.allowing = false;
    await ticks(h, 1);
    expect(h.box.destroyed).toBe(1);
    expect(h.hooks.parked).toEqual(["cap"]);
    // Every minute up to the park is booked: the ticks' and the stop's together.
    expect(bookedMs(h)).toBe(h.now() - startedAt);
    expect(await h.life.taskStarted()).toEqual({ state: "unavailable", reason: "no_sparks" });
    expect(await h.life.takeHold("code", "run-a")).toEqual({ state: "unavailable", reason: "no_sparks" });
    expect(h.box.started).toHaveLength(1);
  });

  it("books none of a task's idle tail, and books from where a task comes back", async () => {
    const h = harness();
    await h.life.taskStarted();
    h.advance(10 * MINUTE);
    await h.life.taskEnded();
    expect(bookedMs(h)).toBe(10 * MINUTE);
    await ticks(h, 6);
    expect(h.box.destroyed).toBe(0);
    expect(bookedMs(h)).toBe(10 * MINUTE);
    expect(h.booked.reduce((sum, usd) => sum + usd, 0)).toBeCloseTo(((10 * MINUTE) / 1000) * INSTANCE_USD_PER_SECOND, 9);
    await h.life.taskStarted();
    h.advance(5 * MINUTE);
    await h.life.alarm();
    expect(bookedMs(h)).toBe(15 * MINUTE);
    await h.life.taskEnded();
    h.advance(TASK_TAIL_MS);
    await h.life.alarm();
    expect(h.hooks.stopped).toEqual(["tail"]);
    expect(bookedMs(h)).toBe(15 * MINUTE);
    expect(meter(h)[MONTH]?.ms).toBe(10 * MINUTE + 24 * MINUTE + 5 * MINUTE + TASK_TAIL_MS);
  });

  it("books a box nothing but a read holds, and one a task waiting on the person alone holds", async () => {
    const read = harness();
    await read.life.readStarted();
    await ticks(read, 2);
    expect(bookedMs(read)).toBe(2 * KEEPALIVE_MS);
    const waiting = harness();
    await waiting.life.taskStarted();
    await waiting.life.taskWaiting();
    await ticks(waiting, 2);
    expect(bookedMs(waiting)).toBe(2 * KEEPALIVE_MS);
    expect(meter(waiting)[MONTH]?.ms).toBe(2 * KEEPALIVE_MS);
  });

  it("books the time from a read on a task's idle tail, so reads cannot keep a box up free", async () => {
    const h = harness();
    await h.life.taskStarted();
    h.advance(10 * MINUTE);
    await h.life.taskEnded();
    h.advance(20 * MINUTE);
    await h.life.readStarted();
    expect(keptBox(h)?.tailEndsAt).toBe(h.now() + TASK_TAIL_MS);
    // The tail before the read stayed free; the time after it is booked.
    expect(bookedMs(h)).toBe(10 * MINUTE);
    await ticks(h, 3);
    expect(bookedMs(h)).toBe(10 * MINUTE + 3 * KEEPALIVE_MS);
    h.advance(20 * MINUTE);
    await h.life.readStarted();
    await ticks(h, 2);
    expect(bookedMs(h)).toBeGreaterThan(10 * MINUTE + 3 * KEEPALIVE_MS + 2 * KEEPALIVE_MS);
  });

  it("gives a task that ends after a read a free tail again", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.taskEnded();
    await h.life.readStarted();
    await ticks(h, 1);
    expect(bookedMs(h)).toBe(KEEPALIVE_MS);
    await h.life.taskStarted();
    await h.life.taskEnded();
    await ticks(h, 2);
    expect(bookedMs(h)).toBe(KEEPALIVE_MS);
  });

  it("meters the span before a lapsed hold once: the tail it falls into does not meter it again", async () => {
    const h = harness();
    await h.life.taskStarted();
    const startedAt = h.now();
    await h.life.taskEnded();
    await h.life.takeHold("code", "run-a");
    await ticks(h, HOLD_BOUND_MS.code / KEEPALIVE_MS);
    expect(keptBox(h)?.holds).toBeUndefined();
    expect(meter(h)[MONTH]?.ms).toBe(h.now() - startedAt);
  });
});

/** What each owner of the box's seconds was booked, in USD: every booking of the harness, shared among its holders by the real `bookBox` (the person's is `person`). */
function shares(h: Harness): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (name: string) => (usd: number) => {
    out[name] = (out[name] ?? 0) + usd;
  };
  for (const [at, holders] of h.holders.entries()) {
    bookBox(h.booked[at] ?? 0, holders, {
      app: (app) => testRunGuard(add(app)),
      task: (runId) => testRunGuard(add(`task:${runId}`)),
      own: testPersonGuard(add("person")),
    });
  }
  return out;
}

const usdOf = (ms: number): number => (ms / 1000) * INSTANCE_USD_PER_SECOND;

/** Runs the alarm as the object sets it, every keep-alive or when the tail ends, until the box has parked. */
async function untilParked(h: Harness, life: BoxLife = h.life): Promise<void> {
  for (let tick = 0; tick < 200 && h.box.destroyed === 0; tick++) {
    const tail = keptBox(h)?.tailEndsAt;
    h.advance(tail === undefined ? KEEPALIVE_MS : Math.max(0, Math.min(KEEPALIVE_MS, tail - h.now())));
    await life.alarm();
  }
}

describe("whose the box's seconds are, read from the box's record alone", () => {
  it("is the app's for the seconds its job held the box before the person's browser task came, and shared with the job once the task is in", async () => {
    const h = harness();
    await h.life.takeHold("job", "job-1-j", "notes");
    h.advance(100_000);
    await h.life.taskStarted();
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(100_000), 9) });
    h.advance(60_000);
    await h.life.dropHold("job", "job-1-j");
    const split = shares(h);
    expect(split.notes).toBeCloseTo(usdOf(100_000 + 30_000), 9);
    expect(split.person).toBeCloseTo(usdOf(30_000), 9);
  });

  it("is the app's for the seconds its read brought the box up before the person's browser task came: the task's start does not take them", async () => {
    const h = harness();
    await h.life.readStarted("notes");
    h.advance(100_000);
    await h.life.taskStarted();
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(100_000), 9) });
  });

  it("is the reader's only for the 30 minutes its tail runs, however often the person reads after it", async () => {
    const h = harness();
    await h.life.readStarted("notes");
    // The person reads every 20 minutes for two hours, each read starting the box's tail again.
    for (let read = 0; read < 6; read++) {
      await ticks(h, (20 * MINUTE) / KEEPALIVE_MS);
      await h.life.readStarted();
    }
    await untilParked(h);
    const figure = shares(h);
    // The app's own tail ended 30 minutes after its read; for the last 10 of them the person's read held the box with it.
    expect(figure.notes).toBeCloseTo(usdOf(20 * MINUTE + 5 * MINUTE), 9);
    expect(Object.values(figure).reduce((sum, usd) => sum + usd, 0)).toBeCloseTo(usdOf(150 * MINUTE), 9);
  });

  it("is the app's for the whole tail after its computer call cold-started the box, and for the call", async () => {
    const h = harness();
    await h.life.takeHold("computer", "call-1", "notes");
    h.advance(10_000);
    await h.life.dropHold("computer", "call-1");
    await untilParked(h);
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(10_000 + TASK_TAIL_MS), 9) });
  });

  it("is the last hold's for the tail it leaves: a job of an app that ends last leaves the tail to the app, one of the person's to the person", async () => {
    const h = harness();
    await h.life.takeHold("job", "job-1-j", "notes");
    await h.life.takeHold("code", "run-a");
    h.advance(60_000);
    await h.life.dropHold("code", "run-a");
    h.advance(60_000);
    await h.life.dropHold("job", "job-1-j");
    await untilParked(h);
    const figure = shares(h);
    // 60 s of the two together, 60 s of the job, and the job's tail.
    expect(figure.person).toBeCloseTo(usdOf(30_000), 9);
    expect(figure.notes).toBeCloseTo(usdOf(30_000 + 60_000 + TASK_TAIL_MS), 9);
  });

  it("goes on being the app's across a restart in the middle of the tail it left", async () => {
    const h = harness();
    await h.life.takeHold("computer", "call-1", "notes");
    h.advance(10_000);
    await h.life.dropHold("computer", "call-1");
    await ticks(h, 2);
    const after = h.restart();
    await after.wake();
    await untilParked(h, after);
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(10_000 + TASK_TAIL_MS), 9) });
  });

  it("goes on being the reader's across a restart in the middle of its tail, the same read starting it again for whoever reads next", async () => {
    const h = harness();
    await h.life.readStarted("notes");
    await ticks(h, 2);
    const after = h.restart();
    await after.wake();
    await untilParked(h, after);
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(TASK_TAIL_MS), 9) });
  });

  it("books a hold that never said it ended only up to its bound, to the app whose it was, and the tail from there", async () => {
    const h = harness();
    await h.life.takeHold("computer", "call-1", "notes");
    // The alarm finds the hold two minutes past its bound; the seconds up to it are the hold's, those after are the tail it left, which are the app's too.
    await ticks(h, 1);
    const [first] = h.holders;
    expect(first).toEqual([{ kind: "computer", id: "call-1", app: "notes" }]);
    expect(bookings(h)[0]?.ms).toBe(HOLD_BOUND_MS.computer);
    expect(h.holders[1]).toEqual([{ kind: "tail", id: "computer:call-1", app: "notes" }]);
    await untilParked(h);
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(HOLD_BOUND_MS.computer + TASK_TAIL_MS), 9) });
  });

  it("is the reader's for a box a task left a tail on that a read then keeps up, until the read's own tail ends, and free again once a task ends", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.taskEnded();
    await h.life.readStarted("notes");
    await ticks(h, 1);
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(KEEPALIVE_MS), 9) });
  });

  it("keeps a read's share while a hold, not the task's free tail, keeps the box up when the task ends: the person's read is not the job app's cost", async () => {
    const h = harness();
    await h.life.takeHold("job", "job-1-j", "notes");
    await ticks(h, 1);
    await h.life.taskStarted();
    await h.life.readStarted();
    h.advance(60_000);
    await h.life.taskEnded();
    const before = shares(h);
    await ticks(h, (20 * MINUTE) / KEEPALIVE_MS);
    // The next 20 minutes, all inside the person's 30-minute read, are half the person's and half the app's.
    expect(shareSince(h, before)).toEqual({ notes: expect.closeTo(usdOf(10 * MINUTE), 9), person: expect.closeTo(usdOf(10 * MINUTE), 9) });
  });

  it("keeps another app's read share the same way: the job's app is not billed what the other app's read costs", async () => {
    const h = harness();
    await h.life.takeHold("job", "job-1-j", "notes");
    await ticks(h, 1);
    await h.life.taskStarted();
    await h.life.readStarted("todo");
    h.advance(60_000);
    await h.life.taskEnded();
    const before = shares(h);
    await ticks(h, (20 * MINUTE) / KEEPALIVE_MS);
    expect(shareSince(h, before)).toEqual({ notes: expect.closeTo(usdOf(10 * MINUTE), 9), todo: expect.closeTo(usdOf(10 * MINUTE), 9) });
  });

  it("holds one lease for a reader who reads again within its 30 minutes, so the reader is one holder in every split", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.readStarted("notes");
    await ticks(h, 2);
    await h.life.readStarted("notes");
    await ticks(h, 1);
    await h.life.readStarted("notes");
    expect((keptBox(h)?.leases ?? []).filter((lease) => lease.kind === "read" && lease.app === "notes")).toHaveLength(1);
    const before = shares(h);
    await ticks(h, (8 * MINUTE) / KEEPALIVE_MS);
    // The app is booked half of the box beside the person's task, not a third.
    expect(shareSince(h, before)).toEqual({ notes: expect.closeTo(usdOf((8 * MINUTE) / 2), 9), person: expect.closeTo(usdOf((8 * MINUTE) / 2), 9) });
  });

  it("ends an app's tail when the person's browser task takes the box inside it", async () => {
    const h = harness();
    await h.life.takeHold("computer", "call-1", "notes");
    h.advance(10_000);
    await h.life.dropHold("computer", "call-1");
    await ticks(h, 1);
    await h.life.taskStarted();
    const before = shares(h);
    await ticks(h, 2);
    expect(shareSince(h, before)).toEqual({ person: expect.closeTo(usdOf(2 * KEEPALIVE_MS), 9) });
  });

  it("shares the box with an app whose read comes while the person's browser task runs", async () => {
    const h = harness();
    await h.life.taskStarted();
    await ticks(h, 1);
    await h.life.readStarted("notes");
    const before = shares(h);
    await ticks(h, 2);
    expect(shareSince(h, before)).toEqual({ notes: expect.closeTo(usdOf(KEEPALIVE_MS), 9), person: expect.closeTo(usdOf(KEEPALIVE_MS), 9) });
  });

  it("books nothing for a read that only replaces the same reader's lease, whoever reads in turn", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.readStarted("notes");
    await h.life.readStarted();
    const booked = bookings(h).length;
    for (let turn = 0; turn < 5; turn++) {
      h.advance(1000);
      await h.life.readStarted("notes");
      h.advance(1000);
      await h.life.readStarted();
    }
    expect(bookings(h)).toHaveLength(booked);
  });

  it("books a box that went while nothing watched only up to when it was last seen, though a hold of its had lapsed by the time the alarm came", async () => {
    const h = harness();
    await h.life.takeHold("computer", "call-1", "notes");
    h.advance(60_000);
    await h.life.alarm();
    h.box.isRunning = false;
    // The call's bound (120 s) passed while nothing saw the box: it is the app's only for the 60 s it was seen running.
    h.advance(140_000);
    await h.life.alarm();
    expect(keptBox(h)).toBeUndefined();
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(60_000), 9) });
    expect(meter(h)[MONTH]?.ms).toBe(60_000);
  });

  it("books it the same when a restart of the object finds the box gone long after the hold's bound", async () => {
    const h = harness();
    await h.life.takeHold("computer", "call-1", "notes");
    h.advance(60_000);
    await h.life.alarm();
    h.box.isRunning = false;
    h.advance(START_GRACE_MS + 10 * MINUTE);
    await h.restart().wake();
    expect(keptBox(h)).toBeUndefined();
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(60_000), 9) });
    expect(meter(h)[MONTH]?.ms).toBe(60_000);
  });

  it("tells the record of a lapsed hold before a view or a relay is kept, so the span after the bound is the hold's tail, not nobody's", async () => {
    for (const write of [(life: BoxLife) => life.nextView(), (life: BoxLife) => life.keepRelay("relay-user")]) {
      const h = harness();
      await h.life.takeHold("computer", "call-1", "notes");
      h.advance(200_000);
      write(h.life);
      h.advance(10_000);
      write(h.life);
      await untilParked(h);
      expect(shares(h), String(write)).toEqual({ notes: expect.closeTo(usdOf(HOLD_BOUND_MS.computer + TASK_TAIL_MS), 9) });
    }
  });

  it("gives a hold that lapsed unannounced its own tail even when another hold drops before the alarm finds the lapse", async () => {
    const h = harness();
    await h.life.takeHold("computer", "x", "ax");
    h.advance(60_000);
    await h.life.takeHold("computer", "y", "ay");
    // x passes its bound (120 s) at 120 s; y drops at 150 s, before any alarm.
    h.advance(90_000);
    await h.life.dropHold("computer", "y");
    await untilParked(h);
    const figure = shares(h);
    // x held the box alone 60 s and with y 60 s (to its bound); y held it with x 60 s and alone 30 s, and the tail from 150 s is y's.
    expect(figure.ax).toBeCloseTo(usdOf(60_000 + 30_000), 9);
    expect(figure.ay).toBeCloseTo(usdOf(30_000 + 30_000 + TASK_TAIL_MS), 9);
  });

  it("books an app's call that never dropped to the app up to the moment the box exits on its own while watched, not the span past the call's bound to the person", async () => {
    const h = harness();
    await h.life.takeHold("computer", "call-1", "notes");
    // The call's bound (120 s) passes before any alarm, and the box exits at 200 s while `monitor()` watches it: it ran until then, with the hold told of past its bound.
    h.advance(200_000);
    h.box.exit();
    await h.life.alarm();
    expect(keptBox(h)).toBeUndefined();
    expect(h.hooks.lost).toEqual(["exited"]);
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(200_000), 9) });
    expect(meter(h)[MONTH]?.ms).toBe(200_000);
  });

  it("books a lapsed call's span to its app up to its bound when the box exits while watched with the person's task in it, and the rest to the person", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.takeHold("computer", "call-1", "notes");
    // The call's bound (120 s) passes with no alarm, and the box exits at 200 s while `monitor()` watches it: the record is settled to the exit, not to when it was last seen.
    h.advance(200_000);
    h.box.exit();
    await h.life.alarm();
    expect(keptBox(h)).toBeUndefined();
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(60_000), 9), person: expect.closeTo(usdOf(140_000), 9) });
    expect(meter(h)[MONTH]?.ms).toBe(200_000);
  });

  it("parks the box a tail after its last viewer leaves, though a hold of an app's call had lapsed unannounced while a task waits on the person: the viewer's write tells the record first", async () => {
    const h = harness();
    await h.life.taskStarted();
    await h.life.taskWaiting();
    await h.life.takeHold("computer", "call-1", "notes");
    // The call's bound (120 s) passed with no alarm; a viewer connects at 200 s and leaves at 230 s.
    h.advance(200_000);
    h.life.viewers(1);
    h.advance(30_000);
    h.life.viewers(0);
    await untilParked(h);
    expect(meter(h)[MONTH]?.ms).toBe(200_000 + 30_000 + WAITING_TAIL_MS);
  });

  it("lets go of no hold on a box the alarm could not reach, and books it only up to when it was last seen once it is reached and found gone", async () => {
    const h = harness();
    await h.life.takeHold("computer", "call-1", "notes");
    h.advance(60_000);
    await h.life.alarm();
    h.setReach({ unavailable: "not_yet" });
    // The call's bound passed while the box could not be reached: nothing is let go of or booked on a box that was not looked at.
    h.advance(140_000);
    await h.life.alarm();
    expect(keptBox(h)?.holds).toHaveLength(1);
    expect(keptBox(h)?.bookedTo).toBe(keptBox(h)?.seenAt);
    h.setReach({ platform: h.box });
    h.box.isRunning = false;
    h.advance(60_000);
    await h.life.alarm();
    expect(keptBox(h)).toBeUndefined();
    expect(shares(h)).toEqual({ notes: expect.closeTo(usdOf(60_000), 9) });
    expect(meter(h)[MONTH]?.ms).toBe(60_000);
  });

  describe("a write that does not look at the box first, on one that went while nothing watched", () => {
    /**
     * Each starts a box, sees it running at 60 s, loses it unwatched, writes after a gap (100 s unless the row says), and has the next alarm find it gone: 60 s is all that was
     * seen. A write that keeps the same holders books nothing either way, so a row's box has a hold that passes its bound in the gap where the write would otherwise be a no-op.
     */
    const writes: readonly (readonly [string, (h: Harness) => Promise<unknown> | unknown, (h: Harness) => Promise<unknown>, number?])[] = [
      [
        "a hold dropped while another holds",
        (h) => h.life.dropHold("job", "job-1"),
        async (h) => {
          await h.life.takeHold("computer", "call-1", "notes");
          await h.life.takeHold("job", "job-1");
        },
      ],
      ["the only hold dropped", (h) => h.life.dropHold("computer", "call-1"), (h) => h.life.takeHold("computer", "call-1", "notes")],
      [
        "a task that starts to wait, with a call whose bound passes in the gap",
        (h) => h.life.taskWaiting(),
        async (h) => {
          await h.life.taskStarted();
          await h.life.takeHold("computer", "call-1", "notes");
        },
        80_000,
      ],
      ["a task that ends", (h) => h.life.taskEnded(), (h) => h.life.taskStarted()],
    ];

    for (const [name, write, setup, gap = 40_000] of writes) {
      it(`books ${name} no further than it was seen`, async () => {
        const h = harness();
        await setup(h);
        h.advance(60_000);
        await h.life.alarm();
        h.box.isRunning = false;
        h.advance(gap);
        await write(h);
        h.advance(KEEPALIVE_MS);
        await h.life.alarm();
        expect(keptBox(h)).toBeUndefined();
        expect(meter(h)[MONTH]?.ms).toBe(60_000);
        const booked = Object.values(shares(h)).reduce((sum, usd) => sum + usd, 0);
        expect(booked).toBeCloseTo(usdOf(60_000), 9);
      });
    }
  });
});

/** What was booked to each owner since `before` (an earlier `shares(h)`), in USD. */
function shareSince(h: Harness, before: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, usd] of Object.entries(shares(h))) {
    const gain = usd - (before[name] ?? 0);
    if (gain > 1e-12) {
      out[name] = gain;
    }
  }
  return out;
}

describe("the browser tasks that hold the box, as the record names them", () => {
  const stored = (h: Harness): readonly string[] | undefined => keptBox(h)?.tasks;

  it("books the seconds a task used to that task alone, though it has left by the time anything asks: a cold start, a queue held across the end, and a box that reads as not running at first", async () => {
    const h = harness();
    // The platform reads "not running" for the first seconds after the start, as a cold one does, and a serial op holds the queue for 5 s across the task's end.
    await h.life.taskStarted("r1");
    h.box.isRunning = false;
    h.advance(10_000);
    h.box.isRunning = true;
    await ticks(h, 2);
    const held = h.life.taskEnded("r1");
    h.advance(5_000);
    await held;
    await h.life.taskLeft("r1");
    h.advance(10 * MINUTE);
    await h.life.alarm();
    const owed = shares(h);
    const total = h.booked.reduce((sum, usd) => sum + usd, 0);
    expect(total).toBeGreaterThan(0);
    expect(owed["task:r1"]).toBeCloseTo(total, 9);
    expect(owed["person"]).toBeUndefined();
  });

  it("names the tasks that hold it, and a task that ends is let go of in the same step as the box's own change, so no span is booked to a set that no longer holds it", async () => {
    const h = harness();
    await h.life.taskStarted("a");
    h.advance(10_000);
    await h.life.taskStarted("b");
    expect(stored(h)).toEqual(["a", "b"]);
    h.advance(20_000);
    await h.life.taskLeft("a");
    expect(stored(h)).toEqual(["b"]);
    h.advance(30_000);
    await h.life.taskEnded("b");
    expect(stored(h)).toBeUndefined();
    const owed = shares(h);
    expect(owed["task:a"]).toBeCloseTo(usdOf(10_000 + 20_000 / 2), 9);
    expect(owed["task:b"]).toBeCloseTo(usdOf(20_000 / 2 + 30_000), 9);
  });

  it("starts its tail when the last task it names ends and the caller knows of none working in it, as after a restart", async () => {
    const h = harness();
    await h.life.taskStarted("a");
    await h.life.taskStarted("b");
    await h.life.taskLeft("a", { alone: true });
    expect(keptBox(h)).toMatchObject({ held: "task", tasks: ["b"] });
    expect(keptBox(h)?.tailEndsAt).toBeUndefined();
    await h.life.taskLeft("b", { alone: false });
    expect(keptBox(h)?.held).toBe("task");

    const last = harness();
    await last.life.taskStarted("a");
    await last.life.taskLeft("a", { alone: true });
    expect(keptBox(last)?.held).toBe("idle");
    expect(keptBox(last)?.tailEndsAt).toBe(last.now() + 30 * MINUTE);

    const waits = harness();
    await waits.life.taskStarted("a");
    await waits.life.taskWaiting();
    await waits.life.taskLeft("a", { alone: true });
    expect(keptBox(waits)).toMatchObject({ held: "idle", tailEndsAt: waits.now() + 30 * MINUTE });
  });

  it("books a task that joins a running box nothing of the span before it joined", async () => {
    const h = harness();
    await h.life.takeHold("code", "run-a");
    h.advance(60_000);
    await h.life.taskStarted("r1");
    h.advance(30_000);
    await h.life.taskEnded("r1");
    const owed = shares(h);
    expect(owed["task:r1"]).toBeCloseTo(usdOf(30_000 / 2), 9);
  });

  it("is the first task's from the start for a box started ahead of any task, and the person's when none claims it", async () => {
    const h = harness();
    await h.life.taskStarted();
    h.advance(8_000);
    await h.life.taskStarted("r1");
    h.advance(12_000);
    await h.life.taskEnded("r1");
    expect(shares(h)["task:r1"]).toBeCloseTo(usdOf(20_000), 9);
    const none = harness();
    await none.life.taskStarted();
    none.advance(8_000);
    await none.life.taskEnded();
    expect(shares(none)["person"]).toBeCloseTo(usdOf(8_000), 9);
  });

  it("keeps the tasks across a restart, and a span booked after it lands on them", async () => {
    const h = harness();
    await h.life.taskStarted("r1");
    h.advance(20_000);
    const again = h.restart();
    expect(stored(h)).toEqual(["r1"]);
    h.advance(15_000);
    await again.taskEnded("r1");
    expect(shares(h)["task:r1"]).toBeCloseTo(usdOf(35_000), 9);
  });

  it("lets go of a task that ended while the box was held by a waiting one, and a task that waits keeps holding it", async () => {
    const h = harness();
    await h.life.taskStarted("a");
    await h.life.taskStarted("b");
    await h.life.taskWaiting("a");
    expect(stored(h)).toEqual(["b"]);
    expect(keptBox(h)?.held).toBe("waiting");
    await h.life.taskResumed("a");
    expect(stored(h)).toEqual(["b", "a"]);
    expect(keptBox(h)?.held).toBe("task");
  });

  it("names a task once, drops what is not a run id, and keeps no more than the most a box names", async () => {
    const h = harness();
    await h.life.taskStarted("a");
    await h.life.taskStarted("a");
    expect(stored(h)).toEqual(["a"]);
    h.kept.set("box", { ...(keptBox(h) as object), tasks: ["x", "x", 3, "", ...Array.from({ length: 40 }, (_, at) => `t${at}`)] });
    expect(h.restart().meter()).toBeDefined();
    await h.restart().taskStarted("late");
    expect(stored(h)?.length).toBeLessThanOrEqual(MOST_BOX_TASKS);
    expect(stored(h)).not.toContain(3);
  });

  it("books the spend line with how many tasks held the box, and no id", async () => {
    const h = harness();
    await h.life.taskStarted("secret-run");
    h.advance(10_000);
    await h.life.taskEnded("secret-run");
    const line = h.logs.find(([event]) => event === "spend.box");
    expect(line?.[1]).toMatchObject({ tasks: 1 });
    expect(JSON.stringify(h.logs)).not.toContain("secret-run");
  });
});
