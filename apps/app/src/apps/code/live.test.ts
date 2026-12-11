// Remote over the wire: the frames it sends, the answers it waits for, and what it says when there is no answer.
import { type ClientFrame, remoteSendFrameSchema, remoteStartFrameSchema, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GUEST_FOLDER, setGuest } from "@/core/guest";
import { useListKept } from "./listKept";
import { createLive, type RemoteLink, SETUP_WAIT_MS, standingOf, unavailableSource, WAIT_MS } from "./live";
import type { Host } from "./model";
import { readinessOf } from "./readiness";

let counter = 0;
vi.mock("@/core/platform/random", () => ({ newId: () => `id-${++counter}` }));

const ID = "r0000000000000001";

function link(): RemoteLink & {
  sent: ClientFrame[];
  push(frame: ServerFrame): void;
  notSent(requestId: string, code?: string): void;
  open: boolean;
  tail: boolean;
  tasks: boolean;
  attach: boolean;
  sessionAttach: boolean;
  alone: boolean;
  once: boolean;
  follow: boolean;
  minor: number | undefined;
  computers: ReturnType<RemoteLink["hosts"]>[number][];
  /** The list of computers changed (the link tells what is online now). */
  hostsChanged(): void;
  /** The connection came back. */
  reconnected(): void;
  /** The connection closed. */
  closed(): void;
  stage: boolean;
} {
  const listeners = new Set<(frame: ServerFrame) => void>();
  const hostListeners = new Set<() => void>();
  const reconnects = new Set<() => void>();
  const closes = new Set<() => void>();
  const unsent = new Set<(requestId: string, code?: string) => void>();
  const self = {
    sent: [] as ClientFrame[],
    open: true,
    tail: true,
    tasks: true,
    attach: true,
    sessionAttach: true,
    alone: true,
    takesAttachAlone: () => self.alone,
    once: true,
    takesSendOnce: () => self.open && self.once,
    welcomed: () => self.open,
    follow: false,
    takesFollow: () => self.follow,
    takesTail: () => self.tail,
    takesTasks: () => self.tasks,
    takesAttach: () => self.attach,
    takesSessionAttach: () => self.sessionAttach,
    push: (frame: ServerFrame) => {
      for (const l of listeners) l(frame);
    },
    notSent: (requestId: string, code?: string) => {
      for (const l of unsent) l(requestId, code);
    },
    onNotSent(listener: (requestId: string, code?: string) => void) {
      unsent.add(listener);
      return () => unsent.delete(listener);
    },
    send(frame: ClientFrame) {
      if (!self.open) return false;
      self.sent.push(frame);
      return true;
    },
    onFrame(listener: (frame: ServerFrame) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    minor: 230 as number | undefined,
    serverMinor: () => self.minor,
    computers: [{ id: "h1", label: "Studio", online: true }],
    hosts: () => self.computers,
    onHosts: (listener: () => void) => {
      hostListeners.add(listener);
      return () => hostListeners.delete(listener);
    },
    hostsChanged: () => {
      for (const l of [...hostListeners]) l();
    },
    onReconnect: (listener: () => void) => {
      reconnects.add(listener);
      return () => reconnects.delete(listener);
    },
    reconnected: () => {
      for (const l of [...reconnects]) l();
    },
    onClose: (listener: () => void) => {
      closes.add(listener);
      return () => closes.delete(listener);
    },
    closed: () => {
      for (const l of [...closes]) l();
    },
    stage: true,
    takesAttachStage: () => self.stage,
    asks: () => [],
    onAsks: () => () => {},
    decide: () => Promise.resolve(true),
  };
  return self;
}

afterEach(() => vi.useRealTimers());

describe("Remote over your Sylo", () => {
  it("names a computer that delists from the list kept on this device, so 'Your Mac' never names one of several", () => {
    useListKept.getState().keep({
      hosts: [{ id: "h1", label: "rp3 Mac", online: false, harnesses: [] }],
      sessions: [],
    });
    const wire = link();
    wire.computers = [{ id: "h1", label: undefined as unknown as string, online: true }];
    const source = createLive(wire);
    expect(source.snapshot().hosts.map((h) => h.label)).toEqual(["rp3 Mac"]);
    useListKept.getState().clear();
    source.dispose();
  });

  it("calls a computer with no name 'Your Mac' in the language shown, and keeps no such word as its name", () => {
    useListKept.getState().keep({ hosts: [{ id: "h1", label: "", online: false, harnesses: [] }], sessions: [] });
    const wire = link();
    wire.computers = [{ id: "h1", label: undefined as unknown as string, online: true }];
    const source = createLive(wire);
    expect(source.snapshot().hosts.map((h) => [h.label, h.unnamed])).toEqual([["Your Mac", true]]);
    useListKept.getState().keep(source.snapshot());
    expect(useListKept.getState().list.hosts.map((h) => h.label)).toEqual([""]);
    useListKept.getState().clear();
    source.dispose();
  });

  it("tells that something came back from one place: a computer that went from off to on, and the link that reconnected, and nothing for a computer that stays on or goes off", async () => {
    const wire = link();
    wire.computers = [
      { id: "h1", label: "Studio", online: true },
      { id: "h2", label: "Air", online: false },
    ];
    const source = createLive(wire);
    const came: unknown[] = [];
    const off = source.cameBack?.((event) => came.push(event));
    // a computer that stays on, and the list changing for another reason
    wire.hostsChanged();
    expect(came).toEqual([]);
    // one that goes off is not a return; coming back is, once
    wire.computers = [
      { id: "h1", label: "Studio", online: false },
      { id: "h2", label: "Air", online: true },
    ];
    wire.hostsChanged();
    expect(came).toEqual([{ host: "h2" }]);
    wire.computers = [
      { id: "h1", label: "Studio", online: true },
      { id: "h2", label: "Air", online: true },
    ];
    wire.hostsChanged();
    expect(came).toEqual([{ host: "h2" }, { host: "h1" }]);
    wire.hostsChanged();
    expect(came).toHaveLength(2);
    // the link that reconnected covers every computer
    // (told after the asks given up at the reconnect have been handled, one turn later)
    wire.reconnected();
    expect(came).toHaveLength(2);
    await new Promise((done) => setTimeout(done, 0));
    expect(came.at(-1)).toEqual({ link: true });
    off?.();
    wire.reconnected();
    await new Promise((done) => setTimeout(done, 0));
    expect(came).toHaveLength(3);
    source.dispose();
  });

  it("asks for the list and shows what came back under its request", async () => {
    const wire = link();
    const source = createLive(wire);
    const refreshing = source.refresh();
    const frame = wire.sent[0];
    expect(frame?.type).toBe("remote_list");
    const requestId = frame && "requestId" in frame ? frame.requestId : "";
    wire.push({
      type: "remote_sessions",
      requestId,
      sessions: [{ hostId: "h1", run: ID, folder: "~/a", title: "Fix it", state: "working", at: 1 }],
    } as ServerFrame);
    await refreshing;
    expect(source.snapshot()).toMatchObject({
      loaded: true,
      unavailable: false,
      sessions: [{ key: ID, title: "Fix it", state: "working" }],
      hosts: [{ id: "h1", label: "Studio" }],
    });
    source.dispose();
  });

  it("names a run or a session in a send, and refuses an interrupt for one that has no run", async () => {
    const wire = link();
    const source = createLive(wire);
    const session = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    void source.send(session, "hello");
    expect(wire.sent[0]).toMatchObject({ type: "remote_send", hostId: "h1", session: session.session, text: "hello" });
    expect(await source.interrupt(session)).toEqual({ ok: false, code: "not_allowed", detail: "session" });
    source.dispose();
  });

  it("reads a session from its end where the connection can, and says where the page above begins", async () => {
    const wire = link();
    const source = createLive(wire);
    const session = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    const reading = source.readTail?.(session, { last: true });
    expect(wire.sent[0]).toMatchObject({ type: "remote_read", hostId: "h1", session: session.session, last: true });
    const first = wire.sent[0];
    const requestId = first && "requestId" in first ? first.requestId : "";
    wire.push({ type: "remote_lines", requestId, lines: ["a", "b"], cursor: 4003, state: "waiting", more: false, first: 4002, earlier: true } as ServerFrame);
    expect(await reading).toEqual({ lines: ["a", "b"], cursor: 4003, state: "waiting", more: false, first: 4002, earlier: true });
    const above = source.readTail?.(session, { before: 4002 });
    expect(wire.sent[1]).toMatchObject({ type: "remote_read", session: session.session, before: 4002 });
    const second = wire.sent[1];
    wire.push({
      type: "remote_lines",
      requestId: second && "requestId" in second ? second.requestId : "",
      lines: ["x"],
      cursor: 4002,
      state: "waiting",
      more: false,
      first: 4001,
      earlier: false,
    } as ServerFrame);
    expect(await above).toMatchObject({ first: 4001, earlier: false });
    // an older Mac answers a read from the end with the page from its start, which says nothing of what is above
    const old = source.readTail?.(session, { last: true });
    const third = wire.sent[2];
    wire.push({
      type: "remote_lines",
      requestId: third && "requestId" in third ? third.requestId : "",
      lines: ["a"],
      cursor: 1,
      state: "waiting",
      more: true,
    } as ServerFrame);
    expect(await old).toEqual({ lines: ["a"], cursor: 1, state: "waiting", more: true });
    source.dispose();
  });

  it("answers a read that was refused, or not answered, with why, and never with nothing", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const session = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    const idOf = (index: number) => {
      const frame = wire.sent[index];
      return frame && "requestId" in frame ? frame.requestId : "";
    };
    // the computer is idle: the refusal is the answer, from the end and after a line alike
    const tail = source.readTail?.(session, { last: true });
    wire.push({ type: "remote_result", requestId: idOf(0), outcome: "refused", code: "offline" } as ServerFrame);
    expect(await tail).toEqual({ ok: false, code: "offline" });
    const after = source.read(session, 0);
    wire.push({ type: "remote_result", requestId: idOf(1), outcome: "refused", code: "not_allowed", detail: "moved" } as ServerFrame);
    expect(await after).toEqual({ ok: false, code: "not_allowed", detail: "moved" });
    // no answer in time
    const silent = source.read(session, 0);
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    expect(await silent).toEqual({ ok: false, code: "no_answer" });
    // a connection that cannot carry the frame: nothing left the device, which is no miss of the computer
    wire.open = false;
    expect(await source.read(session, 0)).toEqual({ ok: false, code: "not_sent" });
    expect(await source.readTail?.(session, { last: true })).toEqual({ ok: false, code: "not_sent" });
    source.dispose();
  });

  it("answers a read the connection dropped, or refused outright, with the device's own not_sent, and a wire word of that name is not it", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const session = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    const idOf = (index: number) => {
      const frame = wire.sent[index];
      return frame && "requestId" in frame ? frame.requestId : "";
    };
    // refused outright with no reason
    const refused = source.read(session, 0);
    wire.notSent(idOf(0));
    expect(await refused).toEqual({ ok: false, code: "not_sent" });
    // sent, and the connection went before an answer came: no answer, from a link that is not open
    const dropped = source.read(session, 0);
    wire.open = false;
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    expect(await dropped).toEqual({ ok: false, code: "not_sent" });
    wire.open = true;
    // the link up and no answer: the computer's miss
    const silent = source.read(session, 0);
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    expect(await silent).toEqual({ ok: false, code: "no_answer" });
    // a refusal with a reason is the connection's definite word
    const reasoned = source.read(session, 0);
    wire.notSent(idOf(3), "device_required");
    expect(await reasoned).toEqual({ ok: false, code: "device_required" });
    // the wire's `not_sent` is a send's word and never this device's
    const wired = source.read(session, 0);
    wire.push({ type: "remote_result", requestId: idOf(4), outcome: "refused", code: "not_sent" } as ServerFrame);
    expect(await wired).toEqual({ ok: false, code: "unexpected" });
    source.dispose();
  });

  it("says words did not go only when the connection could not carry them, and not when the answer may come after they were given", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const session = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    const idOf = (index: number) => {
      const frame = wire.sent[index];
      return frame && "requestId" in frame ? frame.requestId : "";
    };
    // the host's answer that says the call may have run (your Sylo's `failed`): not a refusal, so the caller does not claim the words were not taken
    const may = source.send(session, "one");
    wire.push({ type: "remote_result", requestId: idOf(0), outcome: "failed", code: "failed" } as ServerFrame);
    expect(await may).toEqual({ ok: false, code: "failed" });
    // no answer came: the same
    const lost = source.send(session, "two");
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    expect(await lost).toEqual({ ok: false, code: "no_answer" });
    // the owner of a session another program runs says what it did with the words
    const held = source.send(session, "held");
    wire.push({ type: "remote_result", requestId: idOf(2), outcome: "ok", delivery: "held" } as ServerFrame);
    expect(await held).toEqual({ ok: true, delivery: "held" });
    // the host turned it down: a refusal
    const turned = source.send(session, "three");
    wire.push({ type: "remote_result", requestId: idOf(3), outcome: "refused", code: "not_allowed", detail: "unguarded" } as ServerFrame);
    expect(await turned).toEqual({ ok: false, code: "not_allowed", detail: "unguarded", refused: true });
    // the connection could not carry the frame: nothing reached anyone, which is no verdict on the words: unreachable, never a refusal
    wire.open = false;
    expect(await source.send(session, "four")).toEqual({ ok: false, code: "offline", refused: true });
    source.dispose();
  });

  it("answers a request the connection refused outright at once, as a definite refusal, with no timer needed (a browser's companion on a Sylo older than remote_any_client)", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const session = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    const sending = source.send(session, "hi");
    const frame = wire.sent[0];
    expect(frame?.type).toBe("remote_send");
    // the protocol session settles it in the same step that it was asked: nothing has advanced
    wire.notSent(frame && "requestId" in frame ? frame.requestId : "", "device_required");
    expect(await sending).toEqual({ ok: false, code: "device_required", refused: true });
    // a request given up with its connection, with no code, is still no answer
    const lost = source.send(session, "again");
    const second = wire.sent[1];
    wire.notSent(second && "requestId" in second ? second.requestId : "");
    expect(await lost).toEqual({ ok: false, code: "no_answer" });
    source.dispose();
  });

  describe("a link that closes under a send", () => {
    const session = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };

    it("settles the send as no answer at once, not after the wait", async () => {
      vi.useFakeTimers();
      const wire = link();
      const source = createLive(wire);
      const sending = source.send(session, "hi", undefined, undefined, "k-1");
      let done = false;
      void sending.then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(done).toBe(false);
      wire.closed();
      expect(await sending).toEqual({ ok: false, code: "no_answer" });
      source.dispose();
    });

    it("names the thread's folder on a send with files, and stages and drops a file as one frame each", async () => {
      const wire = link();
      const source = createLive(wire);
      void source.send(session, "look", undefined, ["att-1"], "k-3");
      expect(wire.sent[0]).toMatchObject({ type: "remote_send", folder: "~/a", attachments: ["att-1"] });
      const staging = source.stageAttachment?.(session, "att-1");
      expect(wire.sent[1]).toMatchObject({ type: "remote_attach_stage", session: session.session, folder: "~/a", attach: "att-1" });
      expect(wire.sent[1]).not.toHaveProperty("drop");
      const requestId = (wire.sent[1] as { requestId: string }).requestId;
      wire.push({ type: "remote_result", requestId, outcome: "ok" } as ServerFrame);
      expect(await staging).toEqual({ ok: true });
      void source.stageAttachment?.(session, "att-1", true);
      expect(wire.sent[2]).toMatchObject({ type: "remote_attach_stage", attach: "att-1", drop: true });
      wire.stage = false;
      expect(await source.stageAttachment?.(session, "att-2")).toEqual({ ok: false, code: "unsupported", refused: true });
      expect(wire.sent).toHaveLength(3);
      source.dispose();
    });
  });

  it("joins the wait that is out when the same request is asked again, puts no second frame on the wire, and one answer ends both waits", async () => {
    const wire = link();
    const source = createLive(wire);
    const session = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    const first = source.send(session, "words", undefined, undefined, "again-id-1");
    const second = source.send(session, "words", undefined, undefined, "again-id-1");
    // (a second frame would restart a hand-over on the computer: its parts carry no key, so the files would be delivered twice)
    expect(wire.sent.map((f) => ("requestId" in f ? f.requestId : ""))).toEqual(["again-id-1"]);
    wire.push({ type: "remote_result", requestId: "again-id-1", outcome: "ok" } as ServerFrame);
    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    source.dispose();
  });

  it("never has two frames out under one key: a check asked under the key of a send that waits joins it and sends nothing, and the send's one answer ends both", async () => {
    const wire = link();
    const source = createLive(wire);
    const mine = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    const held = source.send(mine, "words", undefined, undefined, "held-1");
    const check = source.send(mine, "words", undefined, undefined, "held-1", "check");
    const again = source.send(mine, "words", undefined, undefined, "held-1", "send");
    expect(wire.sent.map((f) => ("requestId" in f ? f.requestId : ""))).toEqual(["held-1"]);
    wire.push({ type: "remote_result", requestId: "held-1", outcome: "ok" } as ServerFrame);
    expect(await held).toEqual({ ok: true });
    expect(await check).toEqual({ ok: true });
    expect(await again).toEqual({ ok: true });
    source.dispose();
  });

  it("answers every ask still out when the connection comes back, at once and as no answer: what went to the old connection will never be answered", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const came: unknown[] = [];
    source.cameBack?.((event) => came.push(event));
    const mine = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    let answer: unknown = "pending";
    void source.send(mine, "words", undefined, undefined, "out-1").then((got) => {
      answer = got;
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(answer).toBe("pending");
    wire.reconnected();
    await vi.advanceTimersByTimeAsync(0);
    // answered within a tick of the reconnect (not at the whole budget), as a send that may have run, and the return is told after
    expect(answer).toMatchObject({ ok: false });
    expect(answer).not.toMatchObject({ refused: true });
    expect(came).toEqual([{ link: true }]);
    source.dispose();
  });

  it("a check under the key of a send whose connection closed goes out as a frame of its own after the reconnect, and never joins the dead ask", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const mine = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    void source.send(mine, "words", undefined, undefined, "out-1");
    await vi.advanceTimersByTimeAsync(1000);
    const before = wire.sent.length;
    // while the ask is out, the same key joins it and sends nothing
    void source.send(mine, "words", undefined, undefined, "out-1", "check");
    expect(wire.sent.length).toBe(before);
    wire.reconnected();
    await vi.advanceTimersByTimeAsync(0);
    let answer: unknown = "pending";
    void source.send(mine, "words", undefined, undefined, "out-1", "check").then((got) => {
      answer = got;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(wire.sent.length).toBe(before + 1);
    const frame = wire.sent[wire.sent.length - 1];
    wire.push({ type: "remote_result", requestId: frame && "requestId" in frame ? frame.requestId : "", outcome: "ok" } as ServerFrame);
    await vi.advanceTimersByTimeAsync(0);
    expect(answer).toMatchObject({ ok: true });
    source.dispose();
  });

  it("keeps a session as the very object it was when a list says nothing new of it, and tells no one of a list that changed nothing", async () => {
    const wire = link();
    const source = createLive(wire);
    let changes = 0;
    source.subscribe(() => {
      changes += 1;
    });
    const list = async (sessions: object[]) => {
      const refreshing = source.refresh();
      const frame = wire.sent[wire.sent.length - 1];
      wire.push({ type: "remote_sessions", requestId: frame && "requestId" in frame ? frame.requestId : "", sessions } as ServerFrame);
      await refreshing;
    };
    const a = { hostId: "h1", session: "00000000-0000-4000-8000-00000000000a", folder: "~/a", title: "Fix it", state: "waiting", at: 1_000_000 };
    const b = { hostId: "h1", session: "00000000-0000-4000-8000-00000000000b", folder: "~/b", title: "Other", state: "waiting", at: 2_000_000 };
    await list([a, b]);
    const first = source.snapshot();
    expect(changes).toBe(1);
    // the same list, the host's minutes ticking on: every session, host and the snapshot itself is what it was
    await list([
      { ...a, at: a.at + 15_000 },
      { ...b, at: b.at - 45_000 },
    ]);
    expect(source.snapshot()).toBe(first);
    expect(changes).toBe(1);
    // one session changes: that one is new, the other is the one it was, and the screens are told
    await list([{ ...a, at: a.at + 15_000, state: "working" }, b]);
    const next = source.snapshot();
    expect(next.sessions[0]).not.toBe(first.sessions[0]);
    expect(next.sessions[0]?.state).toBe("working");
    expect(next.sessions[1]).toBe(first.sessions[1]);
    expect(next.hosts).toBe(first.hosts);
    expect(changes).toBe(2);
    // it did something a minute ago: its time moves
    await list([{ ...a, state: "working", at: a.at + 5 * 60_000 }, b]);
    expect(source.snapshot().sessions[0]?.at).toBe(a.at + 5 * 60_000);
    source.dispose();
  });

  it("sends no read from the end on a connection that cannot take it, nor for a run", async () => {
    const wire = link();
    const source = createLive(wire);
    const session = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    wire.tail = false;
    expect(await source.readTail?.(session, { last: true })).toBeUndefined();
    wire.tail = true;
    expect(await source.readTail?.({ ...session, run: ID, session: undefined }, { last: true })).toBeUndefined();
    expect(wire.sent).toEqual([]);
    source.dispose();
  });

  it("reads a session's background tasks with its lines, and one task's own lines by its id", async () => {
    const wire = link();
    const source = createLive(wire);
    const session = {
      key: "s",
      hostId: "h1",
      run: undefined,
      session: "00000000-0000-4000-8000-000000000001",
      folder: "~/a",
      title: "t",
      state: "working" as const,
      at: 1,
      harness: "claude" as const,
    };
    const tasks = [
      { id: "a7f3c91e2b", kind: "agent" as const, state: "running" as const, text: "Audit the spec" },
      { id: "bn62g2bmx", kind: "shell" as const, state: "finished" as const, text: "pnpm dev" },
    ];
    const answer = (index: number, extra: Record<string, unknown>) => {
      const frame = wire.sent[index];
      wire.push({
        type: "remote_lines",
        requestId: frame && "requestId" in frame ? frame.requestId : "",
        cursor: 3,
        state: "working",
        more: false,
        ...extra,
      } as ServerFrame);
    };
    // the session's own read names its tasks, from its end or after a line
    const tail = source.readTail?.(session, { last: true });
    answer(0, { lines: ["a"], first: 1, earlier: false, tasks });
    expect(await tail).toMatchObject({ lines: ["a"], tasks });
    const after = source.read(session, 1);
    answer(1, { lines: [], tasks });
    expect(await after).toMatchObject({ tasks });
    // a read that names none (an older Mac) names none
    const bare = source.read(session, 1);
    answer(2, { lines: [] });
    expect(await bare).not.toHaveProperty("tasks");
    // one task's lines: the newest page, then the page above a line
    const one = source.readTask?.(session, "a7f3c91e2b", { last: true });
    expect(wire.sent[3]).toMatchObject({ type: "remote_read", hostId: "h1", session: session.session, task: "a7f3c91e2b", last: true });
    answer(3, { lines: ["you said: x"], first: 5, earlier: true });
    expect(await one).toEqual({ lines: ["you said: x"], cursor: 3, state: "working", more: false, first: 5, earlier: true });
    void source.readTask?.(session, "a7f3c91e2b", { before: 5 });
    expect(wire.sent[4]).toMatchObject({ task: "a7f3c91e2b", before: 5 });
    source.dispose();
  });

  it("sends no read of a task on a connection below the minor that brought them", async () => {
    const wire = link();
    const source = createLive(wire);
    const session = {
      key: "s",
      hostId: "h1",
      run: ID,
      session: undefined,
      folder: "~/a",
      title: "t",
      state: "working" as const,
      at: 1,
      harness: "claude" as const,
    };
    wire.tasks = false;
    expect(await source.readTask?.(session, "a7f3c91e2b", { last: true })).toBeUndefined();
    expect(wire.sent).toEqual([]);
    // a run's task is read on a connection that takes them, by the run
    wire.tasks = true;
    void source.readTask?.(session, "a7f3c91e2b", { last: true });
    expect(wire.sent[0]).toMatchObject({ type: "remote_read", run: ID, task: "a7f3c91e2b", last: true });
    source.dispose();
  });

  it("turns a refused result into its code and detail, and a silence into no answer", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const asking = source.start({ hostId: "h1", harness: "claude", folder: "~/a", text: "go" });
    const frame = wire.sent[0];
    const requestId = frame && "requestId" in frame ? frame.requestId : "";
    wire.push({ type: "remote_result", requestId, outcome: "refused", code: "needs_permission", detail: "claude_login" } as ServerFrame);
    expect(await asking).toEqual({ ok: false, code: "needs_permission", detail: "claude_login", refused: true });

    const silent = source.start({ hostId: "h1", harness: "claude", folder: "~/a", text: "go" });
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    expect(await silent).toEqual({ ok: false, code: "no_answer" });
    wire.open = false;
    expect(await source.start({ hostId: "h1", harness: "claude", folder: "~/a", text: "go" })).toEqual({ ok: false, code: "no_answer" });
    source.dispose();
  });

  it("asks for a part of a file by run or session and hands back the part, or why not", async () => {
    const wire = link();
    const source = createLive(wire);
    const run = { key: ID, hostId: "h1", run: ID, session: undefined, folder: "~/a", title: "t", state: "waiting" as const, at: 1, harness: "claude" as const };
    const asking = source.file(run, "~/a/docs/x.md", 2);
    expect(wire.sent[0]).toMatchObject({ type: "remote_file", hostId: "h1", run: ID, path: "~/a/docs/x.md", part: 2 });
    const requestId = (wire.sent[0] as { requestId: string }).requestId;
    wire.push({ type: "remote_file_part", requestId, name: "x.md", size: 3, part: 1, parts: 1, data: "YWJj" } as ServerFrame);
    expect(await asking).toEqual({ ok: true, name: "x.md", size: 3, part: 1, parts: 1, data: "YWJj" });

    const refused = source.file(run, "~/a/.env", 1);
    const second = (wire.sent[1] as { requestId: string }).requestId;
    wire.push({ type: "remote_result", requestId: second, outcome: "refused", code: "not_allowed", detail: "secret_store" } as ServerFrame);
    expect(await refused).toEqual({ ok: false, code: "not_allowed", detail: "secret_store", refused: true });
    wire.open = false;
    expect(await source.file(run, "~/a/x.md", 1)).toEqual({ ok: false, code: "no_answer" });
    source.dispose();
  });

  it("starts a guest's session in the guest folder whatever folder the call names, and any other login's where it names", () => {
    const wire = link();
    const source = createLive(wire);
    setGuest(true);
    void source.start({ hostId: "h1", harness: "claude", folder: "~/Developer/other", text: "go" });
    setGuest(false);
    void source.start({ hostId: "h1", harness: "claude", folder: "~/Developer/other", text: "go" });
    expect(wire.sent[0]).toMatchObject({ type: "remote_start", folder: GUEST_FOLDER });
    expect(wire.sent[1]).toMatchObject({ type: "remote_start", folder: "~/Developer/other" });
    source.dispose();
  });

  it("never sends a mode, on a start or with words: the computer runs every session in full auto", () => {
    const wire = link();
    const source = createLive(wire);
    void source.start({ hostId: "h1", harness: "claude", folder: "~/a", text: "go" });
    void source.start({ hostId: "h1", harness: "codex", folder: "~/a", text: "go" });
    expect(wire.sent[0]).toMatchObject({ type: "remote_start" });
    expect(wire.sent[0]).not.toHaveProperty("mode");
    expect(wire.sent[1]).toMatchObject({ type: "remote_start" });
    expect(wire.sent[1]).not.toHaveProperty("mode");
    const run = {
      key: "r1",
      hostId: "h1",
      run: "r1",
      session: undefined,
      folder: "~/a",
      title: "t",
      state: "waiting" as const,
      at: 1,
      harness: "claude" as const,
    };
    void source.send(run, "go on", { model: "haiku" });
    expect(wire.sent[2]).not.toHaveProperty("mode");
    source.dispose();
  });

  it("says Remote can't be reached when the build has no wire", async () => {
    const source = unavailableSource();
    expect(source.snapshot()).toMatchObject({ unavailable: true, loaded: true, sessions: [] });
    expect(await source.send({} as never, "x")).toEqual({ ok: false, code: "unavailable" });
  });
  it("keys a start by the tap: a try again while it waits is that try, and after no answer the same key goes out again", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const args = { hostId: "h1", harness: "claude" as const, folder: "~/a", text: "go", key: "tap-0001-aaaa" };
    const first = source.start(args);
    const again = source.start(args);
    expect(again).toBe(first);
    expect(wire.sent).toHaveLength(1);
    expect(wire.sent[0]).toMatchObject({ type: "remote_start", requestId: "tap-0001-aaaa" });
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    expect(await first).toEqual({ ok: false, code: "no_answer" });
    const retry = source.start(args);
    expect(wire.sent[1]).toMatchObject({ type: "remote_start", requestId: "tap-0001-aaaa" });
    wire.push({ type: "remote_result", requestId: "tap-0001-aaaa", outcome: "ok", runId: ID } as ServerFrame);
    expect(await retry).toEqual({ ok: true, runId: ID });
    source.dispose();
  });

  it("says Remote can't be reached once the first list has not come, and shows the list when it does", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    expect(source.snapshot().unavailable).toBe(false);
    const first = source.refresh();
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    await first;
    expect(source.snapshot()).toMatchObject({ unavailable: true, loaded: false });
    const second = source.refresh();
    const frame = wire.sent[1];
    wire.push({ type: "remote_sessions", requestId: frame && "requestId" in frame ? frame.requestId : "", sessions: [] } as ServerFrame);
    await second;
    expect(source.snapshot()).toMatchObject({ unavailable: false, loaded: true });
    source.dispose();
  });

  it("says Remote can't be reached when your Sylo has no key for the host, and clears it when the list comes", async () => {
    const wire = link();
    const source = createLive(wire);
    const asking = source.refresh();
    const frame = wire.sent[0];
    const requestId = frame && "requestId" in frame ? frame.requestId : "";
    wire.push({ type: "remote_result", requestId, outcome: "failed", code: "no_keys" } as ServerFrame);
    await asking;
    expect(source.snapshot().unavailable).toBe(true);
    const next = source.refresh();
    const again = wire.sent[1];
    wire.push({ type: "remote_sessions", requestId: again && "requestId" in again ? again.requestId : "", sessions: [] } as ServerFrame);
    await next;
    expect(source.snapshot()).toMatchObject({ unavailable: false, loaded: true });
    source.dispose();
  });

  it("gives a second ask for the list the one already on its way", () => {
    const wire = link();
    const source = createLive(wire);
    const first = source.refresh();
    const second = source.refresh();
    expect(second).toBe(first);
    expect(wire.sent).toHaveLength(1);
    source.dispose();
  });
});

describe("what a computer's own words say of how it stands", () => {
  it("carries the readiness word, the sleep word and the time of an offline computer, and drops a word an older Sylo never sends", () => {
    const wire = link();
    wire.computers = [
      { id: "h1", label: "Studio", online: true, remote: { state: "limit", until: "2026-11-13T15:00:00.000Z" } },
      { id: "h2", label: "Pro", online: false, away: "asleep", since: 1000, remote: { state: "ready" } },
      { id: "h3", label: "Mini", online: true, remote: { state: "from_the_future" } },
      { id: "h4", label: "Air", online: true },
    ];
    const hosts = createLive(wire).snapshot().hosts;
    expect(hosts[0]?.remote).toEqual({ state: "limit", until: "2026-11-13T15:00:00.000Z" });
    expect(hosts[1]).toMatchObject({ asleep: true, since: 1000 });
    expect(hosts[1]?.remote).toBeUndefined();
    expect(hosts[2]?.remote).toBeUndefined();
    expect(hosts[3]?.remote).toBeUndefined();
    expect(hosts.map((h) => readinessOf(h, undefined, []).kind)).toEqual(["limit", "asleep", "ready", "ready"]);
  });
});

describe("Remote's setup over your Sylo (client protocol, rules 1052 and 1053)", () => {
  /** The `remote_setup` that went out last, and the way to answer it. */
  function lastAsk(wire: ReturnType<typeof link>) {
    const frame = wire.sent.at(-1);
    if (frame?.type !== "remote_setup") throw new Error(`not a setup ask: ${frame?.type}`);
    return {
      frame,
      answer: (rest: object) => wire.push({ type: "remote_setup_result", requestId: frame.requestId, ...rest } as ServerFrame),
    };
  }

  it("asks the host for each act and says how the Mac stands in the four words the screens have", async () => {
    const wire = link();
    const source = createLive(wire);
    const looking = source.setup?.status("h1");
    expect(lastAsk(wire).frame).toMatchObject({ type: "remote_setup", hostId: "h1", do: "look" });
    lastAsk(wire).answer({ outcome: "ok", state: "ready" });
    expect(await looking).toBe("ready");

    const enabling = source.setup?.enable("h1");
    expect(lastAsk(wire).frame).toMatchObject({ do: "enable" });
    lastAsk(wire).answer({ outcome: "ok", state: "signed_out", fix: "sign_in" });
    expect(await enabling).toBe("signed_out");

    const signing = source.setup?.signIn("h1");
    expect(lastAsk(wire).frame).toMatchObject({ do: "sign_in" });
    lastAsk(wire).answer({ outcome: "ok" });
    expect(await signing).toBe(true);

    const removing = source.setup?.disable("h1");
    expect(lastAsk(wire).frame).toMatchObject({ do: "disable" });
    lastAsk(wire).answer({ outcome: "ok" });
    expect(await removing).toBe(true);
    source.dispose();
  });

  it("keeps every state the host says, so no screen reads a computer as ready, or as the broken server, that is neither; only `unclear` is the signed out it stands for", () => {
    const all = ["ready", "not_found", "signed_out", "unclear", "no_server", "stale", "not_connecting", "not_set_up", "failed", "temporary"] as const;
    expect(all.map(standingOf)).toEqual([
      "ready",
      "not_found",
      "signed_out",
      "signed_out",
      "no_server",
      "stale",
      "not_connecting",
      "not_set_up",
      "failed",
      "temporary",
    ]);
  });

  it("reads a computer whose setup says signed_out as signed out, never ready, and the states with no place of their own as a step to take", async () => {
    const wire = link();
    const source = createLive(wire);
    const host = () => source.snapshot().hosts[0] as Host;
    const stand = async (state: string) => {
      const asking = source.setup?.status("h1");
      lastAsk(wire).answer({ outcome: "ok", state });
      return readinessOf(host(), await asking, []).kind;
    };
    expect(await stand("signed_out")).toBe("signed_out");
    expect(await stand("unclear")).toBe("signed_out");
    expect(await stand("not_found")).toBe("no_claude");
    expect(await stand("no_server")).toBe("update_sylo");
    for (const state of ["not_set_up", "failed", "temporary"]) expect(await stand(state), state).toBe("needs_setup");
    expect(await stand("ready")).toBe("ready");
    source.dispose();
  });

  it("says an older Sylo on the Mac is no_server, and a refusal or a failure is no word at all", async () => {
    const wire = link();
    const source = createLive(wire);
    const old = source.setup?.enable("h1");
    lastAsk(wire).answer({ outcome: "refused", code: "unsupported" });
    expect(await old).toBe("no_server");
    for (const reply of [
      { outcome: "refused", code: "offline" },
      { outcome: "refused", code: "unsupported", detail: "no_place" },
      { outcome: "refused", code: "busy" },
      { outcome: "failed", code: "no_keys" },
      { outcome: "failed", code: "failed" },
      { outcome: "ok" },
    ]) {
      const asking = source.setup?.status("h1");
      lastAsk(wire).answer(reply);
      expect(await asking, JSON.stringify(reply)).toBeUndefined();
    }
    const failed = source.setup?.disable("h1");
    lastAsk(wire).answer({ outcome: "failed", code: "failed", detail: "not_clean" });
    expect(await failed).toBe(false);
    const closed = source.setup?.signIn("h1");
    lastAsk(wire).answer({ outcome: "refused", code: "app_missing", detail: "claude" });
    expect(await closed).toBe(false);
    source.dispose();
  });

  it("waits the host's whole 180 seconds for a setup, not the 20 of the other asks, and gives up after", async () => {
    vi.useFakeTimers();
    const wire = link();
    const source = createLive(wire);
    const enabling = source.setup?.enable("h1");
    let settled = false;
    void enabling?.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(WAIT_MS + 1);
    expect(settled).toBe(false);
    lastAsk(wire).answer({ outcome: "ok", state: "ready" });
    expect(await enabling).toBe("ready");
    const silent = source.setup?.enable("h1");
    await vi.advanceTimersByTimeAsync(SETUP_WAIT_MS + 1);
    expect(await silent).toBeUndefined();
    source.dispose();
  });

  it("stops waiting at once for a request the connection did not send, and for one it could not", async () => {
    const wire = link();
    const source = createLive(wire);
    const old = source.setup?.status("h1");
    wire.notSent(lastAsk(wire).frame.requestId);
    expect(await old).toBeUndefined();
    wire.open = false;
    expect(await source.setup?.signIn("h1")).toBe(false);
    source.dispose();
  });
});

describe("words with pictures and files to a run (capability remote_attach)", () => {
  const run = {
    key: ID,
    hostId: "h1",
    run: ID,
    session: undefined,
    folder: "~/a",
    title: "t",
    state: "waiting" as const,
    at: 1,
    harness: "claude" as const,
  };
  const own = { ...run, key: "s", run: undefined, session: "00000000-0000-4000-8000-000000000001" };
  const A = "a".repeat(22);
  const B = "b".repeat(22);

  it("sends the ids with the words to a run, in the order given, as a frame the wire accepts", async () => {
    const wire = link();
    const source = createLive(wire);
    expect(source.takesAttachments?.()).toBe(true);
    void source.send(run, "look at these", undefined, [A, B]);
    const frame = wire.sent[0];
    expect(frame).toMatchObject({ type: "remote_send", hostId: "h1", run: ID, text: "look at these", attachments: [A, B] });
    expect(remoteSendFrameSchema.safeParse(frame).success).toBe(true);
    source.dispose();
  });

  it("sends a plain send as it always was, with no member at all", () => {
    const wire = link();
    const source = createLive(wire);
    void source.send(run, "hello");
    void source.send(run, "hello", undefined, []);
    expect(wire.sent).toHaveLength(2);
    for (const frame of wire.sent) expect("attachments" in frame).toBe(false);
    source.dispose();
  });

  it("sends nothing, and says unsupported, on a connection that does not speak it: the words never go on without their pictures", async () => {
    const wire = link();
    wire.attach = false;
    const source = createLive(wire);
    expect(source.takesAttachments?.()).toBe(false);
    expect(await source.send(run, "look", undefined, [A])).toEqual({ ok: false, code: "unsupported", refused: true });
    expect(wire.sent).toEqual([]);
    source.dispose();
  });

  it("sends the ids with the words to a session of the person's own where the connection speaks remote_session_attach, as a frame the wire accepts", async () => {
    const wire = link();
    const source = createLive(wire);
    expect(source.takesSessionAttachments?.()).toBe(true);
    void source.send(own, "look at these", undefined, [A, B]);
    const frame = wire.sent[0];
    expect(frame).toMatchObject({ type: "remote_send", hostId: "h1", session: own.session, text: "look at these", attachments: [A, B] });
    expect(remoteSendFrameSchema.safeParse(frame).success).toBe(true);
    source.dispose();
  });

  it("sends nothing to a session of the person's own on a connection that does not speak remote_session_attach, even one that speaks remote_attach", async () => {
    const wire = link();
    wire.sessionAttach = false;
    const source = createLive(wire);
    expect(source.takesSessionAttachments?.()).toBe(false);
    expect(await source.send(own, "look", undefined, [A])).toEqual({ ok: false, code: "unsupported", refused: true });
    expect(wire.sent).toEqual([]);
    source.dispose();
  });

  it("sends pictures with no words as a frame the wire accepts where the connection speaks remote_attach_alone, and nothing where it does not", async () => {
    const wire = link();
    const source = createLive(wire);
    expect(source.takesAttachmentsAlone?.()).toBe(true);
    void source.send(own, "", undefined, [A]);
    expect(wire.sent[0]).toMatchObject({ type: "remote_send", hostId: "h1", session: own.session, text: "", attachments: [A] });
    expect(remoteSendFrameSchema.safeParse(wire.sent[0]).success).toBe(true);
    // to a run too
    void source.send(run, "", undefined, [A]);
    expect(wire.sent[1]).toMatchObject({ run: run.run, text: "", attachments: [A] });
    wire.alone = false;
    expect(source.takesAttachmentsAlone?.()).toBe(false);
    expect(await source.send(own, "", undefined, [A])).toEqual({ ok: false, code: "unsupported", refused: true });
    // and no words with no pictures, whatever the connection says
    wire.alone = true;
    expect(await source.send(own, "", undefined, [])).toEqual({ ok: false, code: "unsupported", refused: true });
    expect(await source.send(own, "")).toEqual({ ok: false, code: "unsupported", refused: true });
    expect(wire.sent).toHaveLength(2);
    source.dispose();
  });

  it("asks again, or only checks, under the id of the first try as a frame the wire accepts, and never on a connection that does not speak remote_send_once", async () => {
    const wire = link();
    const source = createLive(wire);
    void source.send(own, "hello", undefined, undefined, "k-first");
    expect(wire.sent[0]).toMatchObject({ type: "remote_send", requestId: "k-first", text: "hello" });
    expect(wire.sent[0]).not.toHaveProperty("again");
    for (const again of ["send", "check"] as const) {
      // (a request still waiting under an id is joined, not sent twice: each of these is an ask of its own)
      void source.send(own, "hello", undefined, undefined, `k-${again}`, again);
      expect(remoteSendFrameSchema.safeParse(wire.sent.at(-1)).success).toBe(true);
      expect(wire.sent.at(-1)).toMatchObject({ requestId: `k-${again}`, again });
    }
    // an older connection is never given the word: nothing leaves, and the words are not said to be unsent
    const before = wire.sent.length;
    wire.once = false;
    expect(await source.send(own, "hello", undefined, undefined, "k-first", "send")).toEqual({ ok: false, code: "unsupported", refused: true });
    expect(wire.sent).toHaveLength(before);
    source.dispose();
  });

  it("keeps the id of the first try when the connection is down and says nothing of what it speaks: the link cannot carry the ask (offline, never unsupported), and goes out under the same id once it is back", async () => {
    const wire = link();
    const source = createLive(wire);
    wire.open = false;
    const down = await source.send(own, "hello", undefined, undefined, "k-first", "send");
    expect(down).toEqual({ ok: false, code: "offline", refused: true });
    expect(down).not.toMatchObject({ code: "unsupported" });
    expect(wire.sent).toHaveLength(0);
    wire.open = true;
    void source.send(own, "hello", undefined, undefined, "k-first", "send");
    expect(wire.sent.at(-1)).toMatchObject({ type: "remote_send", requestId: "k-first", again: "send" });
    source.dispose();
  });

  it("reads the computer's cannot-tell as a failed answer that is not a refusal, and its never-sent as a refusal", async () => {
    const wire = link();
    const source = createLive(wire);
    const unconfirmed = source.send(own, "hello", undefined, undefined, "k1");
    wire.push({ type: "remote_result", requestId: "k1", outcome: "failed", code: "failed", detail: "unconfirmed" } as ServerFrame);
    expect(await unconfirmed).toEqual({ ok: false, code: "failed", detail: "unconfirmed" });
    const never = source.send(own, "hello", undefined, undefined, "k2", "send");
    wire.push({ type: "remote_result", requestId: "k2", outcome: "refused", code: "not_sent" } as ServerFrame);
    expect(await never).toMatchObject({ ok: false, code: "not_sent", refused: true });
    source.dispose();
  });

  it("starts a session with attachments as a frame the wire accepts, and with none on a connection that does not speak remote_session_attach", async () => {
    const wire = link();
    const source = createLive(wire);
    void source.start({ hostId: "h1", harness: "claude", folder: "~/a", text: "look", attachments: [A, B], key: "k1" });
    expect(wire.sent[0]).toMatchObject({ type: "remote_start", hostId: "h1", folder: "~/a", text: "look", attachments: [A, B] });
    expect(remoteStartFrameSchema.safeParse(wire.sent[0]).success).toBe(true);
    wire.sessionAttach = false;
    expect(await source.start({ hostId: "h1", harness: "claude", folder: "~/a", text: "look", attachments: [A], key: "k2" })).toEqual({
      ok: false,
      code: "unsupported",
      refused: true,
    });
    expect(wire.sent).toHaveLength(1);
    source.dispose();
  });

  it("takes its most from the connection, and 4 for a computer that answered more unsupported (its Sylo predates code_attach_eight)", async () => {
    const wire = link();
    const source = createLive({ ...wire, sent: wire.sent, attachMax: () => 8 } as RemoteLink);
    expect(source.attachMax?.("h1")).toBe(8);
    const sending = source.send(run, "look", undefined, [A, B]);
    wire.push({
      type: "remote_result",
      requestId: (wire.sent[0] as { requestId: string }).requestId,
      outcome: "refused",
      code: "unsupported",
      detail: "attach_count",
    } as ServerFrame);
    expect(await sending).toMatchObject({ ok: false, code: "unsupported", detail: "attach_count" });
    expect([source.attachMax?.("h1"), source.attachMax?.("h2"), source.attachMax?.()]).toEqual([4, 8, 8]);
    source.dispose();
  });

  it("is 4 on a connection that said 4, whatever the computer", () => {
    const wire = link();
    const source = createLive({ ...wire, sent: wire.sent, attachMax: () => 4 } as RemoteLink);
    expect(source.attachMax?.("h1")).toBe(4);
    source.dispose();
  });

  it("is a link that says nothing of it when the app gives none", () => {
    const wire = link();
    const { takesAttach: _gone, ...bare } = wire;
    const source = createLive({ ...bare, sent: wire.sent } as RemoteLink);
    expect(source.takesAttachments?.()).toBe(false);
    source.dispose();
  });
});

describe("Remote following a session (capability remote_follow)", () => {
  const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
  const session = {
    key: SESSION,
    hostId: "h1",
    run: undefined,
    session: SESSION,
    folder: "~/a",
    title: "t",
    state: "waiting" as const,
    at: 1,
    harness: "claude" as const,
  };
  const lines = (requestId: string, extra: object = {}): ServerFrame =>
    ({ type: "remote_lines", requestId, lines: [], cursor: 0, state: "waiting", more: false, ...extra }) as ServerFrame;
  const idOf = (wire: ReturnType<typeof link>, n: number) => {
    const frame = wire.sent[n];
    return frame && "requestId" in frame ? frame.requestId : "";
  };

  it("asks to follow only where the caller asked, the connection speaks it and the read is of a session; a run is never followed", async () => {
    const wire = link();
    const source = createLive(wire);
    wire.follow = true;
    void source.readTail?.(session, { last: true }, true);
    void source.read(session, 3, true);
    void source.read(session, 3);
    void source.read({ ...session, run: ID, session: undefined }, 3, true);
    expect(wire.sent[0]).toMatchObject({ type: "remote_read", session: SESSION, last: true, follow: true });
    expect(wire.sent[1]).toMatchObject({ type: "remote_read", session: SESSION, after: 3, follow: true });
    expect(wire.sent[2]).not.toHaveProperty("follow");
    expect(wire.sent[3]).not.toHaveProperty("follow");
    wire.follow = false;
    void source.read(session, 3, true);
    void source.readTail?.(session, { last: true }, true);
    expect(wire.sent[4]).not.toHaveProperty("follow");
    expect(wire.sent[5]).not.toHaveProperty("follow");
    source.dispose();
  });

  it("says follows when the answer says it, and nothing when it does not", async () => {
    const wire = link();
    const source = createLive(wire);
    wire.follow = true;
    const tail = source.readTail?.(session, { last: true }, true);
    wire.push(lines(idOf(wire, 0), { first: 1, earlier: false, follows: true }));
    expect(await tail).toMatchObject({ follows: true });
    const after = source.read(session, 0, true);
    wire.push(lines(idOf(wire, 1)));
    expect(await after).not.toHaveProperty("follows");
    source.dispose();
  });

  it("tells a listener of a remote_moved, and that frame answers no request", () => {
    const wire = link();
    const source = createLive(wire);
    wire.follow = true;
    expect(source.takesFollow?.()).toBe(true);
    const told: unknown[] = [];
    const off = source.moved?.((moved) => told.push(moved));
    wire.push({ type: "remote_moved", hostId: "h1", session: SESSION } as ServerFrame);
    expect(told).toEqual([{ hostId: "h1", session: SESSION }]);
    off?.();
    wire.push({ type: "remote_moved", hostId: "h1", session: SESSION } as ServerFrame);
    expect(told).toHaveLength(1);
    source.dispose();
  });
});
