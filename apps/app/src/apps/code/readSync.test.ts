// What is read is carried between devices (./readSync.ts): a stamp made here goes as `read`, the set brought over by another device is taken, never sent back, and a connection that
// does not speak remote_read sends nothing.
import type { RemoteMarkFrame, RemoteMarksFrame } from "@sylo/protocol/client/frames";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RemoteEvent } from "@/core/chat/store";

import { useReadState } from "./readState";
import { type ReadChat, syncRead } from "./readSync";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const ONE = "11111111-2222-4333-8444-555555555555";

function fakeChat(speaks = true) {
  const listeners = new Set<(event: RemoteEvent) => void>();
  const self = {
    speaks,
    sent: [] as RemoteMarkFrame[],
    remoteMarks: undefined as RemoteMarksFrame | undefined,
    get takesRemoteMarks() {
      return self.speaks;
    },
    get takesRemoteRead() {
      return self.speaks;
    },
    remoteMark(frame: RemoteMarkFrame) {
      if (!self.speaks) return false;
      self.sent.push(frame);
      return true;
    },
    onRemote(listener: (event: RemoteEvent) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribe: () => () => {},
    tell(marks: object[]) {
      for (const l of listeners) l({ kind: "remote", frame: { type: "remote_marks", marks } } as unknown as RemoteEvent);
    },
  };
  return self;
}

beforeEach(() => useReadState.getState().clear());

describe("read state between devices", () => {
  it("sends a stamp made here, once, and never lower", () => {
    const chat = fakeChat();
    const sync = syncRead(chat as unknown as ReadChat, () => "mac-a");
    useReadState.getState().markRead(ONE, 5_000);
    useReadState.getState().markRead(ONE, 4_000);
    useReadState.getState().markRead(ONE, 9_000);
    expect(chat.sent).toEqual([
      { type: "remote_mark", hostId: "mac-a", key: ONE, read: 5_000 },
      { type: "remote_mark", hostId: "mac-a", key: ONE, read: 9_000 },
    ]);
    sync.stop();
  });

  it("takes what another device read, and does not send it back", () => {
    const chat = fakeChat();
    const sync = syncRead(chat as unknown as ReadChat, () => "mac-a");
    chat.tell([{ hostId: "mac-a", key: ONE, read: 7_000, at: 1 }]);
    expect(useReadState.getState().read[ONE]).toBe(7_000);
    expect(chat.sent).toEqual([]);
    sync.stop();
  });

  it("sends what it holds that the first set lacks, once, and sends nothing where remote_read is not spoken", () => {
    useReadState.getState().markRead(ONE, 3_000);
    const chat = fakeChat();
    const sync = syncRead(chat as unknown as ReadChat, () => "mac-a");
    chat.tell([]);
    chat.tell([]);
    expect(chat.sent).toEqual([{ type: "remote_mark", hostId: "mac-a", key: ONE, read: 3_000 }]);
    sync.stop();
    const quiet = fakeChat(false);
    const off = syncRead(quiet as unknown as ReadChat, () => "mac-a");
    useReadState.getState().markRead(ONE, 8_000);
    expect(quiet.sent).toEqual([]);
    off.stop();
  });

  it("waits for a session that is not listed", () => {
    const chat = fakeChat();
    let host: string | undefined;
    const sync = syncRead(chat as unknown as ReadChat, () => host);
    useReadState.getState().markRead(ONE, 5_000);
    expect(chat.sent).toEqual([]);
    host = "mac-a";
    sync.flush();
    expect(chat.sent).toHaveLength(1);
    sync.stop();
  });
});
