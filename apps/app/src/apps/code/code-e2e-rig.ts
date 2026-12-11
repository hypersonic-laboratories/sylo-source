/**
 * A whole Remote, small, for the end-to-end tests (./code-e2e.test.ts): the app's own pieces (the store, the live source, the link) over a fake chat connection,
 * a fake edge and a fake Mac. Only the three things outside the app are made up, and they keep the facts a real one keeps:
 *
 *   - the Mac's inbox: one write counter per session, which is what "twice" means; a persistent record of the keys it was given (a Mac that takes `remote_send_once`
 *     says under a key whether it has the words, and a check never writes), which a restart keeps; an old Mac keeps none and cannot tell;
 *   - the edge's result cache by request id, which a restart of the Mac wipes;
 *   - the connection: frames in flight are given up with it (`remote_not_sent`, as the protocol's session does), it counts its welcomes, and a frame is carried or not.
 *
 * Time is the test's fake clock: a round trip is `RTT_MS`, so "one check round trip" is a number the tests can wait for.
 */
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { REMOTE_CALL_MS } from "@sylo/protocol/client/remote-budget";

import { closeCache, openCache } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";
import type { RemoteEvent } from "@/core/chat/store";
import { keepIndex, useKept } from "./kept";
import { createCodeLink, type RemoteChat } from "./link";
import { createLive } from "./live";
import type { CodeSource } from "./source";
import { keepWords } from "./wordsKept";

/** One hop of a request, each way. */
export const RTT_MS = 50;
/** How long a slow write takes. */
export const SLOW_WRITE_MS = 20_000;
/** How long the Mac is gone in a restart. */
export const RESTART_MS = 3000;
/** How long a write to the device's shelf takes to reach its disk. */
export const COMMIT_MS = 30;

export const HOST = "h1";
/** The session the scenarios are about, and a second one that keeps the busy/idle difference out of the first. */
export const SESSION = "00000000-0000-4000-8000-0000000000a1";
export const OTHER = "00000000-0000-4000-8000-0000000000b2";

type Frame = {
  readonly type: string;
  readonly requestId: string;
  readonly hostId?: string;
  readonly session?: string;
  readonly run?: string;
  readonly text?: string;
  readonly again?: "send" | "check";
  readonly after?: number;
  readonly last?: true;
  readonly before?: number;
};

/** What the Mac does with the next plain send it is given, once. */
export type Fault =
  /** It writes the words, then restarts before it answers. */
  | "restart_after_write"
  /** It restarts before it writes, and nothing is answered. */
  | "restart_before_write"
  /** It writes the words, and the connection to Sylo drops before the answer is back. */
  | "link_drops_after_write"
  /**
   * It writes the words and drops away; the edge's call to it is held with no answer. At the Mac's next hello the edge ends it as one that may have run
   * (`unconfirmed`), the call being marked to end on reconnect; with the Mac never back, at the call's budget (`REMOTE_CALL_MS`).
   */
  | "mac_drops_holding"
  /** It writes the words, and the connection to Sylo drops before the answer is back, with no word to the app that the ask is given up. */
  | "link_drops_silently"
  /** It takes `SLOW_WRITE_MS` to write: the words land, and the answer comes, that long after the call. A check in the meantime meets a Mac whose line is busy. */
  | "slow_write";

export interface RigOptions {
  /** A Mac from before send-once: it keeps no record of keys, so it cannot say, and it takes the same words twice. */
  readonly oldHost?: boolean;
  /** An edge from before the list names the computers that did not answer: it lists a session only while its own computer is on. */
  readonly edgeDropsAway?: boolean;
  /** An edge that names them: the same omission, with the list's `away` member saying which computer and why (`remoteListAway`). */
  readonly edgeAway?: boolean;
  /** The session works: its user line is in the transcript only at the turn boundary (`boundary`). */
  readonly busy?: boolean;
  /** The session's lines before the scenario starts (the default is a short greeting). */
  readonly lines?: readonly string[];
  /**
   * The edge's line to the Mac is one call at a time (client protocol, rule 80) and each call holds it this long: a list, a read and a check asked together are
   * answered one after the other, in the order they were asked. Absent: no line, every call is served at once.
   */
  readonly lineMs?: number;
}

export interface Rig {
  readonly source: CodeSource;
  /** The inbox writes of a session: the count that must be one. */
  writes(session?: string): number;
  /** What the inbox was given, in order. */
  inbox(session?: string): readonly string[];
  /** The requests the Mac was asked, by kind: a plain send, a send under a key again, a check. */
  asked(): { readonly sends: number; readonly checks: number; readonly lists: number; readonly reads: number };
  fault(next: Fault): void;
  /** The next list is asked of a Mac that is connected and does not answer in time: the edge lists none of its sessions. */
  failNextList(): void;
  /** Every list is asked of a Mac that is connected and does not answer in time, until `answerLists`: the edge lists none of its sessions and names it away. */
  silenceLists(): void;
  answerLists(): void;
  /** The Mac pushes that a session grew (`remote_moved`): proof, with no list, that it answers. */
  pushMoved(session?: string): void;
  /** The most `remote_send` frames that were ever out under one request id at once: the one-ask-per-key rule says one. */
  mostInFlight(): number;
  /** The next `count` checks are answered busy (the edge's line to the Mac was occupied): lost, with the Mac and the link up. */
  busyChecks(count: number): void;
  /** The Mac goes away. */
  hostDown(): void;
  /** The Mac comes back. */
  hostUp(): void;
  /** The app is opened again: a fresh live source over the same edge and Mac (the store's own is detached by the test), with nothing kept in it. */
  reload(): CodeSource;
  /** The person unlinks the Mac: it is no longer one of the computers, and the edge lists none of its sessions. */
  unlink(): void;
  /** The Mac restarts: away now, back after `ms`, with the edge's result cache wiped. */
  restart(ms?: number): void;
  linkDown(): void;
  linkUp(): void;
  /** The turn ends: a busy session's user lines reach its transcript. */
  boundary(session?: string): void;
  /** The session's lines as the Mac holds them now. */
  transcript(session?: string): readonly string[];
  isHostUp(): boolean;
  isLinkUp(): boolean;
  /** The number of welcomes the connection has had. */
  connections(): number;
  dispose(): void;
}

/** The fake edge and Mac, behind a fake chat connection, with the app's own link and live source on top. */
export function createRig(options: RigOptions = {}): Rig {
  let linkUp = true;
  let connection = 1;
  let hostUp = true;
  let linked = true;
  const hostListeners = new Set<() => void>();
  const remoteListeners = new Set<(event: RemoteEvent) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  /** Requests out on the connection that is open, which are given up with it. */
  const inFlight = new Set<string>();
  const writes = new Map<string, number>();
  const inboxes = new Map<string, string[]>();
  const lines = new Map<string, string[]>([[SESSION, [...(options.lines ?? ["you said: Hello", "says: Hi"])]]]);
  /** A busy session's user lines, held until the turn ends. */
  const held = new Map<string, string[]>();
  /** The keys the Mac was given: it keeps them across a restart (a new Mac), or does not keep them at all (an old one). */
  const said = new Set<string>();
  /** The edge's answers by request id, which a restart of the Mac wipes. */
  const cache = new Map<string, ServerFrame>();
  const counts = { sends: 0, checks: 0, lists: 0, reads: 0 };
  /** The `remote_send` frames out per request id, until each is answered or the connection that carried it is gone. */
  const out = new Map<string, number>();
  let most = 0;
  let heldCall: { readonly key: string; readonly asked: number } | undefined;
  let nextFault: Fault | undefined;
  let busy = 0;

  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  const tell = () => {
    for (const listener of [...hostListeners]) listener();
  };
  const emit = (event: RemoteEvent) => {
    for (const listener of [...remoteListeners]) listener(event);
  };
  /** The answer comes back one hop later, on the connection it was asked on, and is lost if that one is gone. */
  const reply = (frame: ServerFrame, asked: number) => {
    later(RTT_MS, () => {
      if (!linkUp || connection !== asked) return;
      const id = (frame as { readonly requestId: string }).requestId;
      inFlight.delete(id);
      if (out.has(id)) out.set(id, Math.max(0, (out.get(id) ?? 1) - 1));
      emit({ kind: "remote", frame } as RemoteEvent);
    });
  };
  const refuse = (requestId: string, code: string, asked: number) =>
    reply({ type: "remote_result", requestId, outcome: "refused", code } as ServerFrame, asked);

  let listFails = false;
  let listsSilent = false;
  /** Whether the edge leaves the Mac's sessions out of this list: it is off, or its list failed. */
  const omits = () => (options.edgeDropsAway === true || options.edgeAway === true) && (!hostUp || listFails || listsSilent);
  const awayWire = () => (options.edgeAway === true && omits() ? [{ hostId: HOST, why: hostUp ? "no_answer" : "offline" }] : undefined);
  const sessionsWire = () =>
    [SESSION, OTHER]
      .filter((id) => lines.has(id) || id === OTHER)
      .filter(() => linked && !omits())
      .map((id) => ({
        hostId: HOST,
        // a session of the person's own, named by its session (not a run your Sylo started)
        session: id,
        folder: "~/a",
        title: id === SESSION ? "Fix it" : "Other",
        state: id === SESSION && options.busy === true ? "working" : "waiting",
        at: 1,
      }));

  const write = (session: string, text: string, key: string) => {
    writes.set(session, (writes.get(session) ?? 0) + 1);
    inboxes.set(session, [...(inboxes.get(session) ?? []), text]);
    if (options.oldHost !== true) said.add(key);
    if (options.busy === true && session === SESSION) held.set(session, [...(held.get(session) ?? []), text]);
    else lines.set(session, [...(lines.get(session) ?? []), `you said: ${text}`]);
  };

  const goDown = () => {
    if (!hostUp) return;
    hostUp = false;
    tell();
  };
  const goUp = () => {
    if (hostUp) return;
    hostUp = true;
    // the call held while the Mac was away is ended as one that may have run at the Mac's next hello (the edge marked it to end on reconnect)
    const held = heldCall;
    heldCall = undefined;
    if (held !== undefined)
      reply({ type: "remote_result", requestId: held.key, outcome: "failed", code: "failed", detail: "unconfirmed" } as ServerFrame, held.asked);
    tell();
  };
  const restart = (ms = RESTART_MS) => {
    goDown();
    cache.clear();
    later(ms, goUp);
  };

  const send = (frame: Frame, asked: number) => {
    const key = frame.requestId;
    const session = frame.session ?? SESSION;
    if (!hostUp) return refuse(key, "offline", asked);
    if (frame.again === "check") {
      counts.checks += 1;
      if (busy > 0) {
        busy -= 1;
        return refuse(key, "busy", asked);
      }
      // an old Mac cannot say what became of a key; a new one says under the key whether it has the words, and writes nothing
      if (options.oldHost === true)
        return reply({ type: "remote_result", requestId: key, outcome: "failed", code: "failed", detail: "unconfirmed" } as ServerFrame, asked);
      if (said.has(key)) return reply({ type: "remote_result", requestId: key, outcome: "ok" } as ServerFrame, asked);
      return refuse(key, "not_sent", asked);
    }
    counts.sends += 1;
    const cached = cache.get(key);
    if (cached !== undefined) return reply(cached, asked);
    if (said.has(key)) {
      const done = { type: "remote_result", requestId: key, outcome: "ok" } as ServerFrame;
      cache.set(key, done);
      return reply(done, asked);
    }
    const fault = nextFault;
    nextFault = undefined;
    if (fault === "restart_before_write") {
      // the call is lost on the way in: the edge says only that it failed
      restart();
      return reply({ type: "remote_result", requestId: key, outcome: "failed", code: "failed" } as ServerFrame, asked);
    }
    if (fault === "slow_write") {
      later(SLOW_WRITE_MS, () => {
        write(session, frame.text ?? "", key);
        const done = { type: "remote_result", requestId: key, outcome: "ok" } as ServerFrame;
        cache.set(key, done);
        reply(done, asked);
      });
      return;
    }
    write(session, frame.text ?? "", key);
    if (fault === "restart_after_write") {
      restart();
      return reply({ type: "remote_result", requestId: key, outcome: "failed", code: "failed" } as ServerFrame, asked);
    }
    if (fault === "mac_drops_holding") {
      goDown();
      heldCall = { key, asked };
      // the Mac never comes back: at the call's budget the edge says it cannot tell, if the connection it was asked on is still there
      later(REMOTE_CALL_MS, () => {
        if (heldCall?.key !== key) return;
        heldCall = undefined;
        reply({ type: "remote_result", requestId: key, outcome: "failed", code: "failed", detail: "unconfirmed" } as ServerFrame, asked);
      });
      return;
    }
    if (fault === "link_drops_silently") {
      later(RTT_MS / 2, () => dropLink(false));
      return;
    }
    if (fault === "link_drops_after_write") {
      later(RTT_MS / 2, dropLink);
      return;
    }
    const done = { type: "remote_result", requestId: key, outcome: "ok" } as ServerFrame;
    cache.set(key, done);
    reply(done, asked);
  };

  const read = (frame: Frame, asked: number) => {
    counts.reads += 1;
    if (!hostUp) return refuse(frame.requestId, "offline", asked);
    // a Mac that does not answer lists answers no read either: the edge's line to it is busy
    if (listsSilent) return refuse(frame.requestId, "busy", asked);
    const all = lines.get(frame.session ?? SESSION) ?? [];
    const first = frame.last === true ? 1 : frame.before !== undefined ? Math.max(1, frame.before - 600) : (frame.after ?? 0) + 1;
    const end = frame.before !== undefined ? frame.before - 1 : all.length;
    const page = all.slice(first - 1, end);
    reply(
      {
        type: "remote_lines",
        requestId: frame.requestId,
        lines: page,
        cursor: all.length,
        state: options.busy === true ? "working" : "waiting",
        more: false,
        ...(frame.last === true || frame.before !== undefined ? { first, earlier: first > 1 } : {}),
      } as ServerFrame,
      asked,
    );
  };

  /** When the edge's line to the Mac is free next (`RigOptions.lineMs`). */
  let lineFree = 0;
  const handle = (frame: Frame, asked: number) => {
    const wait = options.lineMs === undefined ? 0 : Math.max(0, lineFree - Date.now());
    if (options.lineMs === undefined) return serve(frame, asked);
    lineFree = Date.now() + wait + options.lineMs;
    later(wait + options.lineMs, () => {
      if (linkUp && connection === asked) serve(frame, asked);
    });
  };
  const serve = (frame: Frame, asked: number) => {
    if (frame.type === "remote_list") {
      counts.lists += 1;
      const away = awayWire();
      const wire = reply({ type: "remote_sessions", requestId: frame.requestId, sessions: sessionsWire(), ...(away ? { away } : {}) } as ServerFrame, asked);
      listFails = false;
      return wire;
    }
    if (frame.type === "remote_read") return read(frame, asked);
    if (frame.type === "remote_send") return send(frame, asked);
    refuse(frame.requestId, "unsupported", asked);
  };

  /** The connection drops: the requests it waits on are given up with it, as the protocol's session does (`remote_not_sent`, no code). */
  function dropLink(told = true): void {
    if (!linkUp) return;
    linkUp = false;
    if (told) for (const requestId of inFlight) emit({ kind: "remote_not_sent", requestId } as RemoteEvent);
    inFlight.clear();
    out.clear();
    tell();
  }

  const chat: RemoteChat = {
    takesRemote: true,
    takesRemoteTail: true,
    takesRemoteTasks: false,
    takesRemoteSendOnce: true,
    takesRemoteModels: false,
    remoteSend: (frame: never) => {
      if (!linkUp) return false;
      const asked = connection;
      const sent = frame as Frame;
      inFlight.add(sent.requestId);
      if (sent.type === "remote_send") {
        out.set(sent.requestId, (out.get(sent.requestId) ?? 0) + 1);
        most = Math.max(most, out.get(sent.requestId) ?? 0);
      }
      later(RTT_MS, () => {
        if (linkUp && connection === asked) handle(sent, asked);
      });
      return true;
    },
    onRemote: (listener) => {
      remoteListeners.add(listener);
      return () => remoteListeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      hostListeners.add(listener);
      return () => hostListeners.delete(listener);
    },
    approve: () => {},
    decline: () => {},
  };
  // the chat's snapshot is a new object whenever something in it changed, as the real one is
  let snapshot = view();
  function view() {
    return {
      hosts: linked
        ? [{ hostId: HOST, platform: "macos", state: hostUp ? "ready" : "offline", since: 1, linkedAt: 1, ...(hostUp ? { label: "Studio" } : {}) }]
        : [],
      approvals: [],
      history: { connection },
    } as unknown as ReturnType<RemoteChat["getSnapshot"]>;
  }
  hostListeners.add(() => {
    snapshot = view();
  });

  let source = createLive(createCodeLink(chat));

  return {
    get source() {
      return source;
    },
    reload: () => {
      source.dispose();
      source = createLive(createCodeLink(chat));
      return source;
    },
    writes: (session = SESSION) => writes.get(session) ?? 0,
    inbox: (session = SESSION) => inboxes.get(session) ?? [],
    asked: () => ({ ...counts }),
    mostInFlight: () => most,
    fault: (next) => {
      nextFault = next;
    },
    failNextList: () => {
      listFails = true;
    },
    silenceLists: () => {
      listsSilent = true;
    },
    answerLists: () => {
      listsSilent = false;
    },
    pushMoved: (session = SESSION) => emit({ kind: "remote", frame: { type: "remote_moved", hostId: HOST, session } } as RemoteEvent),
    busyChecks: (count) => {
      busy = count;
    },
    hostDown: goDown,
    hostUp: goUp,
    unlink: () => {
      linked = false;
      tell();
    },
    restart,
    linkDown: () => dropLink(),
    linkUp: () => {
      if (linkUp) return;
      linkUp = true;
      connection += 1;
      tell();
    },
    boundary: (session = SESSION) => {
      for (const text of held.get(session) ?? []) lines.set(session, [...(lines.get(session) ?? []), `you said: ${text}`]);
      held.delete(session);
    },
    transcript: (session = SESSION) => lines.get(session) ?? [],
    isHostUp: () => hostUp,
    isLinkUp: () => linkUp,
    connections: () => connection,
    dispose: () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      source.dispose();
      hostListeners.clear();
      remoteListeners.clear();
    },
  };
}

/**
 * The device the app runs on: the sealed cache the person's words are kept in (a memory shelf and a seal that hides what it is given, as the real ones do) and
 * the real `keepWords` keeper over the real words store. A launch starts the keeper first and opens the cache later (`unlock`), as the app does: the person's keys
 * are ready after the first screen. A kill is the process dying: nothing waiting to be written is written.
 */
export function createDevice() {
  /** What is on the disk, and what was written since and is not yet (the web's shelf writes behind: ./core/cache/idb-shelf.ts). */
  const entries = new Map<string, Uint8Array | string>();
  const waiting = new Map<string, Uint8Array | string | null>();
  let commitAt: ReturnType<typeof setTimeout> | undefined;
  let waiters: Array<() => void> = [];
  /** The disk never says it has written (a hung IndexedDB). */
  let hung = false;
  const commit = () => {
    commitAt = undefined;
    for (const [key, value] of waiting) {
      if (value === null) entries.delete(key);
      else entries.set(key, value);
    }
    waiting.clear();
    const done = waiters;
    waiters = [];
    for (const resolve of done) resolve();
  };
  const write = (key: string, value: Uint8Array | string | null) => {
    waiting.set(key, value);
    commitAt ??= setTimeout(commit, COMMIT_MS);
  };
  const seen = (key: string) => (waiting.has(key) ? (waiting.get(key) ?? undefined) : entries.get(key));
  const shelf: CacheShelf & { settled(): Promise<void> } = {
    getBytes: (key) => {
      const value = seen(key);
      return value instanceof Uint8Array ? value : undefined;
    },
    setBytes: (key, value) => write(key, value),
    getText: (key) => {
      const value = seen(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => write(key, value),
    remove: (key) => write(key, null),
    clear: () => {
      entries.clear();
      waiting.clear();
    },
    settled: () => (hung ? new Promise<void>(() => undefined) : waiting.size === 0 ? Promise.resolve() : new Promise<void>((resolve) => waiters.push(resolve))),
  };
  const sealer: CacheSealer = {
    owner: "e2e.device",
    seal: (_slot, plain) => plain.map((byte) => byte ^ 0x5a),
    open: (_slot, envelope) => envelope.map((byte) => byte ^ 0x5a),
  };
  let stopKeeping: (() => void) | undefined;
  let stopIndex: (() => void) | undefined;
  return {
    /** The app starts: the keepers (the person's words, and the open thread's lines with their index) are there, the cache is not open yet. */
    launch: () => {
      stopKeeping?.();
      stopKeeping = keepWords();
      stopIndex?.();
      stopIndex = keepIndex();
    },
    /** The shelf's disk stops answering: a flush waits for ever. */
    hang: () => {
      hung = true;
    },
    /** The cache opens: what was kept is restored under anything said since. */
    unlock: () => void openCache(sealer, shelf),
    /**
     * The process dies: no write that was waiting is made, and nothing stays in memory. What is on the shelf of this device is what was written: the
     * person's words, and the lines of the thread that were open (painted again at the next launch, before the first read comes).
     */
    kill: () => {
      stopKeeping?.();
      stopKeeping = undefined;
      stopIndex?.();
      stopIndex = undefined;
      closeCache({ wipe: false });
      useKept.getState().reset();
      // what was written to the shelf and not yet on its disk is gone with the process
      clearTimeout(commitAt);
      commitAt = undefined;
      waiting.clear();
      waiters = [];
    },
    /** The person signs out: the shelf is wiped, and whatever the app holds of them in memory goes (`onCacheWipe`). */
    signOut: () => {
      closeCache({ wipe: true });
      stopKeeping?.();
      stopKeeping = undefined;
      stopIndex?.();
      stopIndex = undefined;
    },
    /** How many sealed slots are on the shelf. */
    slots: () => entries.size,
  };
}
