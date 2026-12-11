// `pnpm chat -- --echo-host`: a device host that carries out nothing, for trying your Sylo's side of hosts (the client protocol, section "Device
// hosts") on local or staging. It offers every op of the device-host spec and answers each call with canned text, after a pretend Ask of a
// second for an op that could change something. It runs no op, so its answers are made up, and it has no device to prove itself by: production links none.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { decodeToHostFrame, encodeHostFrame, type WireMessage } from "@sylo/protocol/client/codec";
import type { HostCallFrame, HostFrame, HostResultFrame } from "@sylo/protocol/client/frames";
import { checkArgs, classify, deviceHostOps } from "@sylo/protocol/host/ops";
import { CLIENT_NAME, exitCodes } from "./chat.ts";
import { SUBPROTOCOL } from "./connection.ts";
import { credentialsFor } from "./credentials.ts";
import type { ChatOptions, Environment } from "./options.ts";
import { diskFiles, type Files, readObjectFile } from "./sign-in.ts";

/** What the echo host offers beside `sylo`, so your Sylo takes its connection as a host's. */
export const HOST_SUBPROTOCOL = "sylo.host";
export const ECHO_LABEL = "Echo host";
/** How long its pretend Ask shows before the pretend person says yes. */
export const ASK_MS = 1000;
/** A host tells your Sylo its state, ops and label at least this often, so a Sylo that kept them in memory learns them again. */
const STATUS_EVERY_MS = 5 * 60_000;
/** A host answers a call it already answered from what it kept, for this long, so no call runs twice. */
const KEEP_RESULTS_MS = 10 * 60_000;
const BACKOFF_MS: readonly number[] = [500, 1000, 2000, 4000, 8000, 15_000, 30_000];
const CLOSE_POLICY = 1008;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

/** Who the echo host is to your Sylo: an id and a secret it made when it first linked. */
export interface EchoIdentity {
  readonly hostId: string;
  readonly secret: string;
}

/** What the echo host does with its connection and the clock: given to it, so tests can stand in. */
export interface EchoOutlet {
  send(text: string): void;
  print(line: string): void;
  now(): number;
  later(ms: number, run: () => void): () => void;
}

/** The echo host apart from its socket: frames in, frames out. */
export class EchoHost {
  readonly #identity: EchoIdentity;
  readonly #out: EchoOutlet;
  #paused: boolean = false;
  /** The calls whose pretend Ask is showing, and how to withdraw it. */
  readonly #asking = new Map<string, () => void>();
  readonly #kept = new Map<string, { readonly text: string; readonly at: number }>();

  constructor(identity: EchoIdentity, out: EchoOutlet) {
    this.#identity = identity;
    this.#out = out;
  }

  /** A connection opened: hello, then who it is and what it can do. */
  opened(): void {
    this.#send({ type: "hello", minor: 1, afterSeq: 0, client: CLIENT_NAME });
    this.#send({
      type: "host_hello",
      hostId: this.#identity.hostId,
      secret: this.#identity.secret,
      platform: "macos",
      label: ECHO_LABEL,
      app: CLIENT_NAME,
      ops: [...deviceHostOps],
      state: this.#state(),
    });
  }

  /** What it says every few minutes, so a Sylo that hibernated knows it again. */
  status(): void {
    this.#send({ type: "host_status", state: this.#state(), ops: [...deviceHostOps], label: ECHO_LABEL });
  }

  received(message: WireMessage): void {
    const decoded = decodeToHostFrame(message);
    if (!decoded.ok) {
      this.#out.print(`Dropped a frame from your Sylo: ${decoded.code}`);
      return;
    }
    const { frame } = decoded;
    switch (frame.type) {
      case "welcome":
        this.#out.print(`Connected as ${ECHO_LABEL}, speaking 1.${frame.minor}.`);
        return;
      case "error":
        this.#out.print(`Your Sylo refused a frame: ${frame.code}`);
        return;
      case "host_call":
        this.#call(frame);
        return;
      case "host_cancel":
        this.#withdraw(frame.callId, { outcome: "cancelled" }, "cancelled");
        return;
      case "host_pause":
        this.#pause();
        return;
      case "pong":
        return;
    }
  }

  /** A connection closed: an Ask showing on it goes, as the call's result can't reach your Sylo on it. */
  closed(): void {
    for (const withdraw of this.#asking.values()) {
      withdraw();
    }
    this.#asking.clear();
  }

  #call(call: HostCallFrame): void {
    const now = this.#out.now();
    for (const [callId, kept] of this.#kept) {
      if (now - kept.at > KEEP_RESULTS_MS) {
        this.#kept.delete(callId);
      }
    }
    const kept = this.#kept.get(call.callId);
    if (kept !== undefined) {
      this.#out.send(kept.text);
      return;
    }
    if (this.#asking.has(call.callId)) {
      return;
    }
    this.#out.print(`Asked to run ${call.op} for a ${call.origin}.`);
    if (this.#paused) {
      this.#answer(call.callId, { outcome: "refused", code: "paused" });
      return;
    }
    const checked = checkArgs(call.op, call.args);
    const traits = classify(call.op);
    if (!checked.ok || traits === undefined) {
      this.#answer(call.callId, { outcome: "refused", code: checked.ok ? "unsupported" : checked.code });
      return;
    }
    if (traits.class === "see") {
      this.#answer(call.callId, { outcome: "done", text: `${ECHO_LABEL}: there's nothing to see for ${call.op} here; nothing is real.` });
      return;
    }
    this.#send({ type: "host_event", callId: call.callId, event: "asking" });
    this.#out.print(`Pretending to ask the person about ${call.op} for a second.`);
    const cancel = this.#out.later(ASK_MS, () => {
      this.#asking.delete(call.callId);
      this.#send({ type: "host_event", callId: call.callId, event: "answered" });
      this.#answer(call.callId, { outcome: "done", text: `${ECHO_LABEL}: pretended to run ${call.op}; nothing changed.`, grant: "asked" });
    });
    this.#asking.set(call.callId, cancel);
  }

  #withdraw(callId: string, result: Omit<HostResultFrame, "type" | "callId">, why: string): void {
    const cancel = this.#asking.get(callId);
    if (cancel === undefined) {
      return;
    }
    cancel();
    this.#asking.delete(callId);
    this.#send({ type: "host_event", callId, event: "answered" });
    this.#out.print(`Withdrew the Ask: ${why}.`);
    this.#answer(callId, result);
  }

  #pause(): void {
    this.#paused = true;
    this.#out.print("Paused from one of your devices; only this host can resume, by starting again.");
    for (const callId of [...this.#asking.keys()]) {
      this.#withdraw(callId, { outcome: "refused", code: "paused" }, "paused");
    }
    this.status();
  }

  #answer(callId: string, result: Omit<HostResultFrame, "type" | "callId">): void {
    const text = encodeHostFrame({ type: "host_result", callId, ...result });
    this.#kept.set(callId, { text, at: this.#out.now() });
    this.#out.send(text);
    this.#out.print(`Answered ${result.outcome}${result.code === undefined ? "" : ` (${result.code})`}.`);
  }

  #state(): "ready" | "paused" {
    return this.#paused ? "paused" : "ready";
  }

  #send(frame: HostFrame): void {
    this.#out.send(encodeHostFrame(frame));
  }
}

/** Where the echo host keeps who it is, beside the token files: a secret, so the file is its owner's alone. */
export function echoIdentityFile(home: string, env: Environment, user: string): string {
  return join(home, MAINTAINER_STATE_FOLDER, `echo-host-${env}-${user}.json`);
}

/** The echo host's identity, made on first use. A file that holds something else is refused, unchanged. */
export function echoIdentity(path: string, files: Files = diskFiles): EchoIdentity {
  const stored = readObjectFile(files, path);
  if (typeof stored.hostId === "string" && ID.test(stored.hostId) && typeof stored.secret === "string" && SECRET.test(stored.secret)) {
    return { hostId: stored.hostId, secret: stored.secret };
  }
  if (Object.keys(stored).length > 0) {
    throw new EchoHostError(`${path} doesn't hold an echo host; delete it to link a new one`);
  }
  const identity = {
    hostId: `echo-${encodeBase64url(crypto.getRandomValues(new Uint8Array(9)))}`,
    secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))),
  };
  files.writeText(path, `${JSON.stringify(identity, null, 2)}\n`);
  return identity;
}

export class EchoHostError extends Error {
  override readonly name = "EchoHostError";
}

export interface EchoHostIo {
  readonly home: string;
  readonly environ: Readonly<Record<string, string | undefined>>;
  readonly output: NodeJS.WritableStream;
}

/** Connects as the echo host until Ctrl-C, reconnecting after each close; refused (it was unlinked), it forgets itself and ends. */
export async function runEchoHost(options: ChatOptions, io: EchoHostIo): Promise<number> {
  const credentials = credentialsFor({ home: io.home, env: options.env, user: options.user, api: options.api, environ: io.environ });
  // The first token comes before anything else, so a sign-in that can't work is a setup problem.
  await credentials.token();
  const path = echoIdentityFile(io.home, options.env, options.user);
  const identity = echoIdentity(path);
  const print = (line: string): void => void io.output.write(`${line}\n`);
  print(`${ECHO_LABEL} ${identity.hostId} connecting to ${new URL(options.url).host}. Ctrl-C to stop.`);
  return new Promise<number>((resolve) => {
    let socket: WebSocket | undefined;
    let failures = 0;
    let isStopped = false;
    let retry: NodeJS.Timeout | undefined;
    const stop = (code: number): void => {
      isStopped = true;
      clearTimeout(retry);
      clearInterval(status);
      socket?.close(1000);
      process.off("SIGINT", interrupted);
      resolve(code);
    };
    const interrupted = (): void => stop(exitCodes.done);
    process.on("SIGINT", interrupted);
    const echo = new EchoHost(identity, {
      send: (text) => {
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(text);
        }
      },
      print,
      now: () => Date.now(),
      later: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    });
    const status = setInterval(() => echo.status(), STATUS_EVERY_MS);
    const open = async (): Promise<void> => {
      const token = await credentials.token().catch(() => undefined);
      if (isStopped) {
        return;
      }
      const current = new WebSocket(
        options.url,
        token === undefined ? [SUBPROTOCOL, HOST_SUBPROTOCOL] : [SUBPROTOCOL, HOST_SUBPROTOCOL, `sylo.bearer.${token}`],
      );
      current.binaryType = "arraybuffer";
      socket = current;
      current.addEventListener("open", () => {
        if (current.protocol !== HOST_SUBPROTOCOL) {
          print("That address didn't take a host's connection.");
          stop(exitCodes.failed);
          return;
        }
        failures = 0;
        echo.opened();
      });
      current.addEventListener("message", (event) => echo.received(typeof event.data === "string" || event.data instanceof ArrayBuffer ? event.data : ""));
      current.addEventListener("close", (event) => {
        echo.closed();
        if (isStopped) {
          return;
        }
        if (event.code === CLOSE_POLICY) {
          // Unlinked from a device, or its secret refused: it can only come back as a new link, so it forgets this one.
          rmSync(path, { force: true });
          print(`Your Sylo refused ${identity.hostId}: it was unlinked. Run --echo-host again to link a new one.`);
          stop(exitCodes.failed);
          return;
        }
        const delay = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)] ?? 0;
        failures += 1;
        print(`Disconnected (${event.code}); trying again in ${Math.round(delay / 100) / 10} s.`);
        retry = setTimeout(() => void open(), delay);
      });
    };
    void open();
  });
}
