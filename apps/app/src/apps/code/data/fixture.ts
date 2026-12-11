/**
 * A scripted Mac for the stream: a `StreamLink` that answers `data_open` the way the Mac does (the newest blocks first, then pushed ones, pages, blobs as binary
 * parts) and writes a keyed send once. It drives the same transport the app uses, so tests and a design review see the real code, not a stand-in for it.
 */

import { deepEqual } from "./deepEqual";
import { blockKeyOf } from "./outbox";
import type { SendAnswer, SendVia, StreamLink } from "./transport";
import { type Block, type DataFrame, type DataOpen, encodePart, type StreamState, type WatchKey } from "./wire";

export interface FakeMac {
  readonly link: StreamLink & { setUp(up: boolean): void; reconnect(): void };
  readonly sendVia: SendVia;
  /** Every `data_open` the client sent, in order. */
  readonly opens: DataOpen[];
  /** Every keyed send that reached the Mac: the key, and whether it was a check. */
  readonly sends: { key: string; again: "send" | "check" | undefined }[];
  /** The blocks the Mac holds, oldest first. */
  readonly blocks: Block[];
  /** A block the file just grew by: pushed to every open session channel. */
  push(block: Block, state?: StreamState): void;
  /** The file rotated: the epoch changes and the open streams get a reset. */
  rotate(blocks: Block[]): void;
  /** The next `n` keyed sends are answered "Claude is holding this" (a peer message its settings hold), and written once `release` lets them go. */
  hold(n: number): void;
  /** Lets the held messages go (the person allowed them). */
  release(): void;
  /** The next `n` keyed sends are lost before the Mac sees them (a link that dropped the frame). */
  lose(n: number): void;
  setState(state: StreamState): void;
}

const order = (n: number): string => `2026-11-11T10:00:${String(n % 60).padStart(2, "0")}Z#u${String(n).padStart(6, "0")}#0`;

/** A block of a conversation: `n`th, alternating the person and the program. */
export function blockN(n: number, over: Partial<Block> = {}): Block {
  const user = n % 2 === 0;
  return {
    id: `b${String(n).padStart(6, "0")}#0`,
    order: order(n),
    ts: `2026-11-11T10:${String(Math.floor(n / 60) % 60).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}Z`,
    role: user ? "user" : "assistant",
    kind: "text",
    text: user ? `question ${n}` : `answer ${n}`,
    ...over,
  };
}

export function createFakeMac(opts: { blocks?: Block[]; epoch?: number; tail?: number; state?: StreamState } = {}): FakeMac {
  const blocks: Block[] = [...(opts.blocks ?? [])];
  let epoch = opts.epoch ?? 1;
  let seq = blocks.length;
  const seqOf = new Map<string, number>(blocks.map((b, i) => [b.id, i + 1]));
  let state: StreamState = opts.state ?? { state: "idle", title: "Fixture" };
  const tail = opts.tail ?? 40;
  const frameL = new Set<(f: DataFrame) => void>();
  const binaryL = new Set<(d: Uint8Array) => void>();
  const reconnectL = new Set<() => void>();
  const opens: DataOpen[] = [];
  const sends: FakeMac["sends"] = [];
  const written = new Set<string>();
  const watching = new Map<number, WatchKey>();
  let up = true;
  let lost = 0;
  let holding = 0;
  const emit = (f: DataFrame) => {
    for (const l of [...frameL]) l(f);
  };
  const later = (fn: () => void) => queueMicrotask(fn);
  const blocksFrame = (chan: number, list: Block[], extra: Partial<Extract<DataFrame, { type: "data_blocks" }>> = {}): DataFrame => ({
    type: "data_blocks",
    chan,
    epoch,
    seq,
    blocks: list,
    state,
    ...extra,
  });

  const onOpen = (o: DataOpen) => {
    opens.push(o);
    if (o.kind === "remote_session") {
      watching.set(o.chan, { hostId: o.hostId ?? "", session: o.session ?? "" });
      later(() => {
        // resumes from the cursor when it still covers it: exactly the gap, no backfill
        if (o.have && o.have.epoch === epoch && o.have.seq <= seq) {
          const gap = blocks.filter((b) => (seqOf.get(b.id) ?? 0) > (o.have?.seq ?? 0));
          emit(blocksFrame(o.chan, gap));
          return;
        }
        const first = Math.max(0, blocks.length - tail);
        emit(blocksFrame(o.chan, blocks.slice(first), { reset: true, hasMoreBefore: first > 0 }));
      });
    } else if (o.kind === "remote_page") {
      later(() => {
        const at = blocks.findIndex((b) => b.id === o.before);
        const end = at < 0 ? blocks.length : at;
        const start = Math.max(0, end - (o.limit ?? 200));
        emit(blocksFrame(o.chan, blocks.slice(start, end), { hasMoreBefore: start > 0, hasMoreAfter: end < blocks.length }));
      });
    } else if (o.kind === "remote_blob") {
      later(() => {
        const bytes = new TextEncoder().encode(`blob:${o.ref ?? ""}`);
        emit({ type: "data_ok", chan: o.chan, bytes: bytes.length, mediaType: "image/png" });
        const half = Math.ceil(bytes.length / 2);
        for (const d of [encodePart(o.chan, 1, false, bytes.subarray(0, half)), encodePart(o.chan, 2, true, bytes.subarray(half))])
          for (const l of [...binaryL]) l(d);
      });
    }
  };

  const link: FakeMac["link"] = {
    send: (frame) => {
      if (!up) return false;
      if (frame.type === "data_open") onOpen(frame as unknown as DataOpen);
      else if (frame.type === "data_close") watching.delete(frame.chan as number);
      return true;
    },
    onFrame: (l) => {
      frameL.add(l);
      return () => frameL.delete(l);
    },
    onBinary: (l) => {
      binaryL.add(l);
      return () => binaryL.delete(l);
    },
    onReconnect: (l) => {
      reconnectL.add(l);
      return () => reconnectL.delete(l);
    },
    takesStream: () => up,
    setUp: (v) => {
      up = v;
    },
    reconnect: () => {
      up = true;
      watching.clear();
      for (const l of [...reconnectL]) l();
    },
  };

  const sendVia: SendVia = async (_key, args) => {
    if (!up) return { state: "unreachable" } satisfies SendAnswer;
    if (args.again !== "check" && lost > 0) {
      lost -= 1;
      return { state: "unreachable" };
    }
    if (args.again !== "check" && holding > 0 && !written.has(args.key)) {
      holding -= 1;
      return { state: "refused", code: "not_allowed", detail: "held" } as SendAnswer;
    }
    sends.push({ key: args.key, again: args.again });
    if (args.again === "check") return { state: written.has(args.key) ? "written" : "not_written" };
    if (!written.has(args.key)) {
      written.add(args.key);
      const n = blocks.length;
      mac.push({ ...blockN(n, { role: "user", text: args.text }), id: `u${args.key}#0`, key: blockKeyOf(args.key) });
    }
    return { state: "written" };
  };

  const mac: FakeMac = {
    link,
    sendVia,
    opens,
    sends,
    blocks,
    push: (block, next) => {
      blocks.push(block);
      seq += 1;
      seqOf.set(block.id, seq);
      if (next) state = next;
      for (const chan of watching.keys()) later(() => emit(blocksFrame(chan, [block])));
    },
    rotate: (next) => {
      epoch += 1;
      blocks.length = 0;
      blocks.push(...next);
      seq = next.length;
      seqOf.clear();
      next.forEach((b, i) => seqOf.set(b.id, i + 1));
      for (const chan of watching.keys()) later(() => emit(blocksFrame(chan, blocks.slice(-tail), { reset: true })));
    },
    hold: (n) => {
      holding = n;
    },
    release: () => {
      holding = 0;
    },
    lose: (n) => {
      lost = n;
    },
    setState: (next) => {
      if (deepEqual(state, next)) return;
      state = next;
      for (const chan of watching.keys()) later(() => emit(blocksFrame(chan, [])));
    },
  };
  return mac;
}
