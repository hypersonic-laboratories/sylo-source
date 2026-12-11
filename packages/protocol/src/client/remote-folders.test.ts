// The folders a new coding session can start in (client protocol, rule 1051) and the mode and model words may carry (rule 844): the frames, their limits, who may
// ask and from which minor, and the session's requests.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  CODEC_MINOR,
  clientFrameSchema,
  DEVICE_ONLY_TYPES,
  frameMinor,
  MAX_REMOTE_FOLDERS,
  PROTOCOL_MINOR,
  REMOTE_ANY_CLIENT_TYPES,
  REMOTE_FOLDERS_MINOR,
  REMOTE_RESUMES_MINOR,
  type ServerFrame,
  typeMinors,
} from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 5, 12);
// biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
const RUN = "r0123456789abcdef";
const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const ask = { type: "remote_folders", requestId: "rq-1", hostId: "host-1" } as const;
const list = (folders: readonly unknown[]): ServerFrame => ({ type: "remote_folder_list", requestId: "rq-1", hostId: "host-1", folders }) as ServerFrame;
const served = (frame: unknown) => decodeServerFrame(JSON.stringify({ v: 1, ...(frame as object) })).ok;
const sent = (frame: unknown) => decodeClientFrame(JSON.stringify({ v: 1, ...(frame as object) })).ok;
const session = { path: "~/Developer/app", name: "app", at: AT, kind: "session" } as const;
const project = { path: "~/Developer/site", name: "site", kind: "project" } as const;

function opened(minor = REMOTE_FOLDERS_MINOR, companion = false): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1", ...(companion ? { companion: true as const } : {}) });
  chat.connected(companion ? { proven: true } : undefined);
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as const) {
    chat.received(encodeServerFrame(frame, REMOTE_FOLDERS_MINOR));
  }
  return chat;
}

describe("the folders a computer lists for a new session", () => {
  it("is minor 240, above the resumes minor, which the codec, the protocol and the session speak, for both frames", () => {
    expect(REMOTE_FOLDERS_MINOR).toBe(240);
    expect(REMOTE_FOLDERS_MINOR).toBeGreaterThan(REMOTE_RESUMES_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(REMOTE_FOLDERS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_FOLDERS_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(REMOTE_FOLDERS_MINOR);
    expect(frameMinor({ type: "remote_folders" })).toBe(REMOTE_FOLDERS_MINOR);
    expect(typeMinors.get("remote_folder_list")).toBe(REMOTE_FOLDERS_MINOR);
    // a companion may ask, as it may list and read
    expect(DEVICE_ONLY_TYPES.has("remote_folders")).toBe(false);
  });

  it("asks with a request and a host, and nothing more", () => {
    expect(decodeClientFrame(encodeClientFrame(ask))).toEqual({ ok: true, frame: ask });
    expect(sent({ type: "remote_folders", requestId: "rq-1" })).toBe(false);
    expect(sent({ ...ask, folder: "~/a" })).toBe(false);
  });

  it("lists up to 80 folders, each a path in ~/ form, its name, the time of its newest session and a kind", () => {
    expect(served(list([session, project]))).toBe(true);
    expect(served(list([]))).toBe(true);
    expect(MAX_REMOTE_FOLDERS).toBe(80);
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ path: `~/p${index}`, name: `p${index}`, kind: "project" }));
    expect(served(list(many(80)))).toBe(true);
    expect(served(list(many(81)))).toBe(false);
  });

  it("holds only a path remote_start takes, so every listed folder is one a start may name", () => {
    const start = { type: "remote_start", requestId: "rq-1", hostId: "host-1", text: "Go." };
    for (const path of ["~", "~/a", "~/.config/x", "~/a b/c", `~/${"a".repeat(1000)}`]) {
      expect(served(list([{ ...project, path }])), path).toBe(true);
      expect(clientFrameSchema.safeParse({ ...start, folder: path }).success, path).toBe(true);
    }
    for (const path of ["", "/etc", "~/..", "~/a/../b", "~/a//b", "~/a/", "~/a\nb", "~/.", "app", `~/${"a".repeat(1100)}`]) {
      expect(served(list([{ ...project, path }])), JSON.stringify(path)).toBe(false);
    }
  });

  it("names a folder in one line of at most 128 characters, and each folder once", () => {
    expect(served(list([{ ...project, name: "n".repeat(128) }]))).toBe(true);
    expect(served(list([{ ...project, name: "n".repeat(129) }]))).toBe(false);
    expect(served(list([{ ...project, name: "" }]))).toBe(false);
    expect(served(list([{ ...project, name: "two\nlines" }]))).toBe(false);
    expect(served(list([session, { ...project, path: session.path }]))).toBe(false);
  });

  it("gives a time to a folder with a session and to none other, and holds no other kind or member", () => {
    expect(served(list([{ ...session, at: undefined }]))).toBe(false);
    expect(served(list([{ ...project, at: AT }]))).toBe(false);
    expect(served(list([{ ...session, at: -1 }]))).toBe(false);
    expect(served(list([{ ...project, kind: "other" }]))).toBe(false);
    expect(served(list([{ ...project, extra: 1 }]))).toBe(false);
    expect(served(list([{ ...project, kind: undefined }]))).toBe(false);
  });

  it("is told to a connection of 240 or more, and refused below as an unknown frame", () => {
    const frame = list([session]);
    expect(encodeServerFrame(frame, REMOTE_FOLDERS_MINOR)).toContain("remote_folder_list");
    expect(() => encodeServerFrame(frame, REMOTE_FOLDERS_MINOR - 1)).toThrow();
    const wire = encodeClientFrame(ask);
    for (const role of ["client", "companion"] as const) {
      expect(receiveClientFrame("open", wire, { role, minor: REMOTE_FOLDERS_MINOR })).toMatchObject({ ok: true, frame: { type: "remote_folders" } });
    }
    expect(receiveClientFrame("open", wire, { role: "client", minor: REMOTE_FOLDERS_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });

  it("goes out from the session once, and is not sent below 240, as any request of Remote that can't travel", () => {
    const chat = opened();
    const step = chat.remote(ask);
    expect(step.frames.map((wire) => decodeClientFrame(wire))).toEqual([{ ok: true, frame: ask }]);
    const told = chat.received(encodeServerFrame(list([session]), REMOTE_FOLDERS_MINOR));
    expect(told.events).toContainEqual({ kind: "remote", frame: list([session]) });
    const refused = opened(REMOTE_FOLDERS_MINOR - 1).remote(ask);
    expect(refused.frames).toEqual([]);
    expect(refused.events).toEqual([{ kind: "remote_not_sent", requestId: "rq-1" }]);
  });

  it("is asked by a companion too, which may list and read, while its words and its start stay a full device's", () => {
    const companion = opened(REMOTE_FOLDERS_MINOR, true);
    expect(companion.remote(ask).frames.map((wire) => decodeClientFrame(wire))).toEqual([{ ok: true, frame: ask }]);
    const refused = companion.remote({ type: "remote_send", requestId: "rq-2", hostId: "host-1", run: RUN, text: "go", mode: "acceptEdits" });
    expect(refused.frames).toEqual([]);
    expect(refused.events).toEqual([
      { kind: "refused", code: "device_required" },
      { kind: "remote_not_sent", requestId: "rq-2", code: "device_required" },
    ]);
  });
});

describe("the mode and the model words go with", () => {
  const send = { type: "remote_send", requestId: "rq-1", hostId: "host-1", run: RUN, text: "Go on." } as const;
  const wire = (frame: object) => encodeClientFrame(frame as never);

  it("are the modes and the models a start takes, each alone or both, on a run or a session", () => {
    for (const extra of [
      { mode: "default" },
      { mode: "acceptEdits" },
      { model: "opus" },
      { model: "sonnet" },
      { model: "haiku" },
      // any name a computer's program lists (rule 1044)
      { model: "opus[1m]" },
      { model: "claude-opus-5-5" },
      { model: "anthropic/claude-sonnet-4" },
      { mode: "default", model: "haiku" },
      { mode: "bypassPermissions" },
    ]) {
      expect(sent({ ...send, ...extra }), JSON.stringify(extra)).toBe(true);
      expect(sent({ ...send, run: undefined, session: SESSION, ...extra }), JSON.stringify(extra)).toBe(true);
    }
    for (const extra of [
      { mode: "dontAsk" },
      { mode: "auto" },
      { mode: "plan" },
      { mode: "" },
      { model: "-opus" },
      { model: "opus 4" },
      { model: "x".repeat(65) },
      { model: "" },
      { mode: 1 },
    ]) {
      expect(sent({ ...send, ...extra }), JSON.stringify(extra)).toBe(false);
    }
  });

  it("are taken from a connection of 240 or more, and a frame carrying either is invalid below", () => {
    for (const extra of [{ mode: "default" }, { mode: "bypassPermissions" }, { model: "opus" }]) {
      const frame = wire({ ...send, ...extra });
      expect(receiveClientFrame("open", frame, { role: "client", minor: REMOTE_FOLDERS_MINOR }).ok).toBe(true);
      expect(receiveClientFrame("open", frame, { role: "client", minor: REMOTE_FOLDERS_MINOR - 1 })).toEqual({
        ok: false,
        code: "invalid_frame",
        close: false,
      });
    }
    expect(receiveClientFrame("open", wire(send), { role: "client", minor: REMOTE_FOLDERS_MINOR - 1 }).ok).toBe(true);
  });

  it("are from a companion too, as the words are where its connection said remote_any_client", () => {
    expect(DEVICE_ONLY_TYPES.has("remote_send")).toBe(false);
    expect(REMOTE_ANY_CLIENT_TYPES.has("remote_send")).toBe(true);
  });

  it("go out from the session on a connection of 240, and are not sent, with remote_not_sent, below it", () => {
    const withMode = { ...send, mode: "acceptEdits" } as const;
    const chat = opened();
    expect(chat.remote(withMode).frames.map((frame) => decodeClientFrame(frame))).toEqual([{ ok: true, frame: withMode }]);
    const old = opened(REMOTE_FOLDERS_MINOR - 1);
    // words that cannot be carried say why: nothing was sent, so whoever asked is not left to wait
    expect(old.remote({ ...send, model: "opus" }).events).toEqual([{ kind: "remote_not_sent", requestId: "rq-1", code: "unsupported" }]);
    expect(old.remote({ ...send, model: "opus" }).frames).toEqual([]);
    // the words alone still travel
    expect(old.remote(send).frames).toHaveLength(1);
  });
});
