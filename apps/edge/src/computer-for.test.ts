// The computer a work's words name (its steps, a job, the person's Ask, a task's wait): the one its call went to or it chose, else the one a call would go to,
// else the person's computers. A person with Macs alone gets a Mac's words with nothing read, as the labels did when they were fixed words.
import { askingLabel, type HostDetails, Hosts, type HostsHost, WAITING_FOR_MAC_LABEL, type Work, waitingForComputerLabel } from "@sylo/loop/hosts";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";
import { CommandJobs } from "./command-jobs.ts";
import { chosenComputer, computerFor, MacPicks } from "./mac-pick.ts";
import { jobLabel } from "./presence.ts";

const NOW = Date.UTC(2026, 10, 17, 12, 0, 0);
const SIGNAL = new AbortController().signal;
const LOOK = { op: "look", args: { app: "Notes" } } as const;

/** Storage that counts every read, of the links, the picks or anything else. */
class CountingHost implements HostsHost {
  readonly #kv = new Map<string, unknown>();
  reads = 0;
  readonly kv = {
    get: (key: string): unknown => {
      this.reads += 1;
      return this.#kv.get(key);
    },
    put: (key: string, value: unknown): void => void this.#kv.set(key, structuredClone(value)),
  };
  at = NOW;
  now(): number {
    return this.at;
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

interface Computer {
  readonly hostId: string;
  readonly platform: "macos" | "windows";
  readonly online: boolean;
}

/** The person's computers, linked and online as given, with a call of `calls`' works out on each host it names. */
async function account(computers: readonly Computer[], calls: Readonly<Record<string, string>> = {}) {
  const host = new CountingHost();
  const hosts = new Hosts(host);
  const picks = new MacPicks(host.kv);
  for (const computer of computers) {
    expect(await hosts.admit(computer.hostId, "s".repeat(43), computer.platform)).toBe(true);
    if (computer.online) {
      host.at += 1000;
      hosts.connected(computer.hostId, { state: "ready", ops: deviceHostOps, label: computer.hostId, machine: `machine-${computer.hostId}` });
    }
  }
  for (const [work, hostId] of Object.entries(calls)) {
    void hosts.callOn(hostId, workOf(work), LOOK, { signal: SIGNAL }).catch(() => undefined);
  }
  await settle();
  return { host, hosts, picks };
}

function workOf(id: string): Work {
  return { id, origin: "turn", sliceEndsAt: () => undefined, asking: () => undefined };
}

async function settle(): Promise<void> {
  for (let round = 0; round < 40; round++) {
    await Promise.resolve();
  }
}

const MAC = (online = true): Computer => ({ hostId: "mac-a", platform: "macos", online });
const PC = (online = true): Computer => ({ hostId: "pc-a", platform: "windows", online });

describe("a person with Macs alone", () => {
  it("has every work's computer said as a Mac, with nothing read, in every mode", async () => {
    const { host, hosts, picks } = await account(
      [MAC(), { hostId: "mac-b", platform: "macos", online: false }, { hostId: "mac-c", platform: "macos", online: true }],
      { "turn-1": "mac-a" },
    );
    picks.choose("run-1", "mac-b");
    host.reads = 0;
    const said = ["turn-1", "run-1", "run-2", undefined].flatMap((work) =>
      [false, true].map(() => computerFor({ hosts, picks, work, thisMachine: () => "machine-mac-c" })),
    );
    expect(new Set(said)).toEqual(new Set(["Mac"]));
    expect(host.reads).toBe(0);
    // The labels built from it are the fixed words they were.
    expect([askingLabel("Mac"), waitingForComputerLabel("Mac"), jobLabel({ namespace: "mac", action: "look" }, "Mac")]).toEqual([
      "Waiting for you on your Mac",
      WAITING_FOR_MAC_LABEL,
      "Working on your Mac",
    ]);
  });

  it("or with none linked, reads nothing either", async () => {
    const { host, hosts, picks } = await account([]);
    host.reads = 0;
    expect(computerFor({ hosts, picks, work: "turn-1" })).toBe("Mac");
    expect(host.reads).toBe(0);
  });
});

describe("a Mac and a PC", () => {
  it("name the Mac a task chose and waits for, while the PC is online", async () => {
    const { hosts, picks } = await account([MAC(false), PC()]);
    picks.choose("run-1", "mac-a");
    expect(waitingForComputerLabel(computerFor({ hosts, picks, work: "run-1" }))).toBe("Waiting for your Mac");
  });

  it("name the computer each work's call is out to, both online", async () => {
    const { hosts, picks } = await account([MAC(), PC()], { "turn-1": "mac-a", "turn-2": "pc-a" });
    const on = (work: string) => computerFor({ hosts, picks, work });
    expect([on("turn-1"), on("turn-2")]).toEqual(["Mac", "PC"]);
    expect(jobLabel({ namespace: "mac", action: "look" }, on("turn-1"))).toBe("Working on your Mac");
    expect(askingLabel(on("turn-2"))).toBe("Waiting for you on your PC");
  });

  it("name the computer a work's next call goes to: the only one online, or the one picked", async () => {
    const pcOnly = await account([MAC(false), PC()]);
    expect(computerFor({ ...pcOnly, work: "turn-1" })).toBe("PC");
    const both = await account([MAC(), PC()]);
    // With both online and none chosen or used, the one that connected most recently is meant.
    expect(computerFor({ ...both, work: "turn-1" })).toBe("PC");
    // The one the message came from is picked, else the one used last.
    expect(computerFor({ ...both, work: "turn-1", thisMachine: () => "machine-pc-a" })).toBe("PC");
    both.picks.remember("mac-a");
    expect(computerFor({ ...both, work: "run-1" })).toBe("Mac");
  });

  it("say their computers where no work is named: those online, else every one", async () => {
    expect(computerFor({ ...(await account([MAC(), PC()])), work: undefined })).toBe("computer");
    expect(computerFor({ ...(await account([MAC(), PC(false)])), work: undefined })).toBe("Mac");
    expect(computerFor({ ...(await account([MAC(false), PC(false)])), work: undefined })).toBe("computer");
  });
});

describe("the computer a task chose, as the conversation's task list names it", () => {
  it("is none for Macs alone, with nothing read, and the chosen one's where a PC is linked", async () => {
    const macs = await account([MAC(false)]);
    macs.picks.choose("run-1", "mac-a");
    macs.host.reads = 0;
    expect(chosenComputer(macs.hosts, macs.picks, "run-1")).toBeUndefined();
    expect(macs.host.reads).toBe(0);
    const mixed = await account([MAC(false), PC()]);
    mixed.picks.choose("run-1", "mac-a");
    expect([chosenComputer(mixed.hosts, mixed.picks, "run-1"), chosenComputer(mixed.hosts, mixed.picks, "run-2")]).toEqual(["Mac", undefined]);
  });
});

describe("a command shown as work", () => {
  it("keeps the turn it began in, and is shown as before", () => {
    const jobs = new CommandJobs(() => NOW);
    const look = { namespace: "mac", action: "look" };
    jobs.begin(look, false, "turn-1");
    expect(jobs.shown()).toEqual([look]);
    expect(jobs.shownWork()).toEqual([{ action: look, work: "turn-1" }]);
  });
});
