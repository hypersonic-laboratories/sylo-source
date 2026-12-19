import { describe, expect, it } from "vitest";
import { USERS } from "./layout.ts";
import { type Child, type Exit, type ProcessSpec, type Service, StartError, Supervisor } from "./supervisor.ts";

/** A process that does what the test tells it: answer, end on its own, or end when a signal it heeds arrives. */
class FakeChild implements Child {
  readonly signals: NodeJS.Signals[] = [];
  readonly exited: Promise<Exit>;
  readonly output: Promise<string>;
  readonly spec: ProcessSpec;
  readonly heeds: readonly NodeJS.Signals[];
  readonly events: string[];
  answering = false;
  #end: (exit: Exit) => void = () => undefined;

  constructor(spec: ProcessSpec, heeds: readonly NodeJS.Signals[], events: string[], output = "") {
    this.spec = spec;
    this.heeds = heeds;
    this.events = events;
    this.exited = new Promise((resolve) => {
      this.#end = resolve;
    });
    this.output = this.exited.then(() => output);
  }

  kill(signal: NodeJS.Signals): void {
    this.signals.push(signal);
    this.events.push(`${this.spec.name} ${signal}`);
    if (signal === "SIGKILL" || this.heeds.includes(signal)) {
      this.end({ code: null, signal });
    }
  }

  end(exit: Exit): void {
    this.#end(exit);
  }
}

function harness(
  options: {
    readonly heeds?: Readonly<Record<string, readonly NodeJS.Signals[]>>;
    readonly outputs?: Readonly<Record<string, string>>;
    readonly stopBudgetMs?: number;
  } = {},
) {
  const children = new Map<string, FakeChild>();
  const events: string[] = [];
  const logs: string[] = [];
  let clock = 0;
  const supervisor = new Supervisor({
    spawn: (spec) => {
      events.push(`start ${spec.name}`);
      const child = new FakeChild(spec, options.heeds?.[spec.name] ?? ["SIGTERM", "SIGINT"], events, options.outputs?.[spec.name]);
      children.set(spec.name, child);
      if (spec.name.startsWith("step")) {
        child.end({ code: spec.name === "step-fails" ? 1 : 0, signal: null });
      }
      return child;
    },
    log: (event, fields) => logs.push(`${event} ${JSON.stringify(fields ?? {})}`),
    sleep: (ms) => {
      clock += ms;
      return new Promise((resolve) => setImmediate(resolve));
    },
    now: () => clock,
    ...(options.stopBudgetMs === undefined ? {} : { stopBudgetMs: options.stopBudgetMs }),
  });
  const service = (name: string, overrides: Partial<Service> = {}): Service => ({
    name,
    command: name,
    args: [],
    user: USERS.backend,
    env: {},
    ready: () => Promise.resolve(children.get(name)?.answering === true),
    readyTimeoutMs: 5_000,
    stopSignal: "SIGTERM",
    stopTimeoutMs: 1_000,
    ...overrides,
  });
  /** Starts a service that answers once spawned. */
  const up = async (name: string, overrides: Partial<Service> = {}): Promise<void> => {
    const started = supervisor.start(service(name, overrides));
    const child = children.get(name);
    if (child !== undefined) {
      child.answering = true;
    }
    await started;
  };
  return { supervisor, children, events, logs, service, up };
}

describe("the supervisor", () => {
  it("starts each service once the one before answers, and stops them newest first, each with its own signal", async () => {
    const { supervisor, events, up } = harness();
    await up("postgres", { stopSignal: "SIGINT" });
    await up("backend");
    await up("edge");
    await supervisor.stop();
    expect(events).toEqual(["start postgres", "start backend", "start edge", "edge SIGTERM", "backend SIGTERM", "postgres SIGINT"]);
  });

  it("waits for a service to answer before going on, and gives up when it never does", async () => {
    const { supervisor, children, service } = harness();
    let asked = 0;
    const slow = supervisor.start(
      service("backend", {
        ready: () => {
          asked += 1;
          return Promise.resolve(asked >= 3);
        },
      }),
    );
    await slow;
    expect(asked).toBe(3);
    await expect(supervisor.start(service("edge", { readyTimeoutMs: 1_000 }))).rejects.toThrow(/edge didn't answer in 1 s/);
    expect(children.get("edge")?.signals).toEqual([]);
  });

  it("stops the start when a service ends before it answers", async () => {
    const { supervisor, children, service } = harness();
    const starting = supervisor.start(service("backend"));
    children.get("backend")?.end({ code: 1, signal: null });
    await expect(starting).rejects.toThrow(new StartError("backend ended before it answered (exit 1)"));
  });

  it("reports the first service to end on its own, and stopping then reaches the others alone", async () => {
    const { supervisor, children, events, logs, up } = harness();
    await up("postgres", { stopSignal: "SIGINT" });
    await up("backend");
    await up("edge");
    children.get("backend")?.end({ code: 1, signal: null });
    expect(await supervisor.ended).toEqual({ name: "backend", exit: { code: 1, signal: null } });
    await supervisor.stop();
    expect(events.slice(3)).toEqual(["edge SIGTERM", "postgres SIGINT"]);
    expect(logs[3]).toBe('service.ended {"service":"backend","exit":"exit 1"}');
  });

  it("kills a service that doesn't stop in its time, and goes on to the next", async () => {
    const { supervisor, children, events, up } = harness({ heeds: { edge: [] } });
    await up("backend");
    await up("edge");
    await supervisor.stop();
    expect(children.get("edge")?.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(events.slice(2)).toEqual(["edge SIGTERM", "edge SIGKILL", "backend SIGTERM"]);
  });

  it("keeps the whole stop inside its budget: the last service gets what is left of it, never more than its own time", async () => {
    const { supervisor, logs, up } = harness({ heeds: { edge: [], postgres: [] }, stopBudgetMs: 5_000 });
    await up("postgres", { stopSignal: "SIGINT", stopTimeoutMs: 9_000 });
    await up("edge", { stopTimeoutMs: 3_000 });
    await supervisor.stop();
    const stopped = logs.filter((line) => line.startsWith("service.stopped"));
    expect(stopped).toEqual(['service.stopped {"service":"edge","ms":3000,"killed":1}', 'service.stopped {"service":"postgres","ms":2000,"killed":1}']);
  });

  it("doesn't count a stopped service as one that ended on its own", async () => {
    const { supervisor, logs, up } = harness();
    await up("backend");
    await supervisor.stop();
    let ended = false;
    void supervisor.ended.then(() => {
      ended = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toBe(false);
    expect(logs.some((line) => line.startsWith("service.ended"))).toBe(false);
  });

  it("runs a one-shot step to its end, refuses a failed one, and returns captured output without logging it", async () => {
    const { supervisor, logs } = harness({ outputs: { "step-key": '{"private":"secret"}' } });
    await expect(supervisor.run({ name: "step-key", command: "x", args: [], user: USERS.backend, env: {}, capture: true })).resolves.toBe(
      '{"private":"secret"}',
    );
    await expect(supervisor.run({ name: "step-fails", command: "x", args: [], user: USERS.backend, env: {} })).rejects.toThrow(/step-fails failed \(exit 1\)/);
    expect(logs.join("\n")).not.toContain("secret");
  });

  it("starts nothing once stopping", async () => {
    const { supervisor, service } = harness();
    await supervisor.stop();
    await expect(supervisor.start(service("edge"))).rejects.toThrow(/stopping/);
    await expect(supervisor.run({ name: "step-x", command: "x", args: [], user: USERS.backend, env: {} })).rejects.toThrow(/stopping/);
  });

  it("stops the start at once on a service that says it never will answer as configured, naming why", async () => {
    const { supervisor, service } = harness();
    await expect(supervisor.start(service("edge", { ready: () => Promise.resolve("session_keys_invalid") }))).rejects.toThrow(
      new StartError("edge refuses its configuration: session_keys_invalid"),
    );
  });
});

describe("the start's time", () => {
  // A start as the image runs one, up to its edge, on a clock that moves on a minute as each process starts: a time read late, or read anew, shows.
  async function startUpToTheEdge() {
    const made = 1_765_000_000_123;
    let clock = made;
    const spawned: { readonly name: string; readonly env: Readonly<Record<string, string>>; readonly at: number }[] = [];
    const supervisor = new Supervisor({
      spawn: (spec) => {
        clock += 60_000;
        spawned.push({ name: spec.name, env: spec.env, at: clock });
        const child = new FakeChild(spec, ["SIGTERM", "SIGINT"], []);
        if (spec.name === "session-key" || spec.name === "migrate") {
          child.end({ code: 0, signal: null });
        }
        return child;
      },
      log: () => undefined,
      sleep: () => new Promise((resolve) => setImmediate(resolve)),
      now: () => clock,
    });
    const service = (name: string, more: Partial<Service> = {}): Service => ({
      name,
      command: name,
      args: [],
      user: USERS.edge,
      env: { PATH: "/usr/bin" },
      ready: () => Promise.resolve(true),
      readyTimeoutMs: 5_000,
      stopSignal: "SIGTERM",
      stopTimeoutMs: 1_000,
      ...more,
    });
    await supervisor.run({ name: "session-key", command: "node", args: [], user: USERS.backend, env: {} });
    await supervisor.start(service("postgres"));
    await supervisor.run({ name: "migrate", command: "node", args: [], user: USERS.backend, env: {} });
    await supervisor.start(service("backend"));
    await supervisor.start(service("edge", { startTimeIn: "SERVER_STARTED" }));
    await supervisor.stop();
    return { made, supervisor, spawned };
  }

  it("is the clock as the supervisor was made, before the keys, Postgres, the migrations and the backend started", async () => {
    const { made, supervisor, spawned } = await startUpToTheEdge();
    expect(supervisor.began).toBe(made);
    expect(spawned.map((each) => each.name)).toEqual(["session-key", "postgres", "migrate", "backend", "edge"]);
    expect(spawned.every((each) => each.at > supervisor.began)).toBe(true);
  });

  it("is given exactly, as digits, to the process that names a variable for it, and to no other, whose environments are as given", async () => {
    const { made, spawned } = await startUpToTheEdge();
    const edge = spawned.find((each) => each.name === "edge");
    expect(edge?.env).toEqual({ PATH: "/usr/bin", SERVER_STARTED: String(made) });
    for (const other of spawned.filter((each) => each.name !== "edge")) {
      expect("SERVER_STARTED" in other.env, other.name).toBe(false);
    }
  });
});
