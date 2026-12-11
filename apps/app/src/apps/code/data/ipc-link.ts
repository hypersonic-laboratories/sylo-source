/**
 * The desktop window's own path to the host that runs on the same computer: Tauri IPC in place of the edge's connection (spec code-fast-path, section 2.2).
 * Only `transport.ts` imports this file. It speaks the host's frames (`data_open` kinds `session`, `list`, `page` and `blob`; the host's `since`, not the app's
 * `have`), tops the host's credit up as frames are taken and renews its leases, and carries the person's own typed words for a session by its id.
 * Any failure (a refused attach, a call that errors, a channel that ends) is told once through `onFail`, and the transport goes on from its cursor through the edge.
 */

import { answerOf } from "../link";
import type { SendAnswer, StreamLink } from "./transport";
import type { DataFrame, WatchKey } from "./wire";

export type Invoke = (command: string, args: Readonly<Record<string, unknown>>) => Promise<unknown>;

/** What the window knows of itself: how to reach its own shell, and the session's token the host checks against the account it is linked to. */
export interface LocalOffer {
  readonly invoke: () => Invoke | undefined;
  readonly token: () => (() => Promise<string>) | undefined;
}

/** The first channel number of this path: the edge's own numbers stay below it, so the transport's channel map is one. */
export const IPC_CHAN_BASE = 2 ** 30;
const CREDIT_BYTES = 4 * 1024 * 1024;
/** The host ends a channel not renewed for 90 s; a zero-byte credit renews it. */
const RENEW_MS = 25_000;
const GIVE_BACK_BYTES = 256 * 1024;
/** How soon a failed attach is tried again by the next open. */
const RETRY_MS = 5_000;

interface Internals {
  transformCallback(callback: (message: unknown) => void): number;
}

/** A Tauri channel, as its own JavaScript makes one: ordered by the index each message carries. Unavailable outside the desktop window. */
function openChannel(onMessage: (message: unknown) => void, onEnd: () => void): { readonly toJSON: () => string } | undefined {
  const internals: unknown = Reflect.get(globalThis, "__TAURI_INTERNALS__");
  if (typeof internals !== "object" || internals === null) return undefined;
  const make: unknown = Reflect.get(internals, "transformCallback");
  if (typeof make !== "function") return undefined;
  let next = 0;
  const held = new Map<number, { end: boolean; message: unknown }>();
  const id = Reflect.apply(make, internals as Internals, [
    (payload: { message?: unknown; index: number; end?: boolean }) => {
      held.set(payload.index, { end: payload.end === true, message: payload.message });
      for (let got = held.get(next); got !== undefined; got = held.get(next)) {
        held.delete(next);
        next += 1;
        if (got.end) onEnd();
        else onMessage(got.message);
      }
    },
  ]) as number;
  return { toJSON: () => `__CHANNEL__:${id}` };
}

/** Raw channel bytes in the form Tauri handed them; frames are objects, so an array that is not all bytes is dropped. */
function rawBytes(message: unknown): Uint8Array | undefined {
  if (message instanceof ArrayBuffer) return new Uint8Array(message);
  if (ArrayBuffer.isView(message)) return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
  if (Array.isArray(message) && message.length > 0 && message.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return Uint8Array.from(message);
  return undefined;
}

/** The frames the app opens with, in the host's own words. */
function hostFrame(frame: Record<string, unknown>): Record<string, unknown> | undefined {
  if (frame.type === "data_credit" || frame.type === "data_close") return { v: 1, ...frame };
  if (frame.type !== "data_open") return undefined;
  const { hostId: _host, kind, have, ...rest } = frame;
  const hostKind =
    kind === "remote_session" ? "session" : kind === "remote_list" ? "list" : kind === "remote_page" ? "page" : kind === "remote_blob" ? "blob" : undefined;
  if (hostKind === undefined) return undefined;
  return { v: 1, ...rest, kind: hostKind, credit: CREDIT_BYTES, ...(have === undefined ? null : { since: have }) };
}

export interface IpcLink extends StreamLink {
  /** Attached, and the host answered with the id it serves. */
  ready(): boolean;
  /** The host's id once attached: the computer this window is. */
  hostId(): string | undefined;
  /** Attaches now if it is not, at most once per `RETRY_MS`: the open that asked goes on through the edge. */
  tryAttach(): void;
  /** Hears the path fail: the transport re-opens what it held on the edge. */
  onFail(listener: () => void): () => void;
  /** The person's typed words, to the session by its id, with no files; undefined when this path did not answer and the edge should. */
  words(
    key: WatchKey,
    args: { key: string; text: string; attached?: readonly string[] | undefined; again?: "send" | "check" | undefined },
  ): Promise<SendAnswer | undefined>;
  /** The first words of a session the device made the id of, started in its folder; undefined when this path did not answer and the edge should (under the same key). */
  begin(args: {
    key: string;
    session: string;
    folder: string;
    text: string;
    model?: string | undefined;
    attached?: readonly string[] | undefined;
  }): Promise<SendAnswer | undefined>;
  dispose(): void;
}

export function createIpcLink(offer: LocalOffer): IpcLink {
  const frames = new Set<(frame: DataFrame) => void>();
  const binaries = new Set<(data: Uint8Array) => void>();
  const fails = new Set<() => void>();
  const open = new Set<number>();
  const owed = new Map<number, number>();
  let host: string | undefined;
  let invoke: Invoke | undefined;
  let attaching = false;
  let triedAt = 0;
  let renew: ReturnType<typeof setInterval> | undefined;
  let heard = 0;
  let gone = false;
  let attempt = 0;

  const fail = (): void => {
    if (host === undefined && !attaching) return;
    host = undefined;
    open.clear();
    owed.clear();
    if (renew !== undefined) clearInterval(renew);
    renew = undefined;
    for (const f of [...fails]) f();
  };
  const call = (command: string, args: Record<string, unknown>): void => {
    const id = host;
    const run = invoke;
    if (id === undefined || run === undefined) return;
    run(command, { hostId: id, ...args }).then((answer) => {
      if (typeof answer === "object" && answer !== null && Reflect.get(answer, "ok") !== true) fail();
    }, fail);
  };
  const giveBack = (chan: number, bytes: number, force = false): void => {
    const total = (owed.get(chan) ?? 0) + bytes;
    if (total < GIVE_BACK_BYTES && !force) {
      owed.set(chan, total);
      return;
    }
    owed.delete(chan);
    call("code_local_data", { frame: JSON.stringify({ v: 1, type: "data_credit", chan, bytes: total }) });
  };
  // Tauri's postMessage path hands raw bytes of 1 KiB or more over as a plain number array
  const arrived = (message: unknown): void => {
    heard = Date.now();
    if (Array.isArray(message) || message instanceof ArrayBuffer || ArrayBuffer.isView(message)) {
      const data = rawBytes(message);
      if (data !== undefined) for (const l of [...binaries]) l(data);
      return;
    }
    if (typeof message !== "object" || message === null) return;
    const frame = message as DataFrame & { chan?: number };
    if (frame.type === "data_end" || frame.type === "data_refused") open.delete(frame.chan);
    // the edge puts the computer's id on each listed session; the host lists its own
    const shown =
      frame.type === "data_sessions" && host !== undefined
        ? ({ ...frame, upserts: frame.upserts.map((entry) => ({ ...entry, hostId: host as string })) } as DataFrame)
        : frame;
    if (typeof frame.chan === "number") giveBack(frame.chan, JSON.stringify(message).length);
    for (const l of [...frames]) l(shown);
  };

  const attach = async (): Promise<void> => {
    const run = offer.invoke();
    const token = offer.token();
    if (run === undefined || token === undefined) return;
    attaching = true;
    const mine = ++attempt;
    triedAt = Date.now();
    try {
      const channel = openChannel(arrived, () => {
        // Rust dropped the channel (a failed send, or a later attach replaced it): nothing more comes on it, so the streams go on from their cursors through the edge
        if (!gone && mine === attempt) fail();
      });
      if (channel === undefined) return;
      const given = await token();
      const answer: unknown = await Promise.resolve(run("code_local_attach", { channel, token: given }));
      const id = typeof answer === "object" && answer !== null && Reflect.get(answer, "ok") === true ? Reflect.get(answer, "hostId") : undefined;
      if (gone || typeof id !== "string") return;
      invoke = run;
      host = id;
      heard = Date.now();
      renew = setInterval(() => {
        for (const chan of open) call("code_local_data", { frame: JSON.stringify({ v: 1, type: "data_credit", chan, bytes: 0 }) });
      }, RENEW_MS);
    } catch {
      // a refused or failed attach leaves the edge as the path; the next open tries again
    } finally {
      attaching = false;
    }
  };

  const sendOf = async (
    command: string,
    args: Record<string, unknown>,
    again: "send" | "check" | undefined,
    readsDelivery: boolean,
  ): Promise<SendAnswer | undefined> => {
    const run = invoke;
    if (host === undefined || run === undefined) return undefined;
    try {
      const answer = await run(command, { hostId: host, ...args });
      if (typeof answer !== "object" || answer === null || Reflect.get(answer, "ok") !== true) return undefined;
      const result = Reflect.get(answer, "result") as { outcome?: string; text?: string; code?: string; detail?: string } | undefined;
      if (result === undefined) return undefined;
      if (result.outcome === "done") {
        const text = result.text ?? "";
        const delivery = !readsDelivery
          ? undefined
          : text.startsWith("Queued for the session ")
            ? "queued"
            : text.startsWith("The program that runs that session is holding your message")
              ? "held"
              : text.startsWith("Gave the words to the session ")
                ? "taken"
                : undefined;
        return answerOf({ ok: true, ...(delivery === undefined ? null : { delivery }) }, again);
      }
      const notSent = result.code === "not_found" && result.detail === "not_sent";
      const code = notSent ? "not_sent" : (result.code ?? "failed");
      return answerOf(
        {
          ok: false,
          code,
          ...(result.detail === undefined || notSent ? null : { detail: result.detail }),
          ...(result.outcome === "refused" ? { refused: true as const } : null),
        },
        again,
      );
    } catch {
      return undefined;
    }
  };

  void attach();

  return {
    ready: () => host !== undefined,
    hostId: () => host,
    tryAttach: () => {
      if (host === undefined && !attaching && !gone && Date.now() - triedAt >= RETRY_MS) void attach();
    },
    onFail: (l) => {
      fails.add(l);
      return () => fails.delete(l);
    },
    send: (frame) => {
      const out = hostFrame(frame);
      if (out === undefined || host === undefined) return false;
      if (out.type === "data_open") open.add(out.chan as number);
      if (out.type === "data_close") {
        open.delete(out.chan as number);
        owed.delete(out.chan as number);
      }
      call("code_local_data", { frame: JSON.stringify(out) });
      return true;
    },
    onFrame: (l) => {
      frames.add(l);
      return () => frames.delete(l);
    },
    onBinary: (l) => {
      binaries.add(l);
      return () => binaries.delete(l);
    },
    takesStream: () => host !== undefined,
    heardAt: () => heard,
    words: async (key, args) => {
      if ((args.attached?.length ?? 0) > 0) return undefined;
      return await sendOf("code_local_send", { session: key.session, key: args.key, text: args.text, again: args.again }, args.again, true);
    },
    begin: async (args) => {
      if ((args.attached?.length ?? 0) > 0) return undefined;
      // the request id is the send key's source: the edge digests the same id, so a start the window did not answer and the edge asks again is one write
      return await sendOf(
        "code_local_start",
        { requestId: args.key, session: args.session, folder: args.folder, text: args.text, ...(args.model === undefined ? null : { model: args.model }) },
        undefined,
        false,
      );
    },
    dispose: () => {
      gone = true;
      if (renew !== undefined) clearInterval(renew);
      frames.clear();
      binaries.clear();
      fails.clear();
    },
  };
}
