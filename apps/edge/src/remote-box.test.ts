// Remote and the box's code host (the client protocol, rule 889): offered as a computer that runs code while the box may start, connected or not;
// a start aimed at it brings the box up first, held for the start and then for the run until the run ends; and a box that went ends its runs.
import { Hosts, type HostsHost } from "@sylo/loop/hosts";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostCodeFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { CODE_HOST_LABEL, CODE_HOST_OPS } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";
import { type BoxCoding, PLAIN_KEEPER, RemoteDesk } from "./remote.ts";
import { FakeCodeHost, type FakeSession } from "./remote-fake-host.ts";

const BOX = "box-AAAAAAAAAAAAAAAA";
const MAC = "mac-1";
const SECRET = "s".repeat(43);
const FOLDER = "~/Sylo/app";

interface BoxRig {
  readonly remote: RemoteDesk;
  readonly fake: FakeCodeHost;
  readonly hosts: Hosts;
  /** What the box was asked, in order: `hold:<holder>` and `release:<holder>`. */
  readonly asked: string[];
  /** Whether the box comes up when held. */
  comes: boolean;
  /** Whether this deployment offers the box's host. */
  offered: boolean;
  /** The op of every call that reached the box's host, listed or not. */
  readonly sentOps: string[];
  /** Runs when the box is held, before its answer: a host that comes up listing other ops than it did. */
  onHold: (() => void) | undefined;
  keys: boolean;
  /** Whether the kept runs can be read: the keys of the `core` scope are held. */
  sealed: boolean;
  now: number;
  told(reports: readonly unknown[]): Promise<void>;
  ask(frame: Parameters<RemoteDesk["handle"]>[1]): Promise<ServerFrame>;
}

/** A desk with the box's host linked by your Sylo and parked, a box that comes up when held, and the scripted host in it once it does. */
async function boxRig(
  options: { readonly withMac?: boolean; readonly sessions?: readonly FakeSession[]; readonly ops?: readonly string[] } = {},
): Promise<BoxRig> {
  const fake = new FakeCodeHost({
    hostId: BOX,
    secret: SECRET,
    script: [{ say: "Done." }, { end: 0 }],
    ops: options.ops ?? CODE_HOST_OPS,
    hostWords: true,
    ...(options.sessions === undefined ? {} : { sessions: options.sessions }),
  });
  const frames: ServerFrame[] = [];
  const state: { comes: boolean; offered: boolean; keys: boolean; sealed: boolean; now: number } = {
    comes: true,
    offered: true,
    keys: true,
    sealed: true,
    now: 1_000_000,
  };
  const asked: string[] = [];
  const sentOps: string[] = [];
  const hooks: { onHold: (() => void) | undefined } = { onHold: undefined };
  const hostKv = new Map<string, unknown>();
  const kv = new Map<string, unknown>();
  let remote: RemoteDesk;
  const told = async (reports: readonly unknown[]): Promise<void> => {
    for (const report of reports as (HostCodeFrame & { seq?: number })[]) {
      const { seq, ...frame } = report;
      await remote.reported(BOX, frame as HostCodeFrame, seq === undefined ? {} : { seq });
    }
  };
  const hostsHost: HostsHost = {
    kv: { get: (key) => hostKv.get(key), put: (key, value) => void hostKv.set(key, structuredClone(value)) },
    now: () => state.now,
    sha256: async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
    randomBytes: (count) => crypto.getRandomValues(new Uint8Array(count)),
    send: (hostId, text) => {
      const decoded = decodeToHostFrame(text);
      if (hostId === BOX && decoded.ok && decoded.frame.type === "host_call") {
        sentOps.push((decoded.frame as { op: string }).op);
        void fake.receive(decoded.frame).then(async ({ result, reports }) => {
          hosts.result(BOX, result);
          await told(reports);
        });
      }
      return true;
    },
    close: () => {},
    remember: () => {},
    changed: () => {},
    connected: () => {},
    keysHeld: () => state.keys,
    log: () => {},
  };
  const hosts = new Hosts(hostsHost);
  expect(hosts.admitProven(BOX, "cloud")).toBe(true);
  if (options.withMac === true) {
    expect(await hosts.admit(MAC, SECRET, "macos")).toBe(true);
  }
  const box: BoxCoding = {
    hostId: () => (state.offered ? BOX : undefined),
    hold: async (holder) => {
      asked.push(`hold:${holder.startsWith("start-") ? "start" : holder}`);
      hooks.onHold?.();
      if (state.comes && hosts.opsOf(BOX) === undefined) {
        hosts.connected(BOX, { state: "ready", ops: [...CODE_HOST_OPS], label: CODE_HOST_LABEL });
      }
      return state.comes;
    },
    release: async (holder) => void asked.push(`release:${holder.startsWith("start-") ? "start" : holder}`),
  };
  remote = new RemoteDesk({
    hosts,
    box,
    keysHeld: () => state.keys,
    sealer: () => (state.sealed ? PLAIN_KEEPER : undefined),
    kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
    now: () => state.now,
    sha256: hostsHost.sha256,
    send: (_socket, frame) => void frames.push(frame),
    failed: (error) => {
      throw error;
    },
  });
  return {
    remote,
    fake,
    hosts,
    asked,
    sentOps,
    get onHold() {
      return hooks.onHold;
    },
    set onHold(run: (() => void) | undefined) {
      hooks.onHold = run;
    },
    get comes() {
      return state.comes;
    },
    set comes(on: boolean) {
      state.comes = on;
    },
    get offered() {
      return state.offered;
    },
    set offered(on: boolean) {
      state.offered = on;
    },
    get keys() {
      return state.keys;
    },
    set keys(on: boolean) {
      state.keys = on;
    },
    get sealed() {
      return state.sealed;
    },
    set sealed(on: boolean) {
      state.sealed = on;
    },
    get now() {
      return state.now;
    },
    set now(at: number) {
      state.now = at;
    },
    told,
    ask: async (frame) => {
      await remote.handle({} as WebSocket, frame);
      return frames.filter((each) => "requestId" in each && each.requestId === frame.requestId).at(-1) as ServerFrame;
    },
  };
}

describe("the box's code host in Remote", () => {
  it("is a computer that runs code while the box may start, parked or not, by its own name, and none where the box isn't offered", async () => {
    const r = await boxRig({ withMac: true });
    expect(r.remote.codingHosts()).toEqual([
      { hostId: BOX, label: CODE_HOST_LABEL, online: true, runsCode: true, lastUsed: false },
      { hostId: MAC, online: false, runsCode: false, lastUsed: false },
    ]);
    r.offered = false;
    expect(r.remote.codingHosts().map((host) => host.hostId)).toEqual([MAC]);
  });

  it("starts nothing on the box in any mode: a host runs every start in full auto, which is for the person's own computer, and the box is never brought up for it", async () => {
    const r = await boxRig();
    for (const mode of ["default", "acceptEdits", "bypassPermissions"] as const) {
      const answer = await r.ask({ type: "remote_start", requestId: `rq-box-${mode}`, hostId: BOX, folder: FOLDER, text: "Go.", mode });
      expect(answer).toMatchObject({ type: "remote_result", outcome: "refused", code: "not_allowed", detail: "box" });
    }
    expect(r.asked).toEqual([]);
    expect(r.fake.calls).toEqual([]);
  });

  it("refuses a command's start with files before the box is asked, so it never comes up for one", async () => {
    const r = await boxRig();
    const command = { signal: new AbortController().signal, origin: "turn", steered: false } as const;
    const carried = { hostId: BOX, folder: FOLDER, text: "Look at this.", mode: "default", attachments: ["photo-1"] } as never;
    expect(await r.remote.startRun(carried, "k-box-files", command)).toEqual({ outcome: "refused", code: "not_allowed" });
    expect(r.asked).toEqual([]);
    expect(r.fake.calls).toEqual([]);
  });

  it("refuses more than 4 pictures and files to the box's code host before it is asked: it never lists code_attach_eight, so it takes 4 whatever the connection said", async () => {
    const r = await boxRig();
    const start = (count: number) =>
      r.ask({
        type: "remote_start",
        requestId: `rq-box-${count}`,
        hostId: BOX,
        folder: FOLDER,
        text: "Look at these.",
        mode: "default",
        attachments: Array.from({ length: count }, (_, at) => `a${at + 1}`.padEnd(22, "x")),
      } as never);
    for (const count of [5, 8]) {
      expect(await start(count), `${count}`).toMatchObject({ type: "remote_result", outcome: "refused", code: "unsupported", detail: "attach_count" });
    }
    expect(CODE_HOST_OPS).not.toContain("code_attach_eight");
    expect(r.asked).toEqual([]);
    expect(r.fake.calls).toEqual([]);
    // 4 is not the count's to refuse
    expect(await start(4)).not.toMatchObject({ detail: "attach_count" });
  });

  it("carries no session on in the mode that asks nothing on the box either: the box lists none of the person's own sessions, and nothing is brought up", async () => {
    const ended = { session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", folder: FOLDER, first: "Fix the footer", state: "ended", minutes: 90 } as const;
    const r = await boxRig({ sessions: [ended] });
    const answer = await r.ask({ type: "remote_send", requestId: "rq-box-c", hostId: BOX, session: ended.session, text: "Go on.", mode: "bypassPermissions" });
    expect(answer).toMatchObject({ type: "remote_result", outcome: "refused", code: "not_found" });
    expect(r.asked).toEqual([]);
    expect(r.fake.calls.filter((call) => call.op === "code_run")).toEqual([]);
  });
});
