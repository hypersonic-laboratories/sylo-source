// A task's own copy of a repo on the computer (the commands spec, rules 122 and 124), through `Computers` and a box that answers Sylo's fixed scripts:
// which folder each task's `--in` goes to, what a run is kept from, what each step of a land sends and in what order, and the marks carried before a byte
// moves. The scripts themselves are run with real git in packages/protocol/src/box/lane-scripts.test.ts.
import type { BrowserAnswer, BrowserCall } from "@sylo/cli/context";
import { ComputerRefused } from "@sylo/cli/context";
import type { Work } from "@sylo/loop/hosts";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { COMPUTER_JAIL_MINOR, MAX_COMPUTER_HIDDEN, MAX_COMPUTER_SECONDS } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import { type ComputerPlace, Computers } from "../computer/computers.ts";
import { LANES_KEY } from "./lanes.ts";
import type { BoxStatus, HoldKind } from "./life.ts";
import type { BoxEndpoint } from "./platform.ts";

// biome-ignore lint/security/noSecrets: a made-up commit id, not a secret
const SHA = "0123456789abcdef0123456789abcdef01234567";
type Folders = Record<string, { outside?: true; steered?: true }>;

/** What each of Sylo's fixed scripts is told, from the code that arrives: no other part of the box is pretended. */
type Kind = "open" | "carry" | "out" | "land" | "base" | "other";
const kindOf = (source: string): Kind => {
  if (source.includes("KNOWN = ")) {
    return "open";
  }
  if (source.includes("SRC = [")) {
    return "carry";
  }
  if (source.includes("BRANCH = ")) {
    return "land";
  }
  if (source.includes('"--update-head-ok"')) {
    return "base";
  }
  return source.includes("sylo-out.bundle") ? "out" : "other";
};

type Said = Partial<Record<Kind, (code: string) => string>>;

const status = (value: Record<string, unknown>): string => `noise\nSYLO-LANE ${JSON.stringify(value)}\n`;

/** What the box says to each of Sylo's fixed programs when a test says nothing else, and "ok" to any other. */
const DEFAULT_SAID: Record<Kind, string> = {
  open: status({ status: "made" }),
  out: status({ status: "ready", sha: SHA }),
  carry: status({ status: "copied" }),
  land: status({ status: "landed", sha: SHA }),
  base: status({ status: "fetched" }),
  other: "ok\n",
};

interface Seen {
  readonly op: string;
  readonly args: BrowserCall["args"];
  readonly folders: Folders;
  readonly kind: Kind;
  readonly code: string;
}

/** The box's answers to the calls that are not a run or its output. */
function elsewhere(request: BrowserCall, files: readonly string[]): BrowserAnswer | undefined {
  switch (request.op) {
    case "computer_files":
      return { outcome: "done", text: JSON.stringify({ files: files.map((path) => ({ path, size: 1 })), more: 0 }) };
    case "computer_file":
      return { outcome: "done", text: JSON.stringify({ size: 0, parts: 0 }) };
    case "computer_run":
    case "computer_output":
      return undefined;
    default:
      return { outcome: "refused", code: "unsupported" };
  }
}

function harness(
  options: { said?: Said; start?: () => number; minor?: number; hold?: (id: string) => void; files?: () => string[]; live?: (runId: string) => boolean } = {},
) {
  const held = new Map<string, unknown>();
  const calls: Seen[] = [];
  const kept = (key: string): unknown => (held.has(key) ? structuredClone(held.get(key)) : undefined);
  const foldersNow = (): Folders => ((kept("computer.folders") as { marks?: Folders } | undefined)?.marks ?? {}) as Folders;
  let output: Uint8Array = new Uint8Array();
  const parts = new Map<string, string>();
  let started = 1000;
  const answer = (request: BrowserCall): BrowserAnswer => {
    if (request.op === "computer_output") {
      return { outcome: "done", text: encodeBase64url(output) };
    }
    const other = elsewhere(request, options.files?.() ?? ["tp/a.txt"]);
    if (other !== undefined) {
      return other;
    }
    const piece = String(request.args.data ?? "");
    parts.set("code", `${parts.get("code") ?? ""}${new TextDecoder().decode(decodeBase64url(piece) ?? new Uint8Array())}`);
    if (Number(request.args.part) < Number(request.args.parts)) {
      return { outcome: "done", text: "{}" };
    }
    const source = parts.get("code") ?? "";
    parts.delete("code");
    const kind = kindOf(source);
    const text = options.said?.[kind]?.(source) ?? DEFAULT_SAID[kind];
    output = new TextEncoder().encode(text);
    if (request.args.background === "yes") {
      return { outcome: "done", text: JSON.stringify({ job: "j1-a1b2c3" }) };
    }
    return { outcome: "done", text: JSON.stringify({ exit: 0, ms: 12, stopped: false, size: output.length, parts: 1, received: 0 }) };
  };
  const holds: string[] = [];
  const computers = new Computers({
    box: {
      endpoint: () => ({ start: `start-${started}` }) as BoxEndpoint,
      takeHold: async (_kind: HoldKind, id: string) => {
        holds.push(id);
        options.hold?.(id);
        return { state: "running", platform: "container", held: "idle", startedAt: options.start?.() ?? started, image: "sha256:box" } as BoxStatus;
      },
      dropHold: async () => undefined,
    },
    bridge: {
      browser: (_work: Work) => ({
        call: async (request: BrowserCall) => {
          const source = request.op === "computer_run" ? new TextDecoder().decode(decodeBase64url(String(request.args.data ?? "")) ?? new Uint8Array()) : "";
          calls.push({
            op: request.op,
            args: request.args,
            folders: foldersNow(),
            kind: request.op === "computer_run" ? kindOf(source) : "other",
            code: source,
          });
          return answer(request);
        },
      }),
      ended: () => undefined,
      minor: options.minor ?? COMPUTER_JAIL_MINOR,
    },
    storage: {
      kv: {
        get: <T>(key: string) => kept(key) as T | undefined,
        put: (key: string, value: unknown) => {
          held.set(key, structuredClone(value));
        },
      },
    },
    wakeAt: () => undefined,
    now: () => 5000,
    log: () => undefined,
    ...(options.live === undefined ? {} : { live: options.live }),
  });
  const runs = () => calls.filter((call) => call.op === "computer_run");
  /** The runs that were the model's own (not one of Sylo's fixed scripts). */
  const models = () => runs().filter((call) => call.kind === "other");
  const steps = () => runs().filter((call) => call.kind !== "other");
  const restart = () => {
    started += 1;
  };
  return { computers, calls, runs, models, steps, held, foldersNow, kept, holds, restart };
}

const clean: ComputerPlace = { sliceEndsAt: () => undefined, limited: () => false };
const limited: ComputerPlace = { sliceEndsAt: () => undefined, limited: () => true };
const task = (n: number): string => `0000000${n}-0000-4000-8000-000000000000`;
const code = { code: "make test", language: "shell", seconds: 30 } as const;
const LANE = /^tp\.lane-[0-9a-f]{8}$/;

describe("a task's --in goes to its own copy of the repo (N1)", () => {
  it("two tasks get two folders, each made once, and the run says which", async () => {
    const box = harness();
    const one = box.computers.forRun(task(1), clean);
    const two = box.computers.forRun(task(2), clean);
    const first = await one.run({ ...code, folder: "tp" });
    const second = await two.run({ ...code, folder: "tp" });
    await one.run({ ...code, folder: "tp" });
    const folders = box.models().map((call) => call.args.folder);
    expect(folders[0]).toMatch(LANE);
    expect(folders[1]).toMatch(LANE);
    expect(folders[0]).not.toBe(folders[1]);
    expect(folders[2]).toBe(folders[0]);
    expect(first.lane).toEqual({ folder: folders[0], repo: "tp" });
    expect(second.lane).toEqual({ folder: folders[1], repo: "tp" });
    // one root run to make each copy, none for the third run
    expect(box.steps().filter((call) => call.kind === "open")).toHaveLength(2);
    expect(box.models().every((call) => call.args.folder !== "tp")).toBe(true);
  });

  it("a conversation's turn works in the repo itself and makes no copy", async () => {
    const box = harness();
    const ran = await box.computers.forRun(task(1), clean, undefined, true).run({ ...code, folder: "tp" });
    expect(box.runs()).toHaveLength(1);
    expect(box.runs()[0]?.args.folder).toBe("tp");
    expect(ran.lane).toBeUndefined();
  });

  it("a job goes to the task's copy too", async () => {
    const box = harness();
    const started = await box.computers.forRun(task(1), clean).start({ code: "make", language: "shell", folder: "tp" });
    expect(started.lane?.folder).toMatch(LANE);
    expect(box.models()[0]?.args).toMatchObject({ offline: "yes", folder: started.lane?.folder, background: "yes" });
  });

  it("refuses a task that names another task's copy, and sends nothing", async () => {
    const box = harness();
    const one = await box.computers.forRun(task(1), clean).run({ ...code, folder: "tp" });
    const mine = one.lane?.folder ?? "";
    const before = box.calls.length;
    await expect(box.computers.forRun(task(2), clean).run({ ...code, folder: mine })).rejects.toMatchObject({ reason: "unavailable" });
    await expect(box.computers.forRun(task(2), clean).run({ ...code, folder: "tp.lane-ffffffff" })).rejects.toMatchObject({ reason: "unavailable" });
    await expect(box.computers.forRun(task(2), clean).start({ ...code, folder: mine })).rejects.toBeInstanceOf(ComputerRefused);
    expect(box.calls.length).toBe(before);
    // its own is fine
    const own = await box.computers.forRun(task(1), clean).run({ ...code, folder: mine });
    expect(box.models().at(-1)?.args.folder).toBe(mine);
    expect(own.lane).toBeUndefined();
  });

  it("a task's run without --in has every other task's copy kept out of its sight, offline and with the network, and never its own", async () => {
    const box = harness();
    const a = await box.computers.forRun(task(1), clean).run({ ...code, folder: "tp" });
    const b = await box.computers.forRun(task(2), clean).run({ ...code, folder: "tp" });
    await box.computers.forRun(task(3), clean).run({ ...code });
    await box.computers.forRun(task(3), clean).run({ ...code, network: true });
    const [offline, full] = box.models().slice(-2);
    const both = [a.lane?.folder, b.lane?.folder].sort().join("/");
    expect(offline?.args).toMatchObject({ offline: "yes", hidden: both });
    expect(offline?.args.folder).toBeUndefined();
    expect(full?.args.hidden).toBe(both);
    expect(full?.args.offline).toBeUndefined();
    // task 1 sees its own copy, not task 2's, and not the repo it has a copy of: the repo moves only by land
    await box.computers.forRun(task(1), clean).run({ ...code });
    expect(box.models().at(-1)?.args.hidden).toBe(["tp", b.lane?.folder].join("/"));
    await box.computers.forRun(task(1), clean).run({ ...code, network: true });
    expect(box.models().at(-1)?.args.hidden).toBe(["tp", b.lane?.folder].join("/"));
    // a conversation's turn is unchanged
    await box.computers.forRun(task(4), clean, undefined, true).run({ ...code });
    expect(box.models().at(-1)?.args.hidden).toBeUndefined();
  });

  it("refuses a run that would have to hide more copies than the box takes, never running it with copies in sight", async () => {
    const box = harness();
    for (let n = 0; n <= MAX_COMPUTER_HIDDEN; n++) {
      await box.computers.forRun(`${task(1).slice(0, -2)}${String(n).padStart(2, "0")}`, clean).run({ ...code, folder: "tp" });
    }
    const before = box.calls.length;
    await expect(box.computers.forRun(task(9), clean).run({ ...code })).rejects.toMatchObject({ reason: "unavailable" });
    await expect(box.computers.forRun(task(9), clean).start({ code: "x", language: "shell" })).rejects.toMatchObject({ reason: "unavailable" });
    expect(box.calls.length).toBe(before);
  });

  it("counts only the copies of tasks that are still running: stale records never refuse a task,", async () => {
    const ids = Array.from({ length: MAX_COMPUTER_HIDDEN + 1 }, (_, n) => `${task(1).slice(0, -2)}${String(n).padStart(2, "0")}`);
    let running = new Set<string>(ids);
    const box = harness({ live: (runId) => running.has(runId) || runId === task(9) });
    for (const id of ids) {
      await box.computers.forRun(id, clean).run({ ...code, folder: "tp" });
    }
    // 33 other tasks that are running still refuse, as before
    await expect(box.computers.forRun(task(9), clean).run({ ...code })).rejects.toMatchObject({ reason: "unavailable" });
    // the same 33 records, their tasks gone (the end of each lost to a restart): nothing is hidden, and the task's run is not refused
    running = new Set();
    await box.computers.forRun(task(9), clean).run({ ...code });
    expect(box.models().at(-1)?.args.hidden).toBeUndefined();
    await box.computers.forRun(task(9), clean).run({ ...code, network: true });
    expect(box.models().at(-1)?.args.hidden).toBeUndefined();
    // some running: only those are hidden
    running = new Set(ids.slice(0, 2));
    await box.computers.forRun(task(9), clean).run({ ...code });
    expect(String(box.models().at(-1)?.args.hidden).split("/")).toHaveLength(2);
  });

  it("lists, and takes, nothing of another task's copy, and reads its own through the repo's name", async () => {
    let named: string[] = [];
    const box = harness({ files: () => named });
    const ran = await box.computers.forRun(task(1), clean).run({ ...code, folder: "tp" });
    const mine = ran.lane?.folder ?? "";
    const theirs = (await box.computers.forRun(task(2), clean).run({ ...code, folder: "tp" })).lane?.folder ?? "";
    named = ["tp/a.txt", `${mine}/a.txt`, `${theirs}/b.txt`];
    // the box's listing names three folders; this task sees the repo and its own copy, not the other's
    const listing = await box.computers.forRun(task(1), clean).list();
    expect(listing.files.map((file) => file.path)).toEqual(["tp/a.txt", `${mine}/a.txt`]);
    const chat = await box.computers.forRun(task(5), clean, undefined, true).list();
    expect(chat.files).toHaveLength(3);
    await box.computers.forRun(task(1), clean).take("tp/out/x.txt", 100);
    expect(box.calls.at(-1)?.args.path).toBe(`${mine}/out/x.txt`);
    const other = await box.computers.forRun(task(2), clean).take(`${mine}/x`, 100);
    expect(other).toEqual({ kind: "missing" });
    await box.computers.forRun(task(2), clean, undefined, true).take("tp/x.txt", 100);
    expect(box.calls.at(-1)?.args.path).toBe("tp/x.txt");
  });
});

describe("the steps run isolated and with the time a run gets (N2)", () => {
  it("sends every root step as the isolated interpreter, by shell, and every step with the most seconds a run has", async () => {
    const box = harness({ said: { out: () => status({ status: "ready", sha: SHA }), land: () => status({ status: "behind" }) } });
    const one = box.computers.forRun(task(1), clean);
    await one.run({ ...code, folder: "tp" });
    await one.land?.("tp");
    const roots = box.steps().filter((call) => call.kind === "open" || call.kind === "carry");
    expect(roots.map((call) => call.kind)).toEqual(["open", "carry", "carry"]);
    for (const call of roots) {
      expect(call.args.language).toBe("shell");
      expect(call.code).toMatch(/^exec \/usr\/bin\/python3 -I -S - <<'SYLO_LANE_PROGRAM'\n/);
      expect(call.args.offline).toBe("yes");
      expect(call.args.seconds).toBe(MAX_COMPUTER_SECONDS);
    }
    const folders = box.steps().filter((call) => call.kind === "out" || call.kind === "land" || call.kind === "base");
    expect(folders).toHaveLength(3);
    for (const call of folders) {
      expect(call.args.seconds).toBe(MAX_COMPUTER_SECONDS);
    }
  });
});

describe("the copy is made once, and only of a repo (N2)", () => {
  it("a repo that is not there is the task's own to make: it works in it, and a later task copies it", async () => {
    const box = harness({ said: { open: () => status({ status: "no_repo", missing: true }) } });
    const maker = box.computers.forRun(task(1), clean);
    const ran = await maker.run({ ...code, folder: "newrepo" });
    await maker.run({ ...code, folder: "newrepo" });
    expect(ran.lane).toBeUndefined();
    expect(box.models().map((call) => call.args.folder)).toEqual(["newrepo", "newrepo"]);
    // asked once, not at each run
    expect(box.steps().filter((call) => call.kind === "open")).toHaveLength(1);
    // the maker has nothing to land
    await expect(maker.land?.("newrepo")).resolves.toEqual({ kind: "no_lane" });
  });

  it("a folder that is no git repo, or is too large, is run in as it always was, and not looked at again", async () => {
    for (const said of ["no_repo", "too_large"]) {
      const box = harness({ said: { open: () => status({ status: said }) } });
      const one = box.computers.forRun(task(1), clean);
      await one.run({ ...code, folder: "plain" });
      await one.run({ ...code, folder: "plain" });
      expect(box.models().map((call) => call.args.folder)).toEqual(["plain", "plain"]);
      expect(box.steps().filter((call) => call.kind === "open")).toHaveLength(1);
    }
  });

  it("refuses a run when a folder of the copy's name is there and the record has none, and when the box says nothing", async () => {
    const taken = harness({ said: { open: () => status({ status: "taken" }) } });
    await expect(taken.computers.forRun(task(1), clean).run({ ...code, folder: "tp" })).rejects.toMatchObject({ reason: "unavailable" });
    expect(taken.models()).toHaveLength(0);
    const silent = harness({ said: { open: () => "no word\n" } });
    await expect(silent.computers.forRun(task(1), clean).run({ ...code, folder: "tp" })).rejects.toMatchObject({ reason: "unavailable" });
    expect(silent.models()).toHaveLength(0);
  });

  it("looks for the copy again after the computer started anew, naming it as the record does", async () => {
    const box = harness();
    const one = box.computers.forRun(task(1), clean);
    const first = await one.run({ ...code, folder: "tp" });
    box.restart();
    await one.run({ ...code, folder: "tp" });
    const opens = box.steps().filter((call) => call.kind === "open");
    expect(opens).toHaveLength(2);
    expect(opens[0]?.code).toContain("KNOWN = False");
    expect(opens[1]?.code).toContain("KNOWN = True");
    expect(opens[1]?.code).toContain(JSON.stringify(first.lane?.folder));
  });

  it("does not look again, after the computer started anew, for a repo the task works in itself", async () => {
    const box = harness({ said: { open: () => status({ status: "no_repo", missing: true }) } });
    const one = box.computers.forRun(task(1), clean);
    await one.run({ ...code, folder: "newrepo" });
    box.restart();
    const ran = await one.run({ ...code, folder: "newrepo" });
    expect(ran.lane).toBeUndefined();
    expect(box.steps().filter((call) => call.kind === "open")).toHaveLength(1);
  });

  it("names a name only as a literal the folder pattern allows, and copies only repos with a lane's room in their name", async () => {
    const box = harness();
    await box.computers.forRun(task(1), clean).run({ ...code, folder: "x".repeat(67) });
    expect(box.steps()).toHaveLength(0);
    await box.computers
      .forRun(task(1), clean)
      .run({ ...code, folder: "tp.lane-abcdef12" })
      .catch(() => undefined);
    expect(box.steps()).toHaveLength(0);
  });

  it("drops the record when the task ends; the next task copies the repo afresh, and the folders are not deleted", async () => {
    const box = harness();
    const a = await box.computers.forRun(task(1), clean).run({ ...code, folder: "tp" });
    box.computers.end(task(1));
    expect((box.kept(LANES_KEY) as { lanes: object }).lanes).toEqual({});
    await box.computers.forRun(task(3), clean).run({ ...code });
    // no copy to hide any more
    expect(box.models().at(-1)?.args.hidden).toBeUndefined();
    // only Sylo's fixed programs ran besides the model's own, and the model's was not asked to remove anything
    expect(box.models().every((call) => call.kind === "other")).toBe(true);
    expect(a.lane?.folder).toMatch(LANE);
  });
});

describe("every step of a lane is offline (N4), and marks go before any byte (N3)", () => {
  it("sends offline, in the right folder, for each step of a land that is behind", async () => {
    const answers = ["behind"];
    const box = harness({ said: { land: () => status({ status: answers[0] }) } });
    const one = box.computers.forRun(task(1), clean);
    const ran = await one.run({ ...code, folder: "tp" });
    const mine = ran.lane?.folder ?? "";
    const landed = await one.land?.("tp");
    expect(landed).toEqual({ kind: "behind" });
    const steps = box.steps().slice(1);
    expect(steps.map((call) => call.kind)).toEqual(["out", "carry", "land", "carry", "base"]);
    expect(steps.map((call) => call.args.folder)).toEqual([mine, undefined, "tp", undefined, mine]);
    for (const step of box.steps()) {
      expect(step.args.offline, step.kind).toBe("yes");
      expect(step.args.network).toBeUndefined();
    }
    // the first carry moves the lane's bundle to the repo; the second, the repo's to the lane
    expect(steps[1]?.code).toContain(`SRC = [${JSON.stringify(mine)}, ".git", "sylo-out.bundle"]`);
    expect(steps[1]?.code).toContain('DST = ["tp", ".git", "sylo-in.bundle"]');
    expect(steps[3]?.code).toContain('SRC = ["tp", ".git", "sylo-base.bundle"]');
    expect(steps[3]?.code).toContain(`DST = [${JSON.stringify(mine)}, ".git", "sylo-base.bundle"]`);
  });

  it("lands: four steps, and the words are the model's own", async () => {
    const box = harness();
    const one = box.computers.forRun(task(1), clean);
    await one.run({ ...code, folder: "tp" });
    await expect(one.land?.("tp")).resolves.toEqual({ kind: "landed", sha: SHA });
    expect(box.steps().map((call) => call.kind)).toEqual(["open", "out", "carry", "land"]);
  });

  it("says dirty after the first step and moves nothing; repo_dirty after the third", async () => {
    const dirty = harness({ said: { out: () => status({ status: "dirty" }) } });
    const a = dirty.computers.forRun(task(1), clean);
    await a.run({ ...code, folder: "tp" });
    await expect(a.land?.("tp")).resolves.toEqual({ kind: "dirty" });
    expect(dirty.steps().map((call) => call.kind)).toEqual(["open", "out"]);
    const repo = harness({ said: { land: () => status({ status: "repo_dirty" }) } });
    const b = repo.computers.forRun(task(1), clean);
    await b.run({ ...code, folder: "tp" });
    await expect(b.land?.("tp")).resolves.toEqual({ kind: "repo_dirty" });
    expect(repo.steps().map((call) => call.kind)).toEqual(["open", "out", "carry", "land"]);
    const none = harness({ said: { out: () => status({ status: "nothing" }) } });
    const c = none.computers.forRun(task(1), clean);
    await c.run({ ...code, folder: "tp" });
    await expect(c.land?.("tp")).resolves.toEqual({ kind: "nothing" });
  });

  it("refuses a land when a step does not say what it should, never reporting one that did not happen", async () => {
    for (const said of [{ carry: () => status({ status: "refused" }) }, { land: () => "git said: fine\n" }, { out: () => status({ status: "error" }) }]) {
      const box = harness({ said });
      const one = box.computers.forRun(task(1), clean);
      await one.run({ ...code, folder: "tp" });
      await expect(one.land?.("tp")).rejects.toMatchObject({ reason: "unavailable" });
    }
  });

  it("has no copy to land for a repo it never ran in, for a conversation's turn, and for a name that is not a folder", async () => {
    const box = harness();
    await expect(box.computers.forRun(task(1), clean).land?.("tp")).resolves.toEqual({ kind: "no_lane" });
    await expect(box.computers.forRun(task(1), clean, undefined, true).land?.("tp")).resolves.toEqual({ kind: "no_lane" });
    expect(box.calls).toHaveLength(0);
    const one = box.computers.forRun(task(1), clean);
    await one.run({ ...code, folder: "tp" });
    await expect(one.land?.("../x")).rejects.toMatchObject({ reason: "unavailable" });
  });

  it("opens a copy of a repo written by limited work marked as the repo is, before the copy is made", async () => {
    const box = harness();
    await box.computers.forRun(task(9), limited, undefined, true).run({ ...code, folder: "tp" });
    expect(box.foldersNow()).toEqual({ tp: { steered: true } });
    const ran = await box.computers.forRun(task(1), clean).run({ ...code, folder: "tp", network: true });
    const mine = ran.lane?.folder ?? "";
    const open = box.steps().find((call) => call.kind === "open");
    expect(open?.folders).toEqual({ tp: { steered: true }, [mine]: { steered: true } });
    // and the run in it goes offline for the mark, whatever it asked
    expect(ran.jail).toEqual({ kind: "offline", why: "steered" });
  });

  it("marks the repo as the copy is before the bundle moves, and the copy as the repo is before the base does", async () => {
    const box = harness({ said: { land: () => status({ status: "behind" }) } });
    // the copy is written by a task that read something from outside
    const one = box.computers.forRun(task(1), limited);
    const ran = await one.run({ ...code, folder: "tp" });
    const mine = ran.lane?.folder ?? "";
    expect(box.foldersNow()[mine]).toEqual({ steered: true });
    expect(box.foldersNow().tp).toBeUndefined();
    await one.land?.("tp");
    const carries = box.steps().filter((call) => call.kind === "carry");
    // the first carry is of the lane's bundle to the repo: the repo already holds the lane's marks
    expect(carries[0]?.folders.tp).toEqual({ steered: true });
    // the repo was marked by the land too (a limited task's step in it); the second carry finds the copy holding what the repo does
    expect(carries[1]?.folders[mine]).toEqual({ steered: true });
  });

  it("a clean task's land does not mark what the repo did not hold", async () => {
    const box = harness();
    const one = box.computers.forRun(task(1), clean);
    await one.run({ ...code, folder: "tp" });
    await one.land?.("tp");
    expect(box.foldersNow()).toEqual({});
  });

  it("holds one slot for the whole land, so no other call of the computer comes between its steps", async () => {
    const box = harness();
    const one = box.computers.forRun(task(1), clean);
    await one.run({ ...code, folder: "tp" });
    const before = box.calls.length;
    const holdsBefore = box.holds.length;
    const other = box.computers.forRun(task(2), clean, undefined, true);
    const [landed] = await Promise.all([one.land?.("tp"), other.run({ ...code, folder: "garden" }), other.run({ ...code })]);
    expect(landed).toEqual({ kind: "landed", sha: SHA });
    const after = box.calls.slice(before).filter((call) => call.op === "computer_run");
    const kinds = after.map((call) => call.kind);
    // the land's three runs are together, the other task's two come before or after, never between
    const first = kinds.indexOf("out");
    expect(kinds.slice(first, first + 3)).toEqual(["out", "carry", "land"]);
    // one hold for the land and one for each of the other task's two calls
    expect(box.holds.length - holdsBefore).toBe(3);
  });
});
