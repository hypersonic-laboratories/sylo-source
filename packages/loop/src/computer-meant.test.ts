// With a Mac and a PC, what a task or a turn says names the computer its work is on: its steps, the labels of a task waiting on one, a call a turn left
// running, and a host's own full line. The word comes from the work's own computer (`computerFor`), never from which of the person's are online.
import { syloCommandLine } from "@sylo/cli/catalog";
import { type Hands, NO_HANDS, type SyloContext } from "@sylo/cli/context";
import { fakeContext, memoryNotes } from "@sylo/cli/testing";
import type { ComputerWord } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Turns } from "./chats.ts";
import { type HostDetails, Hosts, type HostsHost, MAX_WAITING_CALLS, type Work } from "./hosts.ts";
import { type PromptMacs, type PromptTask, promptParts } from "./prompt.ts";
import { type RunFrame, Runs, type RunsHost, type RunWork } from "./runs.ts";
import { MAC_CALL_HOLD_MS } from "./sylo-tool.ts";
import { memoryStore, type ScriptedModel, scriptedModel, textOf } from "./testing.ts";
import type { TurnsHost } from "./turns.ts";

const LINE = syloCommandLine({ testActions: false, hands: true });
const NOW = Date.UTC(2026, 10, 17, 12, 0, 0);
const SIGNAL = new AbortController().signal;
const TASK = { title: "Type the paragraph", brief: "In Notes." };
/** A Mac that is offline and a PC that is online, as the prompt hears of them: together, the person's computers are their PC. */
const PC_ONLINE: PromptMacs = {
  linked: 2,
  online: 1,
  computers: [
    { platform: "macos", online: false },
    { platform: "windows", online: true },
  ],
};
/** Both online: together, the person's computers are "computer". */
const BOTH_ONLINE: PromptMacs = {
  linked: 2,
  online: 2,
  computers: [
    { platform: "macos", online: true },
    { platform: "windows", online: true },
  ],
};

afterEach(() => {
  vi.useRealTimers();
});

/** The computer each work is on, as the edge resolves it (`computerFor`), and each id it was asked about. */
function workComputers(words: Readonly<Record<string, ComputerWord>>) {
  const asked: (string | undefined)[] = [];
  const computerFor = (work: string | undefined): ComputerWord => {
    asked.push(work);
    return (work === undefined ? undefined : words[work]) ?? "computer";
  };
  return { asked, computerFor };
}

/** Tasks on hands of `hands`, among the person's computers `macs`, each run's own from `computerFor`. */
function tasks(
  model: ScriptedModel,
  hands: (work: RunWork) => Hands,
  where: {
    readonly macs: PromptMacs;
    readonly computerFor?: (runId: string) => ComputerWord;
    readonly chosenComputer?: (runId: string) => ComputerWord | undefined;
  },
) {
  const store = memoryStore();
  const frames: RunFrame[] = [];
  let ids = 0;
  const { computerFor, chosenComputer } = where;
  const host: RunsHost<SyloContext> = {
    transcript: store.transcript,
    runs: store.runs,
    mail: store.mail,
    checkpoints: store.checkpoints,
    reactions: store.reactions,
    thread: () => undefined,
    model: () => model.streamFn,
    tool: (access, work) => ({
      commandLine: LINE,
      ctx: { ...fakeContext({ now: NOW, runs: access, hands: hands(work) }).ctx, store: { notes: memoryNotes() } },
    }),
    hostOnline: () => false,
    macs: () => where.macs,
    send: (frame) => frames.push(frame),
    serialize: (task) => task(),
    changed: () => undefined,
    requeued: () => undefined,
    now: () => NOW,
    newId: () => `id${++ids}`,
    driveAt: () => undefined,
    driveNext: () => undefined,
    ended: () => undefined,
    ...(computerFor === undefined ? {} : { computerFor }),
    ...(chosenComputer === undefined ? {} : { chosenComputer }),
  };
  const runs = new Runs(host, {});
  return {
    runs,
    frames,
    start: () => runs.conversation({ source: () => LEGACY_SOURCE }).start(TASK, SIGNAL, undefined),
    drive: () => runs.drive({ endsAt: NOW + 600_000, retryCount: 0 }),
  };
}

const labels = (frames: readonly RunFrame[]): string[] => frames.flatMap((frame) => ("label" in frame && frame.label !== undefined ? [frame.label] : []));

/** The task list as the conversation's prompt says it, among the person's computers `macs`. */
function listed(going: readonly PromptTask[], macs: PromptMacs): string | undefined {
  return promptParts({ index: undefined, now: NOW, tail: true, tasks: going, macs }).find((part) => part.name === "tasks")?.text;
}

const waitsForMac = (work: RunWork): Hands => ({
  ...NO_HANDS,
  waitForMac: async (minutes) => {
    await work.waitForHost(NOW + minutes * 60_000);
    return "waiting";
  },
});

describe("a task on one of a Mac and a PC", () => {
  it("is listed to the conversation as waiting for the Mac it chose while the PC is online", async () => {
    const waiting = tasks(scriptedModel([{ commands: ["sylo mac wait --minutes 30"] }]), waitsForMac, {
      macs: PC_ONLINE,
      chosenComputer: (runId) => (runId === "id1" ? "Mac" : undefined),
    });
    await waiting.start();
    await waiting.drive();
    const going = waiting.runs.tasks(undefined);
    expect(going).toEqual([expect.objectContaining({ id: "id1", waitsFor: "mac", computer: "Mac" })]);
    expect(listed(going, PC_ONLINE)).toContain("(waiting for their Mac)");
  });

  it("is listed as waiting for the person's computers where it chose none", async () => {
    const waiting = tasks(scriptedModel([{ commands: ["sylo mac wait --minutes 30"] }]), waitsForMac, {
      macs: PC_ONLINE,
      chosenComputer: () => undefined,
    });
    await waiting.start();
    await waiting.drive();
    const going = waiting.runs.tasks(undefined);
    expect(going).toEqual([expect.not.objectContaining({ computer: expect.anything() })]);
    const offline: PromptMacs = { ...PC_ONLINE, online: 0, computers: PC_ONLINE.computers?.map((each) => ({ ...each, online: false })) ?? [] };
    expect(listed(going, offline)).toContain("(waiting for their computer)");
  });

  it("waits for the Mac it chose while the PC is online", async () => {
    const chose = workComputers({ id1: "Mac" });
    const waiting = tasks(
      scriptedModel([{ commands: ["sylo mac wait --minutes 30"] }]),
      (work) => ({
        ...NO_HANDS,
        waitForMac: async (minutes) => {
          await work.waitForHost(NOW + minutes * 60_000);
          return "waiting";
        },
      }),
      { macs: PC_ONLINE, computerFor: chose.computerFor },
    );
    await waiting.start();
    await waiting.drive();
    expect(waiting.frames.at(-1)).toEqual({ type: "run_update", runId: "id1", state: "waiting", label: "Waiting for your Mac" });
    expect(waiting.runs.label("id1")).toBe("Waiting for your Mac");
    expect(new Set(chose.asked)).toEqual(new Set(["id1"]));
  });

  it("waits for the person on the PC its call went to, and steps there, while both are online", async () => {
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const asking = tasks(
      scriptedModel([{ commands: ["sylo mac look --app Notepad"] }, { text: ["Done."] }]),
      (work) => ({
        ...NO_HANDS,
        call: async () => {
          work.asking(true);
          await answered;
          work.asking(false);
          return { outcome: "done", text: "Notepad window" };
        },
      }),
      { macs: BOTH_ONLINE, computerFor: workComputers({ id1: "PC" }).computerFor },
    );
    await asking.start();
    const driven = asking.drive();
    await vi.waitFor(() => expect(asking.runs.label("id1")).toBe("Waiting for you on your PC"));
    answer();
    await driven;
    expect(labels(asking.frames)).toContain("Looking at Notepad on your PC");
  });

  it("says a Mac's words where the host gives no word, as before", async () => {
    const plain = tasks(
      scriptedModel([{ commands: ["sylo mac look --app Notes"] }, { text: ["Done."] }]),
      () => ({ ...NO_HANDS, call: async () => ({ outcome: "done", text: "Notes window" }) }),
      { macs: { linked: 1, online: 1 } },
    );
    await plain.start();
    await plain.drive();
    expect(labels(plain.frames)).toContain("Looking at Notes on your Mac");
  });
});

/** A turn on hands of `hands`, among the person's computers `macs`, its own computer from `computerFor`; the steps it shows. */
function turn(model: ScriptedModel, hands: Hands, where: { readonly macs: PromptMacs; readonly computerFor: (turnId: string | undefined) => ComputerWord }) {
  const store = memoryStore();
  const steps: string[] = [];
  let ids = 0;
  const host: TurnsHost<SyloContext> = {
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: () => model.streamFn,
    tool: () => ({ commandLine: LINE, ctx: fakeContext({ now: NOW, hands }).ctx }),
    macs: () => where.macs,
    computerFor: where.computerFor,
    send: (frame) => {
      if (frame.type === "step" && frame.state === "running") {
        steps.push(frame.label);
      }
    },
    serialize: (task) => task(),
    turning: () => undefined,
    now: () => Date.now(),
    newId: () => `m${++ids}`,
    driveAt: () => undefined,
    routeAt: () => undefined,
  };
  const turns = new Turns(host);
  return {
    steps,
    /** The person's message, and the turn it starts once its quiet time has passed. */
    run: async (text: string): Promise<void> => {
      turns.admit((await store.transcript.admit({ from: "person", text, clientMessageId: "c1" }, Date.now())).message);
      vi.setSystemTime(Date.now() + 10_000);
      await turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
    },
  };
}

/** A turn's own computer: `word` for the turn, and "computer" (the person's together) with none named. */
function turnOn(word: ComputerWord) {
  const asked: (string | undefined)[] = [];
  const computerFor = (turnId: string | undefined): ComputerWord => {
    asked.push(turnId);
    return turnId === undefined ? "computer" : word;
  };
  return { asked, computerFor };
}

describe("a turn on one of a Mac and a PC, both online", () => {
  it("steps on the Mac its call goes to", async () => {
    vi.useFakeTimers({ now: NOW });
    const mac = turnOn("Mac");
    const words = turn(
      scriptedModel([{ commands: ["sylo mac look --app Notes"] }, { text: ["Done."] }]),
      { ...NO_HANDS, call: async () => ({ outcome: "done", text: "Notes window" }) },
      { macs: BOTH_ONLINE, computerFor: mac.computerFor },
    );
    await words.run("What's open in Notes?");
    expect(words.steps).toContain("Looking at Notes on your Mac");
    expect(mac.asked.length).toBeGreaterThan(0);
    expect(mac.asked.every((id) => id !== undefined)).toBe(true);
  });

  it("tells the model a call it left running is still running on the PC it went to", async () => {
    vi.useFakeTimers({ now: NOW });
    const model = scriptedModel([{ commands: ["sylo mac look --app Notepad"] }, { text: ["It's still going on your PC."] }]);
    const pc = turnOn("PC");
    const words = turn(model, { ...NO_HANDS, call: () => new Promise(() => undefined) }, { macs: BOTH_ONLINE, computerFor: pc.computerFor });
    const ran = words.run("Look at Notepad");
    await vi.advanceTimersByTimeAsync(MAC_CALL_HOLD_MS + 1000);
    await ran;
    const read = (model.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(read.join("\n")).toContain("still running on their PC");
    expect(pc.asked.length).toBeGreaterThan(0);
    expect(pc.asked.every((id) => id !== undefined)).toBe(true);
  });
});

class FakeHost implements HostsHost {
  readonly #kv = new Map<string, unknown>();
  readonly kv = { get: (key: string) => this.#kv.get(key), put: (key: string, value: unknown) => void this.#kv.set(key, structuredClone(value)) };
  now(): number {
    return NOW;
  }
  async sha256(bytes: Uint8Array): Promise<Uint8Array> {
    return bytes;
  }
  randomBytes(count: number): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(count));
  }
  send(): boolean {
    return true;
  }
  close(): void {}
  remember(_hostId: string, _details: HostDetails): void {}
  changed(): void {}
  connected(): void {}
  keysHeld(): boolean {
    return true;
  }
  log(): void {}
}

const look = (id: string): Work => ({ id, origin: "turn", sliceEndsAt: () => undefined, asking: () => undefined });

describe("a host's own line, with a Mac and a PC online", () => {
  it("is named as that host's when it has too much waiting to do", async () => {
    const hosts = new Hosts(new FakeHost());
    for (const [hostId, platform] of [
      ["mac-a", "macos"],
      ["pc-a", "windows"],
    ] as const) {
      expect(await hosts.admit(hostId, "s".repeat(43), platform)).toBe(true);
      hosts.connected(hostId, { state: "ready", ops: deviceHostOps, label: hostId });
    }
    for (const hostId of ["mac-a", "pc-a"]) {
      for (let index = 0; index <= MAX_WAITING_CALLS; index++) {
        void hosts.callOn(hostId, look(`${hostId}-${index}`), { op: "look", args: { app: "Notes" } }, { signal: SIGNAL }).catch(() => undefined);
      }
    }
    for (let round = 0; round < 40; round++) {
      await Promise.resolve();
    }
    await expect(hosts.callOn("mac-a", look("more"), { op: "look", args: { app: "Notes" } }, { signal: SIGNAL })).rejects.toMatchObject({
      error: { message: "The Mac has too much waiting to do already." },
    });
    await expect(hosts.callOn("pc-a", look("more"), { op: "look", args: { app: "Notes" } }, { signal: SIGNAL })).rejects.toMatchObject({
      error: { message: "The PC has too much waiting to do already." },
    });
    expect([hosts.hostOf("pc-a-3"), hosts.computerOf("pc-a"), hosts.computerOf("mac-a"), hosts.computers(), hosts.othersLinked()]).toEqual([
      "pc-a",
      "PC",
      "Mac",
      "computer",
      true,
    ]);
  });
});
