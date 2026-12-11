// The jail decision of `Computers` (the commands spec, rule 122): which kind of run a program is, decided at one place from the lane (limited or
// not), the workspace and the marks kept per workspace, and what each kind says of its own output.
import type { BrowserAnswer, BrowserCall } from "@sylo/cli/context";
import { ComputerRefused } from "@sylo/cli/context";
import type { Work } from "@sylo/loop/hosts";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { COMPUTER_JAIL_MINOR, COMPUTER_PART_BYTES, MAX_COMPUTER_HIDDEN } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import type { HomeReadiness } from "../box/home.ts";
import type { BoxStatus, HoldKind } from "../box/life.ts";
import type { BoxEndpoint } from "../box/platform.ts";
import { type ComputerPlace, Computers } from "./computers.ts";

const JID = "j1-a1b2c3";
const NOW = 5000;
type Folders = Record<string, { outside?: true; steered?: true }>;

/** The box as the jail decision reaches it: each call recorded with what the kept marks held when it went, and each run's `received` as a test says. */
function harness(
  options: { minor?: number; received?: () => number; start?: () => string; ready?: () => HomeReadiness; lose?: () => boolean; noJail?: () => boolean } = {},
) {
  const held = new Map<string, unknown>();
  const calls: { readonly op: string; readonly args: BrowserCall["args"]; readonly folders: Folders }[] = [];
  const kept = (key: string): unknown => (held.has(key) ? structuredClone(held.get(key)) : undefined);
  const foldersNow = (): Folders => ((kept("computer.folders") as { marks?: Folders } | undefined)?.marks ?? {}) as Folders;
  const answer = (request: BrowserCall): BrowserAnswer => {
    switch (request.op) {
      case "computer_run":
        if (options.lose?.() === true) {
          return { outcome: "lost" };
        }
        // A box whose jail could not be built answers a jailed run so, having run nothing (the browser-box spec, rule 161).
        if (options.noJail?.() === true && request.args.offline === "yes") {
          return { outcome: "refused", code: "unsupported", detail: "no_jail" };
        }
        return request.args.background === "yes"
          ? { outcome: "done", text: JSON.stringify({ job: JID }) }
          : { outcome: "done", text: JSON.stringify({ exit: 0, ms: 412, stopped: false, size: 3, parts: 1, received: options.received?.() ?? 0 }) };
      case "computer_output":
        return { outcome: "done", text: encodeBase64url(new TextEncoder().encode("ok\n")) };
      case "computer_put":
        return { outcome: "done", text: JSON.stringify({ put: Number(request.args.size) }) };
      case "computer_jobs":
        return { outcome: "done", text: JSON.stringify({ jobs: [{ id: JID, state: "ended", ms: 900, exit: 0, tail: "built\n" }] }) };
      default:
        return { outcome: "refused", code: "unsupported" };
    }
  };
  const computers = new Computers({
    box: {
      endpoint: () => ({ start: options.start?.() ?? "start-1" }) as BoxEndpoint,
      takeHold: async (_kind: HoldKind, _id: string) =>
        ({ state: "running", platform: "container", held: "idle", startedAt: 1000, image: "sha256:box" }) as BoxStatus,
      dropHold: async () => undefined,
    },
    bridge: {
      browser: (_work: Work) => ({
        call: async (request: BrowserCall) => {
          calls.push({ op: request.op, args: request.args, folders: foldersNow() });
          return answer(request);
        },
      }),
      ended: () => undefined,
      minor: options.minor ?? COMPUTER_JAIL_MINOR,
    },
    ...(options.ready === undefined ? {} : { home: { ready: async () => options.ready?.() ?? "plain", touched: () => undefined, tooLarge: () => false } }),
    storage: {
      kv: {
        get: <T>(key: string) => kept(key) as T | undefined,
        put: (key: string, value: unknown) => {
          held.set(key, structuredClone(value));
        },
      },
    },
    wakeAt: () => undefined,
    now: () => NOW,
    log: () => undefined,
  });
  const runs = () => calls.filter((call) => call.op === "computer_run");
  return { computers, calls, runs, held, foldersNow, kept };
}

/** A lane that is limited, one that is clean, and one whose limit can be turned on. */
const limited: ComputerPlace = { sliceEndsAt: () => undefined, limited: () => true };
const clean: ComputerPlace = { sliceEndsAt: () => undefined, limited: () => false };
const lane = (n: number): string => `0000000${n}-0000-4000-8000-000000000000`;

const code = { code: "print(1)", language: "python", seconds: 30 } as const;

describe("the jail decision: a limited lane's run goes offline in its folder, never refused (G1)", () => {
  it("sends offline and the folder, with the folder marked steered before anything is sent", async () => {
    const { computers, runs } = harness();
    const ran = await computers.forRun(lane(1), limited, undefined, true).run({ ...code, folder: "tidepool" });
    expect(runs()).toHaveLength(1);
    expect(runs()[0]?.args).toMatchObject({ offline: "yes", folder: "tidepool" });
    expect(runs()[0]?.args.hidden).toBeUndefined();
    // the mark was there when the box was asked (fail closed), not made after
    expect(runs()[0]?.folders).toEqual({ tidepool: { steered: true } });
    expect(ran.jail).toEqual({ kind: "offline", why: "limited" });
  });

  it("asking for the network changes nothing for a limited lane, and the root is the workspace when no folder is named", async () => {
    const { computers, runs } = harness();
    await computers.forRun(lane(1), limited, undefined, true).run({ ...code, network: true });
    expect(runs()[0]?.args).toMatchObject({ offline: "yes" });
    expect(runs()[0]?.args.folder).toBeUndefined();
    expect(runs()[0]?.folders).toEqual({ "": { steered: true } });
  });

  it("is limited when the lane cannot say, and when it throws", async () => {
    const { computers, runs } = harness();
    const throwing: ComputerPlace = {
      sliceEndsAt: () => undefined,
      limited: () => {
        throw new Error("no answer");
      },
    };
    await computers.forRun(lane(1), throwing, undefined, true).run({ ...code, folder: "tidepool", network: true });
    expect(runs()[0]?.args).toMatchObject({ offline: "yes", folder: "tidepool" });
  });

  it("starts a limited lane's job offline in its folder too, steered before it goes", async () => {
    const { computers, calls } = harness();
    const started = await computers.forRun(lane(1), limited, undefined, true).start({ code: "make test", language: "shell", folder: "tidepool" });
    const sent = calls.find((call) => call.args.background === "yes");
    expect(sent?.args).toMatchObject({ offline: "yes", folder: "tidepool", background: "yes" });
    expect(sent?.folders).toEqual({ tidepool: { steered: true } });
    expect(started.jail).toEqual({ kind: "offline", why: "limited" });
  });

  it("refuses a folder that is not one path part, and sends nothing", async () => {
    const { computers, calls } = harness();
    for (const folder of ["", "..", "a/b", ".", "x".repeat(81), "a b"]) {
      await expect(computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder, network: true })).rejects.toBeInstanceOf(ComputerRefused);
    }
    expect(calls).toEqual([]);
  });
});

describe("the jail decision: what a clean lane may do with the network (G2)", () => {
  it("is offline unless the run asked, in the folder it named", async () => {
    const { computers, runs } = harness();
    const ran = await computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" });
    expect(runs()[0]?.args).toMatchObject({ offline: "yes", folder: "tidepool" });
    expect(ran.jail).toEqual({ kind: "offline", why: "default" });
    // a clean lane's offline run marks nothing
    expect(runs()[0]?.folders).toEqual({});
  });

  it("with --network and a folder sends only the folder; with no folder it hides every steered workspace", async () => {
    const { computers, runs, foldersNow } = harness();
    // two workspaces written by limited lanes
    await computers.forRun(lane(1), limited, undefined, true).run({ ...code, folder: "tidepool" });
    await computers.forRun(lane(2), limited, undefined, true).run({ ...code, folder: "budgetkit" });
    const named = await computers.forRun(lane(3), clean, undefined, true).run({ ...code, folder: "garden", network: true });
    expect(runs()[2]?.args).toEqual(expect.objectContaining({ folder: "garden" }));
    expect(runs()[2]?.args.offline).toBeUndefined();
    expect(runs()[2]?.args.hidden).toBeUndefined();
    expect(named.jail).toEqual({ kind: "full" });
    const rooted = await computers.forRun(lane(4), clean, undefined, true).run({ ...code, network: true });
    expect(runs()[3]?.args.hidden).toBe("budgetkit/tidepool");
    expect(runs()[3]?.args.offline).toBeUndefined();
    expect(runs()[3]?.args.folder).toBeUndefined();
    expect(rooted.jail).toEqual({ kind: "full", hidden: ["budgetkit", "tidepool"] });
    expect(foldersNow().tidepool).toEqual({ steered: true });
  });

  it("with no steered workspace and no folder a full run goes exactly as it always did: nothing but the code", async () => {
    const { computers, runs } = harness();
    await computers.forRun(lane(1), clean, undefined, true).run({ ...code, network: true });
    const keys = Object.keys(runs()[0]?.args ?? {}).sort();
    expect(keys).toEqual(["data", "language", "part", "parts", "seconds", "size"]);
  });

  it("goes offline when the workspace or the root was written by limited work, whatever it asked", async () => {
    const { computers, runs } = harness();
    await computers.forRun(lane(1), limited, undefined, true).run({ ...code, folder: "tidepool" });
    const into = await computers.forRun(lane(2), clean, undefined, true).run({ ...code, folder: "tidepool", network: true });
    expect(into.jail).toEqual({ kind: "offline", why: "steered" });
    expect(runs()[1]?.args).toMatchObject({ offline: "yes", folder: "tidepool" });
    // another folder is not touched by it
    const other = await computers.forRun(lane(3), clean, undefined, true).run({ ...code, folder: "garden", network: true });
    expect(other.jail).toEqual({ kind: "full" });
    // the root steered covers every workspace
    await computers.forRun(lane(4), limited, undefined, true).run({ ...code });
    const covered = await computers.forRun(lane(5), clean, undefined, true).run({ ...code, folder: "garden", network: true });
    expect(covered.jail).toEqual({ kind: "offline", why: "steered" });
  });

  it("goes offline instead of hiding more steered workspaces than the box takes", async () => {
    const { computers, runs } = harness();
    for (let n = 0; n <= MAX_COMPUTER_HIDDEN; n++) {
      await computers.forRun(lane(1), limited, undefined, true).run({ ...code, folder: `w${n}` });
    }
    const ran = await computers.forRun(lane(2), clean, undefined, true).run({ ...code, network: true });
    expect(ran.jail).toEqual({ kind: "offline", why: "crowded" });
    expect(runs().at(-1)?.args.hidden).toBeUndefined();
    expect(runs().at(-1)?.args.offline).toBe("yes");
  });

  it("a full job is sent the same way, and a job with the network marks its folder outside before it goes", async () => {
    const { computers, calls } = harness();
    await computers.forRun(lane(1), limited, undefined, true).run({ ...code, folder: "tidepool" });
    await computers.forRun(lane(2), clean, undefined, true).start({ code: "npm ci", language: "shell", folder: "garden", network: true });
    const sent = calls.filter((call) => call.args.background === "yes").at(-1);
    expect(sent?.args).toMatchObject({ folder: "garden", background: "yes" });
    expect(sent?.args.offline).toBeUndefined();
    expect(sent?.folders.garden).toEqual({ outside: true });
  });
});

describe("what a run's output is, by the kind of run (G3)", () => {
  /** A box whose mark is set, by a full run that fetched in another workspace. */
  async function markedBox() {
    let received = 0;
    const box = harness({ received: () => received });
    received = 40_000;
    await box.computers.forRun(lane(9), clean, undefined, true).run({ ...code, folder: "scratch", network: true });
    received = 0;
    expect(box.kept("computer.box")).toMatchObject({ outside: true });
    return box;
  }

  it("leaves the lane clean for an offline run that reads a clean workspace, whatever the rest of the box holds", async () => {
    const { computers } = await markedBox();
    const ran = await computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" });
    expect(ran.jail).toEqual({ kind: "offline", why: "default" });
    expect(ran.outside).toBe(false);
    // and the next one, and one that prints anything at all: the files of a clean workspace are the person's
    expect((await computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" })).outside).toBe(false);
  });

  it("marks the lane when the workspace was written by limited work, or the root holds something from outside", async () => {
    const { computers } = await markedBox();
    await computers.forRun(lane(2), limited, undefined, true).run({ ...code, folder: "tidepool" });
    expect((await computers.forRun(lane(3), clean, undefined, true).run({ ...code, folder: "tidepool" })).outside).toBe(true);
    // an untouched workspace beside it is still clean
    expect((await computers.forRun(lane(3), clean, undefined, true).run({ ...code, folder: "garden" })).outside).toBe(false);
    // with no folder it sees every workspace, and the one that fetched, so it is outside; a workspace named does not see the other's marks
    expect((await computers.forRun(lane(3), clean, undefined, true).run({ ...code })).outside).toBe(true);
  });

  it("marks the lane for a run with the network when the box holds content from outside, and for one that fetched", async () => {
    const { computers } = await markedBox();
    expect((await computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool", network: true })).outside).toBe(true);
    const fresh = harness();
    expect((await fresh.computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool", network: true })).outside).toBe(false);
  });

  it("marks the workspace of a run that fetched outside, and the box; and no offline run marks anything", async () => {
    let received = 0;
    const { computers, foldersNow, kept } = harness({ received: () => received });
    await computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" });
    expect(foldersNow()).toEqual({});
    expect(kept("computer.box")).toMatchObject({ outside: false });
    received = 5000;
    await computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool", network: true });
    expect(foldersNow()).toEqual({ tidepool: { outside: true } });
    expect(kept("computer.box")).toMatchObject({ outside: true });
    // a no-folder run with the network that fetched writes anywhere: the root
    await computers.forRun(lane(1), clean, undefined, true).run({ ...code, network: true });
    expect(foldersNow()[""]).toEqual({ outside: true });
  });

  it("a run that ended without a whole answer, with the network, marks its workspace; offline, not", async () => {
    let lose = true;
    const { computers, foldersNow } = harness({ lose: () => lose });
    await expect(computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool", network: true })).rejects.toBeInstanceOf(ComputerRefused);
    expect(foldersNow()).toEqual({ tidepool: { outside: true } });
    await expect(computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "garden" })).rejects.toBeInstanceOf(ComputerRefused);
    expect(foldersNow()).toEqual({ tidepool: { outside: true } });
    lose = false;
  });

  it("a document put in marks the root, which covers every workspace", async () => {
    const { computers } = harness();
    expect((await computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" })).outside).toBe(false);
    await computers.forRun(lane(1), clean, undefined, true).put("notes.md", new TextEncoder().encode("from a mail"));
    expect((await computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" })).outside).toBe(true);
  });
});

describe("a box that cannot jail a run (G4)", () => {
  const old = COMPUTER_JAIL_MINOR - 1;

  it("takes none from a limited lane: the old refusal, nothing sent, nothing marked", async () => {
    const { computers, calls, held } = harness({ minor: old });
    await expect(computers.forRun(lane(1), limited, undefined, true).run({ ...code, folder: "tidepool" })).rejects.toMatchObject({ reason: "limited" });
    await expect(computers.forRun(lane(1), limited, undefined, true).run({ ...code })).rejects.toMatchObject({ reason: "limited" });
    await expect(computers.forRun(lane(1), limited, undefined, true).start({ code: "x", language: "shell" })).rejects.toMatchObject({ reason: "limited" });
    expect(calls).toEqual([]);
    expect(held.get("computer.folders")).toEqual(expect.objectContaining({ marks: {} }));
  });

  it("runs a clean lane's as it always did, with or without --network, and takes no --in", async () => {
    const { computers, runs } = harness({ minor: old });
    const plain = await computers.forRun(lane(1), clean, undefined, true).run({ ...code });
    await computers.forRun(lane(1), clean, undefined, true).run({ ...code, network: true });
    expect(plain.jail).toBeUndefined();
    expect(runs().map((call) => Object.keys(call.args).sort())).toEqual([
      ["data", "language", "part", "parts", "seconds", "size"],
      ["data", "language", "part", "parts", "seconds", "size"],
    ]);
    await expect(computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" })).rejects.toMatchObject({ reason: "no_folders" });
    expect(runs()).toHaveLength(2);
  });
});

describe("a box that cannot jail runs does not read the steered workspaces into a full run", () => {
  const old = COMPUTER_JAIL_MINOR - 1;
  const steeredBox = (folders: Folders) => {
    const box = harness({ minor: old });
    box.held.set("computer.folders", { marks: folders, start: "start-1" });
    box.held.set("computer.box", { outside: false, start: "start-1" });
    return box;
  };

  it("refuses clean work, nothing sent, when the root, its workspace or, with none named, any workspace was written by limited work", async () => {
    const some = steeredBox({ tidepool: { steered: true } });
    await expect(some.computers.forRun(lane(1), clean, undefined, true).run({ ...code })).rejects.toMatchObject({ reason: "limited" });
    await expect(some.computers.forRun(lane(1), clean, undefined, true).run({ ...code, network: true })).rejects.toMatchObject({ reason: "limited" });
    await expect(some.computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" })).rejects.toMatchObject({ reason: "limited" });
    await expect(some.computers.forRun(lane(1), clean, undefined, true).start({ code: "x", language: "shell" })).rejects.toMatchObject({ reason: "limited" });
    expect(some.calls).toEqual([]);
    const root = steeredBox({ "": { steered: true } });
    await expect(root.computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "garden" })).rejects.toMatchObject({ reason: "limited" });
    expect(root.calls).toEqual([]);
  });

  it("runs it as it always did when nothing is steered, and counts every visible mark in the output's marking", async () => {
    const marked = steeredBox({ tidepool: { outside: true } });
    const ran = await marked.computers.forRun(lane(1), clean, undefined, true).run({ ...code });
    expect(marked.runs()).toHaveLength(1);
    expect(ran.jail).toBeUndefined();
    expect(ran.outside).toBe(true);
    const clear = steeredBox({});
    expect((await clear.computers.forRun(lane(1), clean, undefined, true).run({ ...code })).outside).toBe(false);
  });

  it("answers whether ~/Sylo holds what limited work wrote, for the coding sessions the box hosts", async () => {
    const { computers } = steeredBox({ tidepool: { steered: true }, garden: { outside: true } });
    expect(computers.steered()).toBe(true);
    expect(computers.steered("tidepool")).toBe(true);
    expect(computers.steered("garden")).toBe(false);
    expect(steeredBox({ "": { steered: true } }).computers.steered("garden")).toBe(true);
    expect(steeredBox({ garden: { outside: true } }).computers.steered()).toBe(false);
  });
});

describe("a box start that says it could not build the jail takes its runs as a box below the jail minor does", () => {
  it("answers a clean lane's offline run once more, unjailed, in the same call: nothing marked, none of the seconds charged", async () => {
    const { computers, runs, held, foldersNow } = harness({ noJail: () => true });
    const ran = await computers.forRun(lane(1), clean, undefined, true).run({ ...code });
    expect(runs().map((call) => call.args.offline)).toEqual(["yes", undefined]);
    expect(ran.jail).toBeUndefined();
    expect(ran.outside).toBe(false);
    expect(foldersNow()).toEqual({});
    expect(held.get("computer.box")).toEqual(expect.objectContaining({ outside: false }));
    // only the second send ran, so only its time counts
    expect(held.get("computer.tasks")).toEqual({ [lane(1)]: expect.objectContaining({ ranMs: 412 }) });
    // the start is then remembered: the next run is not sent jailed again
    await computers.forRun(lane(1), clean, undefined, true).run({ ...code });
    expect(runs()).toHaveLength(3);
    expect(runs()[2]?.args.offline).toBeUndefined();
  });

  it("gives a limited lane the words of work the computer does not take, with no mark left from the first decision", async () => {
    const { computers, runs, foldersNow } = harness({ noJail: () => true });
    await expect(computers.forRun(lane(1), limited, undefined, true).run({ ...code, folder: "tidepool" })).rejects.toMatchObject({ reason: "limited" });
    expect(runs()).toHaveLength(1);
    expect(foldersNow()).toEqual({});
    await expect(computers.forRun(lane(1), limited, undefined, true).run({ ...code })).rejects.toMatchObject({ reason: "limited" });
    expect(runs()).toHaveLength(1);
  });

  it("refuses a clean lane's run, nothing more sent, when limited work wrote ~/Sylo; and a job is decided again the same way", async () => {
    const steered = harness({ noJail: () => true });
    await steered.computers
      .forRun(lane(2), limited, undefined, true)
      .run({ ...code })
      .catch(() => undefined);
    steered.held.set("computer.folders", { marks: { tidepool: { steered: true } }, start: "start-1" });
    await expect(steered.computers.forRun(lane(1), clean, undefined, true).run({ ...code })).rejects.toMatchObject({ reason: "limited" });
    expect(steered.runs()).toHaveLength(1);
    const job = harness({ noJail: () => true });
    const started = await job.computers.forRun(lane(1), clean, undefined, true).start({ code: "sleep 1", language: "shell" });
    expect(job.runs().map((call) => [call.args.offline, call.args.background])).toEqual([
      ["yes", "yes"],
      [undefined, "yes"],
    ]);
    expect(started.jail).toBeUndefined();
    expect(job.foldersNow()[""]).toEqual({ outside: true });
  });

  it("is tried afresh when the box starts again", async () => {
    let start = "start-1";
    let broken = true;
    const { computers, runs } = harness({ start: () => start, noJail: () => broken });
    await computers.forRun(lane(1), clean, undefined, true).run({ ...code });
    start = "start-2";
    broken = false;
    const ran = await computers.forRun(lane(1), clean, undefined, true).run({ ...code });
    expect(runs().at(-1)?.args.offline).toBe("yes");
    expect(ran.jail).toEqual({ kind: "offline", why: "default" });
  });
});

describe("a document put in by limited work", () => {
  it("marks the root steered, which a clean lane's put does not", async () => {
    const bytes = new TextEncoder().encode("from a page");
    const dirty = harness();
    await dirty.computers.forRun(lane(1), limited, undefined, true).put("notes.md", bytes);
    expect(dirty.foldersNow()[""]).toEqual({ outside: true, steered: true });
    const own = harness();
    await own.computers.forRun(lane(1), clean, undefined, true).put("notes.md", bytes);
    expect(own.foldersNow()[""]).toEqual({ outside: true });
  });
});

describe("a file of the person's put in as its own bytes", () => {
  // `sylo computer files --file` reaches the box by the put a document uses, so its marks are this put's: set before the first byte goes.
  it("marks the root before any part is sent, for every part, and steered too when limited work puts it", async () => {
    const bytes = Uint8Array.from({ length: COMPUTER_PART_BYTES * 2 + 5 }, (_, at) => at % 251);
    const own = harness();
    expect(own.foldersNow()).toEqual({});
    await own.computers.forRun(lane(1), clean, undefined, true).put("Q3-budget-final.xlsx", bytes);
    const puts = own.calls.filter((call) => call.op === "computer_put");
    expect(puts.map((call) => [call.args.name, call.args.part, call.args.parts])).toEqual([
      ["Q3-budget-final.xlsx", 1, 3],
      ["Q3-budget-final.xlsx", 2, 3],
      ["Q3-budget-final.xlsx", 3, 3],
    ]);
    // What the kept marks held when each part went: the root was outside before the first.
    expect(puts.map((call) => call.folders)).toEqual([{ "": { outside: true } }, { "": { outside: true } }, { "": { outside: true } }]);
    expect(own.kept("computer.box")).toMatchObject({ outside: true });
    const dirty = harness();
    await dirty.computers.forRun(lane(1), limited, undefined, true).put("Q3-budget-final.xlsx", bytes);
    expect(dirty.calls.filter((call) => call.op === "computer_put")[0]?.folders).toEqual({ "": { outside: true, steered: true } });
  });
});

describe("jobs and what they print", () => {
  it("an offline job's tail is outside only when its folder holds a mark when it is read; a job with the network's always", async () => {
    const { computers } = harness();
    const run = computers.forRun(lane(1), clean, undefined, true);
    await run.start({ code: "make test", language: "shell", folder: "tidepool" });
    expect((await run.jobs())[0]?.outside).toBe(false);
    // written since by limited work: its output is outside from then
    await computers.forRun(lane(2), limited, undefined, true).run({ ...code, folder: "tidepool" });
    await run.start({ code: "make test", language: "shell", folder: "tidepool" });
    expect((await run.jobs())[0]?.outside).toBe(true);
    // a job with the network
    const second = harness();
    const fetching = second.computers.forRun(lane(1), clean, undefined, true);
    await fetching.start({ code: "npm ci", language: "shell", folder: "garden", network: true });
    expect((await fetching.jobs())[0]?.outside).toBe(true);
  });

  it("a job the box has no note of counts as one with the network", async () => {
    const { computers } = harness();
    expect((await computers.forRun(lane(1), clean, undefined, true).jobs())[0]?.outside).toBe(true);
  });
});

describe("the marks settle with the box's start as its own mark does", () => {
  it("an empty home clears them, a restored home keeps them", async () => {
    let start = "start-1";
    let ready: HomeReadiness = "empty";
    const { computers, foldersNow } = harness({ start: () => start, ready: () => ready });
    await computers.forRun(lane(1), limited, undefined, true).run({ ...code, folder: "tidepool" });
    expect(foldersNow()).toEqual({ tidepool: { steered: true } });
    start = "start-2";
    ready = "restored";
    await computers.forRun(lane(2), clean, undefined, true).run({ ...code, folder: "garden" });
    expect(foldersNow()).toEqual({ tidepool: { steered: true } });
    start = "start-3";
    ready = "empty";
    await computers.forRun(lane(3), clean, undefined, true).run({ ...code, folder: "garden" });
    expect(foldersNow()).toEqual({});
  });

  it("a box already marked before folders were kept holds unknown content in ~/Sylo: the root is marked, and a restored home with no marks at all is too", async () => {
    const before = harness({ ready: () => "empty" });
    before.held.set("computer.box", { outside: true, start: "start-1" });
    expect((await before.computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" })).outside).toBe(true);
    expect(before.foldersNow()).toEqual({ "": { outside: true } });
    const restored = harness({ ready: () => "restored" });
    expect((await restored.computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" })).outside).toBe(true);
    const fresh = harness({ ready: () => "empty" });
    expect((await fresh.computers.forRun(lane(1), clean, undefined, true).run({ ...code, folder: "tidepool" })).outside).toBe(false);
  });

  it("keeps a workspace named like an object's own member as an ordinary name", async () => {
    const { computers, foldersNow } = harness();
    await computers.forRun(lane(1), limited, undefined, true).run({ ...code, folder: "__proto__" });
    expect(Object.hasOwn(foldersNow(), "__proto__")).toBe(true);
    expect((await computers.forRun(lane(2), clean, undefined, true).run({ ...code, folder: "constructor", network: true })).jail).toEqual({ kind: "full" });
  });
});
