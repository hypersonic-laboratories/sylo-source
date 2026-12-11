// Remote's link on the chat connection: the frames it lets out, the hosts it lists, a question before a tool as an ask, and how a decision goes.
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";

import type { ApprovalView, RemoteEvent } from "@/core/chat/store";

import { answerOf, askOf, createCodeLink, DECIDE_WAIT_MS, type RemoteChat } from "./link";

const RUN = "r0123456789abcdef";

function view(extra: Partial<ApprovalView> & { code?: unknown } = {}): ApprovalView {
  const { code, ...rest } = extra;
  return {
    cardId: "card-1",
    expires: 5000,
    words: {
      kind: "code",
      ask: "use a tool",
      account: "",
      rows: [],
      code: code ?? { step: "allow", target: RUN, request: "q".repeat(22), tool: "Bash", input: '{"command":"ls"}' },
    } as never,
    reading: "reading-1",
    answer: { kind: "none" },
    ...rest,
  } as ApprovalView;
}

function chat(approvals: ApprovalView[] = [view()]) {
  const listeners = new Set<() => void>();
  const remote = new Set<(event: RemoteEvent) => void>();
  const self = {
    sent: [] as unknown[],
    approvals,
    hosts: [
      { hostId: "h1", platform: "macos", state: "ready", since: 1, linkedAt: 1, label: "Studio" },
      { hostId: "h2", platform: "chrome", state: "ready", since: 1, linkedAt: 1, label: "Chrome" },
      { hostId: "h3", platform: "macos", state: "offline", since: 1, linkedAt: 1 },
    ],
    open: true,
    approved: [] as string[],
    declined: [] as string[],
    modelsOk: true,
    tasksOk: true,
    attachOk: true,
    remoteAttachLimit: 8,
    sessionAttachOk: true,
    aloneOk: true,
    picturesOk: true,
    onceOk: true,
    get takesRemoteSendOnce() {
      return self.open && self.onceOk;
    },
    get takesRemotePictures() {
      return self.open && self.picturesOk;
    },
    get takesRemoteAttachAlone() {
      return self.open && self.aloneOk;
    },
    get takesRemoteAttach() {
      return self.open && self.attachOk;
    },
    get takesRemoteSessionAttach() {
      return self.open && self.sessionAttachOk;
    },
    get takesRemoteTasks() {
      return self.open && self.tasksOk;
    },
    get takesRemote() {
      return self.open;
    },
    get takesRemoteModels() {
      return self.open && self.modelsOk;
    },
    remoteSend(frame: unknown) {
      if (!self.open) return false;
      self.sent.push(frame);
      return true;
    },
    onRemote(listener: (event: RemoteEvent) => void) {
      remote.add(listener);
      return () => remote.delete(listener);
    },
    connection: 0,
    getSnapshot: () => ({ hosts: self.hosts, approvals: self.approvals, history: { connection: self.connection } }),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    approve: (id: string) => self.approved.push(id),
    decline: (id: string) => self.declined.push(id),
    tell: () => {
      for (const l of listeners) l();
    },
    hear: (event: RemoteEvent) => {
      for (const l of remote) l(event);
    },
  };
  return self as typeof self & RemoteChat;
}

describe("Remote's link", () => {
  it("tells when the connection comes back, once for each welcome after the first, and nothing for the first or for any other change", () => {
    const c = chat();
    const link = createCodeLink(c);
    const back = vi.fn();
    const off = link.onReconnect?.(back);
    // the first welcome is the connection opening
    c.connection = 1;
    c.tell();
    expect(back).not.toHaveBeenCalled();
    // anything else the chat says is not a return
    c.tell();
    expect(back).not.toHaveBeenCalled();
    // the connection dropped and its next welcome came
    c.connection = 2;
    c.tell();
    expect(back).toHaveBeenCalledTimes(1);
    c.tell();
    expect(back).toHaveBeenCalledTimes(1);
    c.connection = 3;
    c.tell();
    expect(back).toHaveBeenCalledTimes(2);
    off?.();
    c.connection = 4;
    c.tell();
    expect(back).toHaveBeenCalledTimes(2);
  });

  it("tells when the connection closes after it had been open, from the chat's own state, and says nothing before it was open or for a chat that does not say", () => {
    const c = chat() as ReturnType<typeof chat> & { isOpen?: boolean; isLinkDown?: true };
    const snap = c.getSnapshot;
    c.getSnapshot = (() => ({
      ...snap(),
      ...(c.isOpen === undefined ? null : { isOpen: c.isOpen }),
      ...(c.isLinkDown ? { isLinkDown: true as const } : null),
    })) as typeof c.getSnapshot;
    const link = createCodeLink(c);
    const closed = vi.fn();
    link.onClose?.(closed);
    c.tell();
    expect(closed).not.toHaveBeenCalled();
    c.isOpen = false;
    c.tell();
    expect(closed).not.toHaveBeenCalled();
    c.isOpen = true;
    c.tell();
    c.isOpen = false;
    c.tell();
    expect(closed).toHaveBeenCalledTimes(1);
    // the phone losing its way while the socket is still open is a close too, once
    c.isOpen = true;
    c.tell();
    c.isLinkDown = true;
    c.tell();
    c.tell();
    expect(closed).toHaveBeenCalledTimes(2);
  });

  it("reads a check or a repeat the connection could not carry as unreachable, and a first try that never left as a refusal", () => {
    const unsent = { ok: false, code: "no_answer", refused: true } as const;
    expect(answerOf(unsent, "check")).toMatchObject({ state: "unreachable" });
    expect(answerOf(unsent, "send")).toMatchObject({ state: "unreachable" });
    expect(answerOf(unsent, undefined)).toMatchObject({ state: "refused" });
  });

  it("lets a file be staged for a session only on a connection that said so", () => {
    const c = chat() as ReturnType<typeof chat> & { takesRemoteAttachStage?: boolean };
    const link = createCodeLink(c);
    const frame = { type: "remote_attach_stage", requestId: "q1", hostId: "h1", session: "00000000-0000-4000-8000-000000000001", folder: "~/a", attach: "a1" };
    expect(link.send(frame as unknown as ClientFrame)).toBe(false);
    c.takesRemoteAttachStage = true;
    expect(link.send(frame as unknown as ClientFrame)).toBe(true);
    expect(c.sent.at(-1)).toMatchObject({ type: "remote_attach_stage" });
  });

  it("lets out only Remote's six frames, and says when the connection can't take them", () => {
    const c = chat();
    const link = createCodeLink(c);
    expect(link.send({ type: "remote_list", requestId: "a" } as ClientFrame)).toBe(true);
    expect(link.send({ type: "send", text: "hi" } as unknown as ClientFrame)).toBe(false);
    expect(link.send({ type: "remote_setup", requestId: "s", hostId: "h1", do: "look" } as ClientFrame)).toBe(true);
    expect(c.sent).toEqual([
      { type: "remote_list", requestId: "a" },
      { type: "remote_setup", requestId: "s", hostId: "h1", do: "look" },
    ]);
    c.open = false;
    expect(link.send({ type: "remote_list", requestId: "b" } as ClientFrame)).toBe(false);
  });

  it("says whether the background tasks of a session can be read, from the connection's minor (rule 844)", () => {
    const c = chat();
    const link = createCodeLink(c);
    expect(link.takesTasks?.()).toBe(true);
    c.tasksOk = false;
    expect(link.takesTasks?.()).toBe(false);
  });

  it("lets out a send with attachments only while the connection says it speaks remote_attach, and a plain send always", () => {
    const c = chat();
    const link = createCodeLink(c);
    const AIDS = "a".repeat(22);
    const withPicture = { type: "remote_send", requestId: "p", hostId: "h1", run: RUN, text: "look", attachments: [AIDS] } as ClientFrame;
    const plain = { type: "remote_send", requestId: "q", hostId: "h1", run: RUN, text: "look" } as ClientFrame;
    expect(link.takesAttach?.()).toBe(true);
    expect(link.send(withPicture)).toBe(true);
    c.attachOk = false;
    expect(link.takesAttach?.()).toBe(false);
    expect(link.send(withPicture)).toBe(false);
    expect(link.send(plain)).toBe(true);
    expect(c.sent).toEqual([withPicture, plain]);
  });

  it("lets out a send to a session, and a start, with attachments only while the connection says it speaks remote_session_attach", () => {
    const c = chat();
    const link = createCodeLink(c);
    const AIDS = "a".repeat(22);
    const toSession = {
      type: "remote_send",
      requestId: "p",
      hostId: "h1",
      session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f",
      text: "look",
      attachments: [AIDS],
    } as ClientFrame;
    const begin = { type: "remote_start", requestId: "s", hostId: "h1", folder: "~/a", text: "look", attachments: [AIDS] } as ClientFrame;
    const plainStart = { type: "remote_start", requestId: "t", hostId: "h1", folder: "~/a", text: "look" } as ClientFrame;
    expect(link.takesSessionAttach?.()).toBe(true);
    expect(link.send(toSession)).toBe(true);
    expect(link.send(begin)).toBe(true);
    c.sessionAttachOk = false;
    expect(link.takesSessionAttach?.()).toBe(false);
    expect(link.send(toSession)).toBe(false);
    expect(link.send(begin)).toBe(false);
    expect(link.send(plainStart)).toBe(true);
    // a run's own capability does not stand for a session's, nor the other way round
    const run = { type: "remote_send", requestId: "r", hostId: "h1", run: RUN, text: "look", attachments: [AIDS] } as ClientFrame;
    expect(link.send(run)).toBe(true);
    c.attachOk = false;
    c.sessionAttachOk = true;
    expect(link.send(run)).toBe(false);
    expect(link.send(toSession)).toBe(true);
  });

  it("lets out a send with no words only while the connection says it speaks remote_attach_alone, and words always", () => {
    const c = chat();
    const link = createCodeLink(c);
    const AIDS = "a".repeat(22);
    const alone = {
      type: "remote_send",
      requestId: "p",
      hostId: "h1",
      session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f",
      text: "",
      attachments: [AIDS],
    } as ClientFrame;
    const words = { ...alone, text: "look" } as ClientFrame;
    expect(link.takesAttachAlone?.()).toBe(true);
    expect(link.send(alone)).toBe(true);
    c.aloneOk = false;
    expect(link.takesAttachAlone?.()).toBe(false);
    expect(link.send(alone)).toBe(false);
    expect(link.send(words)).toBe(true);
    expect(c.sent).toEqual([alone, words]);
  });

  it("lets out an ask again, or a check, only while the connection says it speaks remote_send_once; the words as first sent always", () => {
    const c = chat();
    const link = createCodeLink(c);
    const first = { type: "remote_send", requestId: "p", hostId: "h1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", text: "look" } as ClientFrame;
    const again = { ...first, again: "send" } as ClientFrame;
    const check = { ...first, again: "check" } as ClientFrame;
    expect(link.takesSendOnce?.()).toBe(true);
    expect(link.send(again)).toBe(true);
    expect(link.send(check)).toBe(true);
    c.onceOk = false;
    expect(link.takesSendOnce?.()).toBe(false);
    expect(link.send(again)).toBe(false);
    expect(link.send(check)).toBe(false);
    expect(link.send(first)).toBe(true);
    expect(c.sent).toEqual([again, check, first]);
  });

  it("tells the most one send holds from what the connection said (capability attach_eight)", () => {
    const c = chat();
    const link = createCodeLink(c as unknown as RemoteChat);
    expect(link.attachMax?.()).toBe(8);
    c.remoteAttachLimit = 4;
    expect(link.attachMax?.()).toBe(4);
  });

  it("lets out a request for a file, and hands on the part that answers it", () => {
    const c = chat();
    const link = createCodeLink(c);
    const heard: ServerFrame[] = [];
    link.onFrame((frame) => heard.push(frame));
    const frame = { type: "remote_file", requestId: "a", hostId: "h1", run: RUN, path: "~/a/x.md", part: 1 } as ClientFrame;
    expect(link.send(frame)).toBe(true);
    expect(c.sent).toEqual([frame]);
    const part = { type: "remote_file_part", requestId: "a", name: "x.md", size: 3, part: 1, parts: 1, data: "YWJj" } as ServerFrame;
    c.hear({ kind: "remote", frame: part } as RemoteEvent);
    expect(heard).toEqual([part]);
  });

  it("lets out the ask for a picture of a session's transcript only while the connection speaks remote_transcript_pictures", () => {
    const c = chat();
    const link = createCodeLink(c);
    const frame = {
      type: "remote_picture",
      requestId: "p",
      hostId: "h1",
      session: "00000000-0000-4000-8000-000000000001",
      line: 7,
      n: 1,
      part: 1,
    } as unknown as ClientFrame;
    expect(link.takesPictures?.()).toBe(true);
    expect(link.welcomed?.()).toBe(true);
    expect(link.send(frame)).toBe(true);
    expect(c.sent).toEqual([frame]);
    c.picturesOk = false;
    expect(link.takesPictures?.()).toBe(false);
    expect(link.send(frame)).toBe(false);
    expect(c.sent).toHaveLength(1);
  });

  it("lets out the ask for a computer's models only while the connection is of the minor that has it (rule 1044)", () => {
    const c = chat();
    const link = createCodeLink(c);
    expect(link.send({ type: "remote_models", requestId: "m", hostId: "h1" } as ClientFrame)).toBe(true);
    expect(c.sent).toEqual([{ type: "remote_models", requestId: "m", hostId: "h1" }]);
    c.modelsOk = false;
    expect(link.send({ type: "remote_models", requestId: "n", hostId: "h1" } as ClientFrame)).toBe(false);
    expect(link.send({ type: "remote_list", requestId: "o" } as ClientFrame)).toBe(true);
    expect(c.sent).toHaveLength(2);
  });

  it("hands on the answers to its requests and nothing else", () => {
    const c = chat();
    const heard: ServerFrame[] = [];
    createCodeLink(c).onFrame((frame) => heard.push(frame));
    c.hear({ kind: "remote_not_sent", requestId: "a" });
    c.hear({ kind: "remote", frame: { type: "remote_result", requestId: "a", outcome: "ok" } });
    expect(heard).toEqual([{ type: "remote_result", requestId: "a", outcome: "ok" }]);
  });

  it("tells which request was not sent, so a wait on it ends", () => {
    const c = chat();
    const unsent: string[] = [];
    createCodeLink(c).onNotSent?.((requestId) => unsent.push(requestId));
    c.hear({ kind: "remote", frame: { type: "remote_result", requestId: "a", outcome: "ok" } });
    c.hear({ kind: "remote_not_sent", requestId: "b" });
    expect(unsent).toEqual(["b"]);
  });

  it("passes on the refusal a request was settled with", () => {
    const c = chat();
    const unsent: [string, string | undefined][] = [];
    const link = createCodeLink(c);
    link.onNotSent?.((requestId, code) => unsent.push([requestId, code]));
    c.hear({ kind: "remote_not_sent", requestId: "b", code: "device_required" });
    c.hear({ kind: "remote_not_sent", requestId: "c" });
    expect(unsent).toEqual([
      ["b", "device_required"],
      ["c", undefined],
    ]);
  });

  it("lists the linked Macs only, with whether each is online", () => {
    expect(createCodeLink(chat()).hosts()).toEqual([
      { id: "h1", label: "Studio", online: true },
      { id: "h3", label: undefined, online: false },
    ]);
  });

  it("shows a question before a tool as an ask, and no other card", () => {
    const c = chat([
      view(),
      view({ cardId: "card-2", words: { kind: "send", ask: "send a note", account: "", rows: [] } }),
      view({ cardId: "card-3", words: undefined }),
    ]);
    expect(createCodeLink(c).asks()).toEqual([
      { cardId: "card-1", run: RUN, request: "q".repeat(22), tool: "Bash", input: '{"command":"ls"}', expiresAt: 5000 },
    ]);
    expect(askOf(view({ words: undefined }))).toBeUndefined();
  });

  it("tells when the hosts or the asks change, and not when they stay", () => {
    const c = chat();
    const link = createCodeLink(c);
    const onHosts = vi.fn();
    const onAsks = vi.fn();
    link.onHosts(onHosts);
    link.onAsks(onAsks);
    c.tell();
    expect(onHosts).not.toHaveBeenCalled();
    expect(onAsks).not.toHaveBeenCalled();
    c.approvals = [];
    c.tell();
    expect(onAsks).toHaveBeenCalledTimes(1);
  });

  it("costs nothing when the chat changes and its hosts and approvals are the same lists (a chat that streams)", () => {
    const c = chat();
    // a list read is a rebuild of it: counted on the lists the chat holds
    let reads = 0;
    const count = <T>(list: T[], method: "filter" | "map"): T[] => {
      const real = list[method].bind(list) as (...args: unknown[]) => unknown;
      Object.defineProperty(list, method, {
        value: (...args: unknown[]) => {
          reads++;
          return real(...args);
        },
      });
      return list;
    };
    c.hosts = count(c.hosts, "filter");
    c.approvals = count(c.approvals, "map");
    const link = createCodeLink(c);
    const onHosts = vi.fn();
    const onAsks = vi.fn();
    link.onHosts(onHosts);
    link.onAsks(onAsks);
    const subscribed = reads;
    for (let i = 0; i < 50; i++) c.tell();
    expect(reads).toBe(subscribed);
    expect(onHosts).not.toHaveBeenCalled();
    expect(onAsks).not.toHaveBeenCalled();
    // a real change is told once
    c.hosts = [...c.hosts.slice(0, 2), { ...c.hosts[2]!, state: "ready" }];
    c.tell();
    c.tell();
    expect(onHosts).toHaveBeenCalledTimes(1);
    expect(onAsks).not.toHaveBeenCalled();
  });

  it("declines a card at once, and signs a yes as the screen showed it", async () => {
    const c = chat();
    const link = createCodeLink(c);
    expect(await link.decide("card-1", "deny")).toBe(true);
    expect(c.declined).toEqual(["card-1"]);
    const yes = link.decide("card-1", "allow");
    expect(c.approved).toEqual(["card-1"]);
    c.approvals = [];
    c.tell();
    expect(await yes).toBe(true);
  });

  it("says no when this device signed nothing, and when the card is gone", async () => {
    const c = chat();
    const link = createCodeLink(c);
    const yes = link.decide("card-1", "allow");
    c.approvals = [view({ answer: { kind: "unconfirmed", reason: "cancelled" } })];
    c.tell();
    expect(await yes).toBe(false);
    expect(await link.decide("nope", "allow")).toBe(false);
    c.approvals = [view({ reading: undefined })];
    expect(await link.decide("card-1", "allow")).toBe(false);
  });

  it("stops waiting on a yes after a while, the card carrying on", async () => {
    vi.useFakeTimers();
    const c = chat();
    const yes = createCodeLink(c).decide("card-1", "allow");
    await vi.advanceTimersByTimeAsync(DECIDE_WAIT_MS);
    expect(await yes).toBe(true);
    vi.useRealTimers();
  });
});

describe("what a send's answer is told as", () => {
  // The computer is past its commit point when it looks at the words' key, so it says every refusal there as `failed`; the edge passes it as it came.
  it("a failed not_found, not_sent is the computer not having the words: a check goes on to send them", () => {
    expect(answerOf({ ok: false, code: "not_found", detail: "not_sent" }, "check")).toMatchObject({ state: "not_written" });
    expect(answerOf({ ok: false, code: "not_sent", refused: true }, "check")).toMatchObject({ state: "not_written" });
    expect(answerOf({ ok: false, code: "not_found" }, "check")).toMatchObject({ state: "unknown" });
  });

  it("words held for the person's approval are refused, whichever outcome the computer gave them, so Allow is offered", () => {
    for (const detail of ["held", "held_inbound"]) {
      expect(answerOf({ ok: false, code: "not_allowed", detail }, "send")).toEqual({ state: "refused", code: "not_allowed", detail });
    }
    expect(answerOf({ ok: false, code: "not_allowed", detail: "moved" }, "send")).toMatchObject({ state: "unknown" });
  });

  it("a busy line to the computer is a doubt to check, never a refusal: the words may be on the computer already", () => {
    for (const again of ["send", "check", undefined] as const) {
      expect(answerOf({ ok: false, code: "busy", refused: true }, again)).toMatchObject({ state: "unknown", code: "busy" });
    }
    expect(answerOf({ ok: false, code: "not_found", refused: true }, "send")).toMatchObject({ state: "refused" });
  });

  it("a computer whose link dropped, or a spent call budget, mid-send is a doubt the same key asks again, never a refusal", () => {
    for (const code of ["offline", "budget"]) {
      for (const again of ["send", "check", undefined] as const) {
        expect(answerOf({ ok: false, code, refused: true }, again)).toMatchObject({ state: "unreachable", code });
      }
    }
  });
});
