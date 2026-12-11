// A file a session's reply links to, opened from a browser's companion, from the protocol session to the sheet (client protocol, rules 253, 844 and 1045): where the
// connection said `remote_any_client` the ask goes out and the file opens; where it did not (`remote_companion_files` alone is a name kept and changes nothing),
// the ask is settled in the step and the sheet fails at once, with no timer advanced. Nothing here is faked but the socket and the held copy.
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { ChatSession } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RemoteEvent } from "@/core/chat/store";
import { createCodeLink, type RemoteChat } from "./link";
import { createLive } from "./live";
import type { Session } from "./model";
import { createFilePreview } from "./preview";

const AT = Date.UTC(2026, 10, 10, 12, 0, 0);
const person: Session = {
  key: "00000000-0000-4000-8000-0000000000b1",
  hostId: "h1",
  run: undefined,
  session: "00000000-0000-4000-8000-0000000000b1",
  folder: "~/a",
  title: "Fix it",
  state: "waiting",
  at: 1,
  harness: "claude",
};

/** A companion's chat over a real protocol session; the computer answers a `remote_file` with a one-part file when `answers` is set. */
function companionOver(caps: string[], answers: boolean) {
  const session = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1", companion: true });
  session.connected({ proven: true });
  const welcome = { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps } as ServerFrame;
  for (const frame of [welcome, { type: "presence", state: "idle", since: AT }, { type: "pong" }] as ServerFrame[]) {
    session.received(encodeServerFrame(frame, CAPS_MINOR));
  }
  const listeners = new Set<(event: RemoteEvent) => void>();
  const wire: { type: string; requestId?: string }[] = [];
  const emit = (events: readonly { kind: string }[]) => {
    for (const event of events) if (event.kind === "remote" || event.kind === "remote_not_sent") for (const l of listeners) l(event as RemoteEvent);
  };
  const chat = {
    get takesRemote() {
      return session.takesRemote;
    },
    get takesRemoteModels() {
      return session.takesRemoteModels;
    },
    get takesRemoteSessionAttach() {
      return false;
    },
    remoteSend(frame: { type: string; requestId: string }) {
      const step = session.remote(frame as never);
      wire.push(...step.frames.map(() => frame));
      emit(step.events);
      if (answers && step.frames.length > 0) {
        const part = { type: "remote_file_part", requestId: frame.requestId, name: "plan.md", size: 5, part: 1, parts: 1, data: "aGVsbG8" } as ServerFrame;
        emit(session.received(encodeServerFrame(part, CAPS_MINOR)).events);
      }
      return true;
    },
    onRemote(l: (event: RemoteEvent) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot: () => ({ hosts: [], approvals: [] }),
    subscribe: () => () => {},
    approve: () => {},
    decline: () => {},
  };
  return { chat: chat as unknown as RemoteChat, wire };
}

function previewOver(chat: RemoteChat) {
  const live = createLive(createCodeLink(chat));
  return createFilePreview({
    file: (s, path, part) => live.file(s, path, part),
    listing: async () => ({ ok: false, code: "unavailable" }),
    hold: async (bytes, name) => ({ source: `${name}:${bytes.length}`, uri: `uri:${name}`, release: () => {} }),
    host: () => "Your Mac",
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a file opened from a browser's companion", () => {
  it("goes out and opens where the connection said remote_any_client", async () => {
    const { chat, wire } = companionOver(["remote_any_client"], true);
    const store = previewOver(chat);
    store.getState().open(person, "docs/plan.md");
    await vi.advanceTimersByTimeAsync(1);
    expect(wire.map((f) => f.type)).toEqual(["remote_file"]);
    expect(store.getState().opened).toMatchObject({ phase: "ready", name: "plan.md", size: 5 });
  });

  it("is settled in the step where it said only the earlier remote_companion_files, which opens nothing now", async () => {
    const { chat, wire } = companionOver(["remote_companion_files"], false);
    const store = previewOver(chat);
    store.getState().open(person, "docs/plan.md");
    await vi.advanceTimersByTimeAsync(1);
    expect(wire).toEqual([]);
    expect(store.getState().opened).toMatchObject({ phase: "failed", again: false });
  });

  it("is settled in the step where it did not: nothing on the wire, failed before any timer advances in the app's own words, with no Try again that would be refused again", async () => {
    const { chat, wire } = companionOver([], false);
    const store = previewOver(chat);
    store.getState().open(person, "docs/plan.md");
    await vi.advanceTimersByTimeAsync(1);
    expect(wire).toEqual([]);
    expect(store.getState().opened).toMatchObject({
      phase: "failed",
      again: false,
      words: "Open this in the Sylo app on your Mac or phone to see files.",
    });
  });
});
