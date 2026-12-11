// A Remote desk wired to the real hosts core and a scripted code host, for the tests of the desk and of its cards. No sockets: the host's calls are
// carried to the scripted host in place.
import { Hosts, type HostsHost } from "@sylo/loop/hosts";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostCodeFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { MAX_DATA_PART_BYTES } from "@sylo/protocol/data-plane";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { expect } from "vitest";
import { type RemoteAttachments, RemoteDesk, type RemoteTools } from "./remote.ts";
import { FakeCodeHost, type FakeHostOptions } from "./remote-fake-host.ts";
import type { RemoteJournalSink } from "./remote-journal.ts";
import type { RemoteLaneSink } from "./remote-lanes.ts";
import type { Sealer } from "./sealed-store.ts";

/** Every op of the table but the session-first marker and peer allow: the computer a test gets unless it names its ops speaks as one from before session-first (a test of the new path lists them). */
const oldOps = (): string[] => deviceHostOps.filter((op) => op !== "code_session_first" && op !== "code_peer_allow");
export const HOST = "mac-1";
export const SECRET = "sssssssssssssssssssssssssssssssssssssssssss";
export const FOLDER = "~/Developer/app";
export const SESSION = "0a1b2c3d-0000-4000-8000-000000000001";

export interface Rig {
  readonly remote: RemoteDesk;
  readonly fake: FakeCodeHost;
  readonly hosts: Hosts;
  readonly frames: ServerFrame[];
  /** Every frame the desk sent, with the socket it went to. */
  readonly sent: { readonly socket: WebSocket; readonly frame: ServerFrame }[];
  /** The `remote_moved` frames a device (the rig's own, or another by name) was sent. */
  moved(device?: string): ServerFrame[];
  /** The device's socket closes, as a device that left. */
  close(device?: string): void;
  readonly notices: string[];
  /** The key of the run or session each of `notices` was about, in the same order. */
  readonly noticed: string[];
  /** How many times a device was asked to sign in again. */
  readonly rekeys: { count: number };
  readonly kv: Map<string, unknown>;
  keys: boolean;
  now: number;
  /** Delivers what the scripted host told, as the bridge would, returning once it has been taken. */
  told(frames: readonly unknown[]): Promise<void>;
  /** Another computer of the person's, linked and connected, with a scripted code host of its own: the rig's calls to `hostId` go to it. */
  addHost(hostId: string, options?: Partial<FakeHostOptions>): Promise<FakeCodeHost>;
  /** One frame from the rig's own device, or from another device (a socket of its own) when `device` names one. */
  ask(frame: Parameters<RemoteDesk["handle"]>[1], device?: string): Promise<ServerFrame>;
}

const sealer = (): Sealer =>
  ({
    unlocked: true,
    seal: (_ctx: unknown, plaintext: Uint8Array) => Uint8Array.from([...plaintext].reverse()),
    open: (_ctx: unknown, envelope: Uint8Array) => Uint8Array.from([...envelope].reverse()),
  }) as unknown as Sealer;

export async function rig(
  options: Partial<FakeHostOptions> & {
    readonly kv?: Map<string, unknown>;
    readonly sealer?: Sealer;
    /** What a failure the desk reports does; it throws by default so a test never hides one. */
    readonly onFailed?: (error: unknown) => void;
    /** The minor the host speaks; a host from before device host 1.4 takes no `key`. */
    readonly hostMinor?: number;
    /** What runs the commands a run's model writes with the `sylo` tool; the desk has none by default. */
    readonly tools?: RemoteTools;
    /** Whether a run on a host works where limited work has written (`steeredOnBox`); no host does by default. */
    readonly steeredOn?: (hostId: string) => boolean;
    /** The log lines the desk made, in order. */
    readonly logged?: [string, unknown][];
    /** Where the desk tells the day's work of each run and session, for the journal. */
    readonly journal?: RemoteJournalSink;
    /** The person's kept attachments, for a `remote_send` that names some. */
    readonly attachments?: RemoteAttachments;
    /** Where the coding sessions that are lanes of the work ledger are told what became of them (rule 241). */
    readonly lanes?: RemoteLaneSink;
    /** The capabilities the rig's device connection speaks (`speechOf`): none by default. */
    readonly speaks?: readonly string[];
    /** The host's connection runs the policy's lines beside each other (`hello.lines`): one line only by default. */
    readonly lines?: boolean;
  } = {},
): Promise<Rig> {
  const kv = options.kv ?? new Map<string, unknown>();
  const hostKv = new Map<string, unknown>();
  const fake = new FakeCodeHost({ hostId: HOST, secret: SECRET, script: [], ...options });
  const fakes = new Map<string, FakeCodeHost>([[HOST, fake]]);
  const frames: ServerFrame[] = [];
  const sent: { readonly socket: WebSocket; readonly frame: ServerFrame }[] = [];
  const state: { keys: boolean; now: number } = { keys: true, now: 1_000_000 };
  const notices: string[] = [];
  const noticed: string[] = [];
  const rekeys = { count: 0 };
  let remote: RemoteDesk;
  const hostsHost: HostsHost = {
    kv: { get: (key) => hostKv.get(key), put: (key, value) => void hostKv.set(key, structuredClone(value)) },
    now: () => state.now,
    sha256: async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
    randomBytes: (count) => crypto.getRandomValues(new Uint8Array(count)),
    send: (to, text) => {
      const decoded = decodeToHostFrame(text);
      if (decoded.ok && decoded.frame.type === "host_call") {
        const call = decoded.frame;
        const answering = fakes.has(to) ? to : HOST;
        void (fakes.get(answering) ?? fake).receive(call).then(async ({ result, reports }) => {
          hosts.result(answering, result);
          await toldBy(answering, reports);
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
  expect(await hosts.admit(HOST, SECRET, "macos")).toBe(true);
  hosts.connected(HOST, { state: "ready", ops: options.ops ?? oldOps(), label: "Test Mac", ...(options.lines === true ? { lines: true } : {}) });
  const toldBy = async (hostId: string, reports: readonly unknown[]): Promise<void> => {
    for (const report of reports as (HostCodeFrame & { seq?: number })[]) {
      const { seq, ...frame } = report;
      await remote.reported(hostId, frame as HostCodeFrame, seq === undefined ? {} : { seq });
    }
  };
  const told = (reports: readonly unknown[]): Promise<void> => toldBy(HOST, reports);
  remote = new RemoteDesk({
    hosts,
    keysHeld: () => state.keys,
    // Held apart from the keys on purpose: the sealer can be there while the conversation's keys are not.
    sealer: () => options.sealer ?? sealer(),
    kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
    ...(options.hostMinor === undefined ? {} : { hostMinor: () => options.hostMinor }),
    ...(options.steeredOn === undefined ? {} : { steeredOn: options.steeredOn }),
    ...(options.journal === undefined ? {} : { journal: options.journal }),
    ...(options.tools === undefined ? {} : { tools: () => options.tools }),
    ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
    ...(options.attachPut === undefined
      ? {}
      : {
          dataKinds: () => ["session", "attach_put"],
          // The data plane's own reading of the open and its parts: the host sees the frames as the codec would hand them over.
          put: async (hostId, opened, bytes) => {
            const parts: Uint8Array[] = [];
            for (let at = 0; at < bytes.length || at === 0; at += MAX_DATA_PART_BYTES) {
              parts.push(bytes.subarray(at, at + MAX_DATA_PART_BYTES));
            }
            const answer = (fakes.get(hostId) ?? fake).put({ ...opened, total: bytes.length }, parts);
            if (answer === "done") {
              return { outcome: "done" };
            }
            return answer === "silent" ? { outcome: "timeout" } : { outcome: "refused", code: answer as never };
          },
        }),
    ...(options.lanes === undefined ? {} : { lanes: options.lanes }),
    ...(options.speaks === undefined ? {} : { speaks: (_socket, cap) => options.speaks?.includes(cap) === true }),
    ...(options.logged === undefined ? {} : { log: (event, fields) => void options.logged?.push([event, fields]) }),
    now: () => state.now,
    sha256: hostsHost.sha256,
    send: (to, frame) => {
      frames.push(frame);
      sent.push({ socket: to, frame });
    },
    notify: (why, ask) => {
      notices.push(why);
      noticed.push(ask.session);
    },
    rekey: () => void rekeys.count++,
    failed: (error) => {
      if (options.onFailed === undefined) {
        throw error;
      }
      options.onFailed(error);
    },
  });
  const open = (): { readyState: number } => ({ readyState: WebSocket.OPEN });
  const socket = open() as WebSocket;
  const others = new Map<string, WebSocket>();
  const socketOf = (device?: string): WebSocket => (device === undefined ? socket : (others.get(device) ?? ({} as WebSocket)));
  return {
    remote,
    fake,
    hosts,
    frames,
    sent,
    moved: (device) => sent.filter((each) => each.socket === socketOf(device) && each.frame.type === "remote_moved").map((each) => each.frame),
    close: (device) => {
      (socketOf(device) as unknown as { readyState: number }).readyState = WebSocket.CLOSED;
    },
    notices,
    noticed,
    rekeys,
    kv,
    get keys() {
      return state.keys;
    },
    set keys(on: boolean) {
      state.keys = on;
    },
    get now() {
      return state.now;
    },
    set now(at: number) {
      state.now = at;
    },
    told,
    addHost: async (hostId, extra = {}) => {
      const added = new FakeCodeHost({ hostId, secret: SECRET, script: [], ...extra });
      expect(await hosts.admit(hostId, SECRET, "macos")).toBe(true);
      hosts.connected(hostId, { state: "ready", ops: extra.ops ?? oldOps(), label: extra.label ?? hostId });
      fakes.set(hostId, added);
      return added;
    },
    ask: async (frame, device) => {
      let from = socket;
      if (device !== undefined) {
        from = others.get(device) ?? (open() as WebSocket);
        others.set(device, from);
      }
      await remote.handle(from, frame);
      const answers = frames.filter((each) => "requestId" in each && each.requestId === frame.requestId);
      expect(answers.length).toBeGreaterThan(0);
      return answers.at(-1) as ServerFrame;
    },
  };
}

export async function start(r: Rig, requestId = "rq-start-1", text = "Fix the failing test\nthen run it"): Promise<string> {
  const answer = await r.ask({ type: "remote_start", requestId, hostId: HOST, folder: FOLDER, text });
  expect(answer).toMatchObject({ type: "remote_result", requestId, outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/) });
  return answer.type === "remote_result" && answer.runId !== undefined ? answer.runId : "";
}
