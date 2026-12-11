// Device hosts in your Sylo's Durable Object (the client protocol, section "Device hosts"): their connections, tagged `host` and kept across
// hibernation in their attachments, and their frames, which go to the portable core in `@sylo/loop/hosts`. A host gets only frames for it.
import { type ConnectedHost, type HostDetails, type HostSigning, Hosts } from "@sylo/loop/hosts";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR, settleCaps } from "@sylo/protocol/client/caps";
import { encodeToHostFrame, errorFrame, type Phase, receiveClientFrame, receiveDataPart } from "@sylo/protocol/client/codec";
import {
  closeCodes,
  DIAGNOSTICS_MINOR,
  HOST_PROOF_MINOR,
  HOST_UNIT_MINOR,
  HOST_WELCOME_CAPS,
  type HostCodeFrame,
  type HostHelloFrame,
  type HostUnitFrame,
  type HostUnitOutcome,
  PONG_WIRE,
} from "@sylo/protocol/client/frames";
import { type Log, logEvent } from "./log.ts";
import type { DataSink } from "./remote-stream.ts";
import {
  connectionOf,
  dataKindsOf,
  dropHost,
  hostDetailsOf,
  hostIdOf,
  minorOf,
  phaseOf,
  setCaps,
  setDataKinds,
  setHost,
  setHostDetails,
  setPhase,
  speechOf,
  trySend,
} from "./sockets.ts";

/** The tags a connection is accepted with: whose it is, fixed when it opens (rule 74). */
export const CLIENT_TAG = "client";
export const HOST_TAG = "host";
/** The close for a host that can be given no proof now: it tries again later, its link untouched (rule 973). */
export const CLOSE_TRY_LATER = 1013;
/** A host's connection that sends more than this in a minute is logged once for the minute (rule 15); nothing is refused or closed, as it is the person's own authenticated host. */
export const MAX_HOST_FRAMES_PER_MINUTE = 20_000;
const MINUTE_MS = 60_000;
/**
 * How long a host's open connection may go with no frame and no answered ping before it counts as gone. A host pings every 30 s and waits as long for the answer, so a
 * connection that dropped with no close frame (a killed process, a network that left) is told apart after two missed pings and a margin. Without it the edge
 * would call such a host online until the network layer gave up on the socket, and a call would go out into nothing.
 */
export const HOST_SILENT_MS = 75_000;
/** The close a connection let go of for silence ends with: going away, so the host tries again at its ordinary pace. */
const CLOSE_GOING_AWAY = 1001;
/** The most handovers one object holds waiting for the Journal's model; a host keeps the rest and sends them again (rule 1076). */
const MAX_UNITS_WAITING = 32;

/** A host your Sylo connected to itself, rather than one that connected to it: the box's code host (the client protocol, rule 887). */
export interface DialedHost {
  owns(hostId: string): boolean;
  send(text: string): boolean;
  close(code: number): void;
  readonly minor: number | undefined;
}

export interface HostBridgeOptions {
  /** The minor your Sylo speaks. */
  readonly minor: number;
  /** Whether calls may go out: a sealed Sylo's only while it holds keys. */
  keysHeld(): boolean;
  /** What `hosts` lists changed: every client of minor 1 or more hears it. */
  changed(): void;
  /** A host connected: a task waiting for one carries on. */
  connected(): void;
  /** A host passed its identity, linked now or before, as the `platform` its link keeps: the sticker desk is told. Never fails. */
  linked?(platform: string): void;
  /** A host's link is closed from this side (unlinked): a connection of the person's own browser that stands for it is closed too, as it holds no device socket. */
  closeLink?(hostId: string, code: number): void;
  /** A host reported on a coding run or a session (rules 845 and 846): its own desk decides whether it names one it knows. Never fails the bridge. */
  code?(hostId: string, report: HostCodeFrame, extras: { readonly seq?: number; readonly at?: number }): Promise<void>;
  /**
   * A host's handover of a session's digest for the Journal (rule 1076): what became of it, which is told back as the one answer. The host the frame came on is
   * the one named, never a member of the frame. Absent where nothing keeps the Journal's items, so the host is told `later`.
   */
  unit?(hostId: string, frame: HostUnitFrame): Promise<HostUnitOutcome>;
  /** A host was unlinked, whichever way (the one place a link ends): what it handed over for the Journal is taken back and no more is written for it. */
  left?(hostId: string): void;
  /** The person's Remote journal switch (rule 1076): undefined while the server does not know it, when a host is told nothing and builds nothing. */
  journal?(): boolean | undefined;
  /** The signed Remote grant that stands, as the person's device made it (base64url; device-host rule 122): undefined when none was ever set. */
  grant?(): string | undefined;
  /** Where events go: Workers Logs, and your Sylo's record (client protocol, rule 166). Workers Logs alone when absent. */
  readonly log?: Log;
  /** The data plane's relay (`RemoteStream`): the host frames, binary parts and links it is handed. Absent where there is none. */
  data?(): DataSink | undefined;
  /** The host your Sylo dials itself, which has no connection here: frames for it go there. Read at each use, as it is built after the bridge. */
  dialed?(): DialedHost | undefined;
  /**
   * Whether every `host_hello` must carry a host proof (rule 973): in production and at home it must, and a hello without one is refused with 1008,
   * so no host links on trust there and no hands are offered before a host proves itself with its device's own key.
   */
  readonly requiresProof?: boolean;
  /** How hosts prove themselves and their devices sign (rules 972 to 977): absent where your Sylo keeps no chain, so no proof can be checked. */
  readonly proofs?: HostProofs | undefined;
}

/** What a host's proof is checked with: the object's activation and its pinned chain, in the crypto core. Nothing here logs a proof. */
export interface HostProofs {
  /** The activation key object a host's `welcome` carries, which its proof names (rule 972); undefined while there is none. */
  activationKey(): Uint8Array | undefined;
  /** Checks a proof (crypto objects spec, rule 240) with what the host's link kept: the device it names and its `at`, or the core's code. */
  verify(input: {
    readonly proof: Uint8Array;
    readonly host: string;
    readonly last: number | null;
    readonly device: Uint8Array | null;
  }): Promise<{ readonly ok: true; readonly device: Uint8Array; readonly at: number } | { readonly ok: false; readonly code: string }>;
  /** At home, the device the last head names as the home, which a proof must name (rule 973; device-host spec, rule 90); null elsewhere. */
  home(): Uint8Array | null;
  /** How the device signs sends and deletes, for the hosts' core. */
  readonly signing: HostSigning;
}

/** The person's hosts as the object holds them: the portable core, and their connections. */
export class HostBridge {
  readonly hosts: Hosts;
  readonly #ctx: DurableObjectState;
  readonly #minor: number;
  readonly #log: Log;
  readonly #linked: (platform: string) => void;
  readonly #closeLink: (hostId: string, code: number) => void;
  readonly #code: (hostId: string, report: HostCodeFrame, seq: number | undefined, at: number) => Promise<void>;
  readonly #dialed: () => DialedHost | undefined;
  readonly #requiresProof: boolean;
  readonly #proofs: HostProofs | undefined;
  readonly #data: () => DataSink | undefined;
  // A host's reports of its coding runs go in an order of their own too, so one that waits (for a card, for a host's answer) never holds a result.
  #codeOrder: Promise<unknown> = Promise.resolve();
  // Handovers go in an order of their own: one waits on the Journal's model, which may take minutes, and holds back nothing else.
  #unitOrder: Promise<unknown> = Promise.resolve();
  #unitsWaiting = 0;
  readonly #unit: (hostId: string, frame: HostUnitFrame) => Promise<HostUnitOutcome>;
  readonly #left: (hostId: string) => void;
  readonly #journal: () => boolean | undefined;
  readonly #grant: () => string | undefined;
  // Host frames go one at a time, in an order of their own: a result never waits behind the conversation's frames, which may wait on it.
  #order: Promise<unknown> = Promise.resolve();
  readonly #sent = new Map<string, { readonly from: number; count: number }>();
  /** When each open host connection last sent a frame of its own (a ping the runtime answers by itself is read from the runtime). Memory only. */
  readonly #heardAt = new WeakMap<WebSocket, number>();
  /** The look at silent connections that follows a call sent to a host: its call is out for longer than a silent link takes to be told apart. */
  #watch: ReturnType<typeof setTimeout> | undefined;

  constructor(ctx: DurableObjectState, options: HostBridgeOptions) {
    this.#ctx = ctx;
    this.#minor = options.minor;
    this.#log = options.log ?? logEvent;
    this.#linked = (platform) => options.linked?.(platform);
    this.#closeLink = (hostId, code) => options.closeLink?.(hostId, code);
    this.#dialed = () => options.dialed?.();
    this.#requiresProof = options.requiresProof === true;
    this.#proofs = options.proofs;
    this.#data = () => options.data?.();
    this.#unit = async (hostId, frame) => {
      try {
        return (await options.unit?.(hostId, frame)) ?? "later";
      } catch {
        this.#log("host.unit", { result: "failed" });
        return "later";
      }
    };
    this.#left = (hostId) => options.left?.(hostId);
    this.#journal = () => options.journal?.();
    this.#grant = () => options.grant?.();
    this.#code = async (hostId, report, seq, at) => {
      try {
        await options.code?.(hostId, report, { ...(seq === undefined ? {} : { seq }), at });
      } catch {
        this.#log("host.code", { result: "failed" });
      }
    };
    // Woken from hibernation, the open connections still hold what their hosts said of themselves.
    const connected: ConnectedHost[] = ctx.getWebSockets(HOST_TAG).flatMap((socket) => {
      const hostId = hostIdOf(socket);
      const details = hostDetailsOf(socket);
      return hostId === undefined || details === undefined ? [] : [{ hostId, ...details }];
    });
    this.hosts = new Hosts(
      {
        kv: ctx.storage.kv,
        now: () => Date.now(),
        sha256: async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        randomBytes: (count) => crypto.getRandomValues(new Uint8Array(count)),
        send: (hostId, text) => this.#send(hostId, text),
        close: (hostId, code) => this.#close(hostId, code),
        remember: (hostId, details) => this.#remember(hostId, details),
        changed: () => options.changed(),
        unlinked: (hostId) => this.#left(hostId),
        connected: () => options.connected(),
        keysHeld: () => options.keysHeld(),
        log: (event, fields) => this.#log(event, fields),
        ...(options.proofs === undefined ? {} : { signing: options.proofs.signing }),
      },
      connected,
    );
  }

  /** Takes a frame from a host's connection. */
  receive(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    return this.#inOrder(() => this.#receive(socket, message));
  }

  /** A host's connection closed: its host is offline, unless a newer connection replaced it. */
  closed(socket: WebSocket): Promise<void> {
    return this.#inOrder(async () => {
      const hostId = hostIdOf(socket);
      const connection = connectionOf(socket);
      const replaced = this.#socketsOf(hostId).some((other) => connectionOf(other) !== connection);
      if (hostId !== undefined && !replaced) {
        this.#sent.delete(hostId);
        this.hosts.closed(hostId);
        this.#data()?.hostLost(hostId);
      }
    });
  }

  /**
   * Lets go of every open host connection that nothing has been heard on for `HOST_SILENT_MS`, the way a close is: its host is offline, its waiting calls are failed and
   * the person's devices are told. A connection the runtime woke this object for after hibernation has no time of its own yet and is given the
   * benefit of the doubt from `now`.
   */
  dropSilent(now = Date.now()): Promise<void> {
    return this.#inOrder(async () => {
      for (const socket of this.#ctx.getWebSockets(HOST_TAG)) {
        const hostId = hostIdOf(socket);
        if (hostId !== undefined && this.#silentAt(socket, now)) {
          this.#letGo(socket, hostId);
        }
      }
    });
  }

  /** Whether the connection is silent as of `now`; one with no time yet is given the benefit of the doubt from `now`. */
  #silentAt(socket: WebSocket, now: number): boolean {
    const heard = Math.max(this.#heardAt.get(socket) ?? 0, this.#ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0);
    if (heard === 0) {
      this.#heardAt.set(socket, now);
      return false;
    }
    return now - heard >= HOST_SILENT_MS;
  }

  #letGo(socket: WebSocket, hostId: string): void {
    const replaced = this.#socketsOf(hostId).some((other) => connectionOf(other) !== connectionOf(socket));
    dropHost(socket);
    socket.close(CLOSE_GOING_AWAY, "silent");
    this.#log("host.link", { result: "silent" });
    if (!replaced) {
      this.#sent.delete(hostId);
      this.hosts.closed(hostId);
      this.#data()?.hostLost(hostId);
    }
  }

  /** Whether the connection of this host has been silent for `HOST_SILENT_MS`: a call is not sent into it. */
  #silent(socket: WebSocket, now: number): boolean {
    const heard = Math.max(this.#heardAt.get(socket) ?? 0, this.#ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0);
    return heard !== 0 && now - heard >= HOST_SILENT_MS;
  }

  /**
   * A host's `welcome` (rule 76): from minor 10 on, with the highest minor your Sylo speaks (rule 10), and from minor 121 the activation key a
   * proof names (rule 972). Where a proof is required and there is no activation to prove to (a restart before a device brought its keys), the
   * welcome names none and the host's `host_hello` comes without a proof: that is told "try later" (rule 973) only after the id has been checked
   * against what the person unlinked, which needs no keys, so a forgotten Mac is refused for good rather than kept waiting for them.
   */
  #welcome(socket: WebSocket, minor: number, phase: Phase, hello: { readonly caps?: readonly string[] | undefined }): void {
    // A host's capabilities are settled as a device's are (client protocol, rule 10): the data plane's frames and the binary part are taken only from one that said `data_plane`.
    // A host's hello is below `CAPS_MINOR`, so it is told its capabilities back only when it said `host_readiness` (an older host never does, and its welcome takes no `caps`):
    // it sends the members of `host_readiness` only when this server named them.
    const settled = hello.caps !== undefined ? settleCaps(hello.caps) : undefined;
    setCaps(socket, settled);
    const highest = minor >= DIAGNOSTICS_MINOR ? { serverMinor: this.#minor } : {};
    const activation = minor >= HOST_PROOF_MINOR ? this.#proofs?.activationKey() : undefined;
    trySend(
      socket,
      encodeToHostFrame({
        type: "welcome",
        minor,
        latestSeq: 0,
        ...highest,
        ...(settled !== undefined && (minor >= CAPS_MINOR || HOST_WELCOME_CAPS.some((cap) => settled.includes(cap))) ? { caps: [...settled] } : {}),
        ...(activation === undefined ? {} : { activationKey: encodeBase64url(activation) }),
      }),
    );
    setPhase(socket, phase, minor);
  }

  /**
   * A host's handover. Never awaited here, and in an order of its own; the answer goes to the host's connection of the time it is ready, which may be a newer one.
   * At most `MAX_UNITS_WAITING` wait: a host that sends more is told `later` at once and keeps them.
   */
  #takeUnit(hostId: string, frame: HostUnitFrame): void {
    // Only a host that carries coding sessions has any to hand over (the host's own gate, mirrored): anything else is told it is not for it.
    if (this.hosts.opsOf(hostId)?.has("code_run") !== true) {
      this.#send(hostId, encodeToHostFrame({ type: "host_unit_result", unit: frame.unit, outcome: "refused" }));
      return;
    }
    if (this.#unitsWaiting >= MAX_UNITS_WAITING) {
      this.#send(hostId, encodeToHostFrame({ type: "host_unit_result", unit: frame.unit, outcome: "later" }));
      return;
    }
    this.#unitsWaiting += 1;
    const done = this.#unitOrder.then(async () => {
      try {
        const outcome = await this.#unit(hostId, frame);
        this.#send(hostId, encodeToHostFrame({ type: "host_unit_result", unit: frame.unit, outcome }));
      } finally {
        this.#unitsWaiting -= 1;
      }
    });
    this.#unitOrder = done.catch(() => undefined);
  }

  /**
   * A data-plane frame the host sent and the edge refused is logged (its type and the code, never its content) and ends that channel with `failed`,
   * so a device shows its failure page instead of waiting on blocks that will never come.
   */
  #refusedData(socket: WebSocket, hostId: string | undefined, message: string | ArrayBuffer, code: string): void {
    if (hostId === undefined || typeof message !== "string" || !speechOf(socket).caps.has("data_plane")) {
      return;
    }
    const type = message.match(/"type"\s*:\s*"(data_[a-z_]{1,32})"/)?.[1];
    if (type === undefined) {
      return;
    }
    const chan = Number(message.match(/"chan"\s*:\s*(\d{1,10})\b/)?.[1]);
    this.#log("remote.stream.refused", { type, code });
    if (Number.isSafeInteger(chan)) {
      this.#data()?.hostRefused(hostId, chan);
    }
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass over a frame in reading order: counted, read, routed by its type
  async #receive(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.#heardAt.set(socket, Date.now());
    // Every frame of a host's open connection counts, pings and those it refuses too; only the exact keepalive never reaches the object.
    const hostId = hostIdOf(socket);
    if (hostId !== undefined && this.#crossedCeiling(hostId)) {
      this.#log("host.link", { result: "busy", reason: "rate" });
    }
    if (typeof message !== "string" && hostId !== undefined) {
      this.#binary(socket, hostId, message);
      return;
    }
    const received = receiveClientFrame(phaseOf(socket), message, { role: "host", ...speechOf(socket) });
    if (!received.ok) {
      this.#refusedData(socket, hostId, message, received.code);
      trySend(socket, encodeToHostFrame(errorFrame(received, this.#minor)));
      if (received.close) {
        socket.close(closeCodes.refused);
      }
      return;
    }
    const { frame } = received;
    if (frame.type === "hello") {
      this.#welcome(socket, Math.min(frame.minor, this.#minor), received.phase, frame);
      return;
    }
    if (frame.type === "ping") {
      trySend(socket, PONG_WIRE);
      if (hostId !== undefined) {
        this.#data()?.heard(hostId);
      }
      return;
    }
    if (frame.type === "host_hello") {
      return this.#hello(socket, frame);
    }
    // An open connection that no longer stands for a host (a newer one replaced it) has nothing left to say.
    if (hostId === undefined) {
      return;
    }
    switch (frame.type) {
      case "host_status":
        this.hosts.status(hostId, {
          state: frame.state,
          ...(frame.ops === undefined ? {} : { ops: frame.ops }),
          ...(frame.label === undefined ? {} : { label: frame.label }),
          ...(frame.remote === undefined ? {} : { remote: frame.remote }),
          ...(frame.away === undefined ? {} : { away: frame.away }),
        });
        return;
      case "host_event":
        this.hosts.event(hostId, frame);
        return;
      case "host_result":
        this.hosts.result(hostId, frame);
        return;
      case "host_code": {
        // Never awaited here: the report may wait on the approval desk or on a call that only a later host frame can answer.
        const seq = Reflect.get(frame, "seq");
        // When it arrived, not when its turn in the order came: a question's wait counts from here.
        const at = Date.now();
        const done = this.#codeOrder.then(() => this.#code(hostId, frame, typeof seq === "number" ? seq : undefined, at));
        this.#codeOrder = done.catch(() => undefined);
        return;
      }
      case "host_unit":
        this.#takeUnit(hostId, frame);
        return;
      case "host_leave":
        this.hosts.unlink(hostId, "host");
        return;
      // The data plane (device-host rules 120 and 121): relayed in memory, never through `hosts` (no call, line, count, ledger or recorder).
      case "data_ok":
      case "data_refused":
      case "data_blocks":
      case "data_sessions":
      case "data_end":
        this.#data()?.host(hostId, frame);
        return;
    }
  }

  /** A binary message of an open host connection: a data-plane part when the host said `data_plane`, else malformed as ever. One that is none is refused, and closes nothing. */
  #binary(socket: WebSocket, hostId: string, message: ArrayBuffer): void {
    const part = receiveDataPart(phaseOf(socket), message, { role: "host", ...speechOf(socket) });
    if (part.ok) {
      this.#data()?.part(hostId, part.part);
      return;
    }
    this.#log("host.link", { result: "refused", reason: part.code });
    if (part.close) {
      socket.close(closeCodes.refused);
    }
  }

  /** The data-plane kinds a connected host advertised, or undefined while it is not connected or advertised none. */
  dataKindsOf(hostId: string): readonly string[] | undefined {
    const [socket] = this.#socketsOf(hostId);
    return socket === undefined ? undefined : dataKindsOf(socket);
  }

  /** One binary message up a host's own connection (a data-plane part); false when it has none, as the host your Sylo dials has not. */
  sendBinaryTo(hostId: string, bytes: Uint8Array): boolean {
    const [socket] = this.#socketsOf(hostId);
    if (socket === undefined) {
      return false;
    }
    try {
      socket.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  /** Text for a host's connection, or the host your Sylo dials; false when it has none. */
  sendTo(hostId: string, text: string): boolean {
    return this.#send(hostId, text);
  }

  /** A host's identity (rule 78): one that doesn't pass is closed with 1008; one that does replaces its older connection, closed with 1000. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a host's identity checked in reading order
  async #hello(socket: WebSocket, hello: HostHelloFrame): Promise<void> {
    // The person's own browser connects only as a box (`box_admit`), never as a device host, whatever its hello says of itself; and the box's
    // code host only on the connection your Sylo opens to it (rule 887).
    if (hello.platform === "chrome" || hello.platform === "cloud") {
      socket.close(closeCodes.policy, "refused");
      return;
    }
    // Whether the host was unlinked is the server's own record and needs no proof, chain or clock, so it is decided first: an id the person forgot
    // or removed is refused for good (1008) however its proof fares, never told to try later and so kept linked (rule 78).
    if (this.hosts.wasUnlinked(hello.hostId)) {
      this.#log("host.refused", { reason: "unlinked" });
      socket.close(closeCodes.policy, "refused");
      return;
    }
    const proved = await helloProof(hello, {
      required: this.#requiresProof,
      linked: this.hosts.proved(hello.hostId),
      kept: this.hosts.proofOf(hello.hostId),
      proofs: this.#proofs,
      log: this.#log,
    });
    // A refusal the server's own state explains is no unlinking: 1013, after which the host tries again with its link kept (rule 973).
    if (proved === "later") {
      socket.close(CLOSE_TRY_LATER, "try later");
      return;
    }
    if (proved === "refused" || !(await this.hosts.admit(hello.hostId, hello.secret, hello.platform))) {
      socket.close(closeCodes.policy, "refused");
      return;
    }
    if (proved !== "unproved") {
      this.hosts.keepProof(hello.hostId, proved.device, proved.at);
    }
    const connection = connectionOf(socket);
    for (const older of this.#socketsOf(hello.hostId)) {
      if (connectionOf(older) !== connection) {
        dropHost(older);
        older.close(closeCodes.normal, "replaced");
      }
    }
    setHost(socket, hello.hostId);
    setDataKinds(socket, hello.data?.kinds);
    this.hosts.connected(hello.hostId, {
      state: hello.state,
      ops: hello.ops,
      label: hello.label,
      ...(hello.machine === undefined ? {} : { machine: hello.machine }),
      // A host that lists `code_exec` runs a program beside its own line (the device-host spec, rule 3), as only a host of 1.21 or more lists it.
      ...(hello.ops.includes("code_exec") ? { lines: true } : {}),
      // A proved connection of minor 121 or more has its sends and deletes signed by its device (rule 975).
      ...(proved !== "unproved" && minorOf(socket) >= HOST_PROOF_MINOR ? { signs: true } : {}),
    });
    // The platform its link keeps, not what this hello says of itself.
    const platform = this.hosts.listed().find((host) => host.hostId === hello.hostId)?.platform;
    if (platform !== undefined) {
      this.#linked(platform);
    }
    this.tellJournal(hello.hostId);
    this.tellGrant(hello.hostId);
    // The channels the host kept across a drop (device-host rule 120, item 8): adopted where the stream holds the same position, closed or opened again from it otherwise.
    this.#data()?.hostLinked(hello.hostId, hello.streams ?? []);
  }

  /**
   * Tells a host (or every host, with none named) the person's Remote journal switch (rule 1076), as it stands: nothing while the server does not know it, and
   * nothing to a host that speaks a minor below the one that defines the frame. A host builds and sends no digest until it has heard `on: true`.
   */
  tellJournal(hostId?: string): void {
    const on = this.#journal();
    if (on === undefined) {
      return;
    }
    for (const socket of this.#ctx.getWebSockets(HOST_TAG)) {
      const id = hostIdOf(socket);
      if (id !== undefined && (hostId === undefined || id === hostId) && minorOf(socket) >= HOST_UNIT_MINOR) {
        trySend(socket, encodeToHostFrame({ type: "host_journal", on }));
      }
    }
  }

  /**
   * Hands a host (or every host, with none named) the Remote grant that stands, as the person's device made it (device-host rule 122): only a host that named
   * `remote_grant`, and only when a grant was ever set. The server relays it and decides nothing: the host checks it in the core.
   */
  tellGrant(hostId?: string): void {
    const grant = this.#grant();
    if (grant === undefined) {
      return;
    }
    for (const socket of this.#ctx.getWebSockets(HOST_TAG)) {
      const id = hostIdOf(socket);
      if (id !== undefined && (hostId === undefined || id === hostId) && speechOf(socket).caps.has("remote_grant")) {
        trySend(socket, encodeToHostFrame({ type: "remote_grant", grant }));
      }
    }
  }

  /** The minor a host speaks, or undefined while it is not connected. */
  minorOfHost(hostId: string): number | undefined {
    const [socket] = this.#socketsOf(hostId);
    if (socket !== undefined) {
      return minorOf(socket);
    }
    const dialed = this.#dialed();
    return dialed?.owns(hostId) === true ? dialed.minor : undefined;
  }

  #socketsOf(hostId: string | undefined): WebSocket[] {
    return hostId === undefined ? [] : this.#ctx.getWebSockets(HOST_TAG).filter((socket) => hostIdOf(socket) === hostId);
  }

  #send(hostId: string, text: string): boolean {
    const [socket] = this.#socketsOf(hostId);
    if (socket === undefined) {
      const dialed = this.#dialed();
      return dialed?.owns(hostId) === true && dialed.send(text);
    }
    // A silent connection is a host that is gone: the call is not taken (it answers `not_connected` at once, not after its budget), and the connection is let go of next.
    if (this.#silent(socket, Date.now())) {
      void this.dropSilent();
      return false;
    }
    trySend(socket, text);
    this.#lookLater();
    return true;
  }

  /** One look at the silent connections, once `HOST_SILENT_MS` has passed since the last frame sent to a host: the object is awake for the call's own timer anyway. */
  #lookLater(): void {
    if (this.#watch !== undefined) {
      return;
    }
    this.#watch = setTimeout(() => {
      this.#watch = undefined;
      void this.dropSilent();
    }, HOST_SILENT_MS + 1000);
  }

  /** Closes a host's connection, which stands for it no more, so its close changes nothing the core hasn't. */
  #close(hostId: string, code: number): void {
    for (const socket of this.#socketsOf(hostId)) {
      dropHost(socket);
      socket.close(code);
    }
    const dialed = this.#dialed();
    if (dialed?.owns(hostId) === true) {
      dialed.close(code);
    }
    this.#closeLink(hostId, code);
  }

  #remember(hostId: string, details: HostDetails): void {
    for (const socket of this.#socketsOf(hostId)) {
      setHostDetails(socket, details);
    }
  }

  /** Whether this frame is the one that takes the host past the minute's ceiling: true once a minute at most, so the log says it without a line for each frame. */
  #crossedCeiling(hostId: string): boolean {
    const now = Date.now();
    const sent = this.#sent.get(hostId);
    if (sent === undefined || now - sent.from >= MINUTE_MS) {
      this.#sent.set(hostId, { from: now, count: 1 });
      return false;
    }
    sent.count += 1;
    return sent.count === MAX_HOST_FRAMES_PER_MINUTE + 1;
  }

  #inOrder(task: () => Promise<void>): Promise<void> {
    const result = this.#order.then(task);
    this.#order = result.catch(() => undefined);
    return result;
  }
}

/** What a `host_hello`'s proof is checked with: whether one is required, what the host's link kept, and the object's chain and activation. */
export interface HelloProofContext {
  readonly required: boolean;
  /** The link is proved already, so a hello without a proof is refused wherever it comes (rule 972). */
  readonly linked: boolean;
  readonly kept: { readonly device: Uint8Array | null; readonly last: number | null };
  readonly proofs: HostProofs | undefined;
  readonly log: Log;
}

/**
 * A `host_hello`'s proof (rules 972 and 973): checked with what the link kept, the device it names and the proof's `at` when it passes, `unproved`
 * for a hello without one that may still link on trust, `refused`: a proof that fails for good, none where one is required or the link is proved,
 * or one of another device than the home where the last head names one (on the person's own computer), or `later`: a refusal that only the
 * server's own state or a clock explains (no chain or activation held yet, a head newer than the chain, a proof outside its window). The host keeps
 * its link on a `later` and tries again as after any close, so a restart or a skewed clock never reads as the person's removal of it. Only codes are logged.
 */
export async function helloProof(
  hello: HostHelloFrame,
  context: HelloProofContext,
): Promise<{ readonly device: Uint8Array; readonly at: number } | "unproved" | "refused" | "later"> {
  if (hello.proof === undefined) {
    return missingProof(context);
  }
  const proof = decodeBase64url(hello.proof);
  if (context.proofs === undefined || proof === undefined) {
    context.log("host.refused", { reason: "proof", code: context.proofs === undefined ? "no_chain" : "invalid_object" });
    return context.proofs === undefined ? "later" : "refused";
  }
  const verified = await context.proofs.verify({ proof, host: hello.hostId, last: context.kept.last, device: context.kept.device });
  if (!verified.ok) {
    const code = proofCode(verified.code);
    context.log("host.refused", { reason: "proof", code });
    return RETRIABLE_PROOF_CODES.includes(code) ? "later" : "refused";
  }
  const home = context.proofs.home();
  if (home !== null && !sameBytes(home, verified.device)) {
    context.log("host.refused", { reason: "proof", code: "not_home" });
    return "refused";
  }
  context.log("host.link", { result: "proved" });
  return { device: verified.device, at: verified.at };
}

/**
 * A hello with no proof: fine on trust for a link not yet proved, refused where one is required, unless the server holds no activation to be
 * given one by (a restart before a device's keys came back), which a welcome then names none for and is the server's doing, not the host's.
 */
function missingProof(context: HelloProofContext): "unproved" | "refused" | "later" {
  if (!(context.required || context.linked)) {
    return "unproved";
  }
  const holdsNothing = context.proofs === undefined || context.proofs.activationKey() === undefined;
  context.log("host.refused", { reason: context.required ? "no_proof" : "unproved", ...(holdsNothing ? { code: "no_activation" } : {}) });
  return holdsNothing ? "later" : "refused";
}

/** The crypto core's codes for a proof it refuses (crypto objects rule 240): a log names one of these, or `other`. */
const PROOF_CODES: readonly string[] = Object.freeze([
  "invalid_object",
  "wrong_type",
  "wrong_account",
  "unknown_bundle_head",
  "unknown_key",
  "wrong_key_role",
  "bad_signature",
  "wrong_audience",
  "wrong_host",
  "not_yet_valid",
  "expired",
  "wrong_device",
  "no_chain",
  "no_activation",
]);

/**
 * The codes a later try can clear with nothing changed on the host: the chain or activation the server holds is behind (`no_chain`, `no_activation`,
 * `unknown_bundle_head`, `wrong_audience` after the key rotated), or a clock is (`not_yet_valid`, `expired`, which is also a proof no later than the last
 * one). Every other code says the device can't speak for the host, which stands.
 */
const RETRIABLE_PROOF_CODES: readonly string[] = Object.freeze([
  "no_chain",
  "no_activation",
  "unknown_bundle_head",
  "wrong_audience",
  "not_yet_valid",
  "expired",
]);

function proofCode(code: string): string {
  return PROOF_CODES.includes(code) ? code : "other";
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
