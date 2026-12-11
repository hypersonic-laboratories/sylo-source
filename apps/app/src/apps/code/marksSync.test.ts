// The marks carried between devices (./marksSync.ts): each change sent as the person makes it, only where the connection speaks remote_marks; the set from
// their Sylo over what this device kept for the sessions it names; what this device holds that the first set does not show, sent once.
import type { RemoteMarkFrame, RemoteMarksFrame } from "@sylo/protocol/client/frames";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RemoteEvent } from "@/core/chat/store";

import { cleanName, useMarks } from "./marks";
import { changeFrame, holdingFrame, type MarksChat, OWN_CHANGE_MS, syncMarks } from "./marksSync";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const HOST = "mac-a";
const ONE = "11111111-2222-4333-8444-555555555555";
const TWO = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const RUN = "r0123456789abcdef";

function fakeChat(speaks = true) {
  const listeners = new Set<(event: RemoteEvent) => void>();
  const watchers = new Set<() => void>();
  const self = {
    speaks,
    sent: [] as RemoteMarkFrame[],
    /** The set the connection brought last, as the store keeps it for a sync that starts late. */
    remoteMarks: undefined as RemoteMarksFrame | undefined,
    get takesRemoteMarks() {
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
    subscribe(listener: () => void) {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
    tell(marks: object[]) {
      self.remoteMarks = { type: "remote_marks", marks } as RemoteMarksFrame;
      for (const l of listeners) l({ kind: "remote", frame: { type: "remote_marks", marks } } as unknown as RemoteEvent);
    },
    changed() {
      for (const w of watchers) w();
    },
  };
  return self;
}

const hostOf = (key: string): string | undefined => (key === "unlisted" ? undefined : HOST);

beforeEach(() => {
  useMarks.getState().clear();
});

describe("a change the person makes", () => {
  it("is sent as it is made, a name set, a name taken away, put away, brought back, deleted", () => {
    const chat = fakeChat();
    const sync = syncMarks(chat as MarksChat, hostOf);
    useMarks.getState().rename(ONE, "Billing fix");
    useMarks.getState().archive({ key: ONE, title: "t" });
    useMarks.getState().unarchive(ONE);
    useMarks.getState().rename(ONE, undefined);
    useMarks.getState().remove(TWO);
    expect(chat.sent).toEqual([
      { type: "remote_mark", hostId: HOST, key: ONE, name: "Billing fix" },
      { type: "remote_mark", hostId: HOST, key: ONE, archived: true },
      { type: "remote_mark", hostId: HOST, key: ONE, archived: false },
      { type: "remote_mark", hostId: HOST, key: ONE, name: null },
      { type: "remote_mark", hostId: HOST, key: TWO, deleted: true },
    ]);
    sync.stop();
  });

  it("sends nothing on a connection that does not speak remote_marks, and nothing after it is stopped", () => {
    const chat = fakeChat(false);
    const sync = syncMarks(chat as MarksChat, hostOf);
    useMarks.getState().rename(ONE, "Local only");
    useMarks.getState().archive({ key: TWO, title: "t" });
    expect(chat.sent).toEqual([]);
    expect(useMarks.getState().marks[ONE]?.name).toBe("Local only");
    sync.stop();
    chat.speaks = true;
    useMarks.getState().rename(ONE, "After stop");
    expect(chat.sent).toEqual([]);
  });

  it("waits for a session that is not listed, and goes when it is", () => {
    const chat = fakeChat();
    const known = new Set<string>();
    const sync = syncMarks(chat as MarksChat, (key) => (known.has(key) ? HOST : undefined));
    useMarks.getState().rename(ONE, "Early");
    expect(chat.sent).toEqual([]);
    known.add(ONE);
    sync.flush();
    sync.flush();
    expect(chat.sent).toEqual([{ type: "remote_mark", hostId: HOST, key: ONE, name: "Early" }]);
    sync.stop();
  });

  it("is not told back to the sync when the set or a wipe made it", () => {
    const chat = fakeChat();
    const sync = syncMarks(chat as MarksChat, hostOf);
    chat.tell([{ hostId: HOST, key: ONE, name: "From elsewhere", at: 5 }]);
    useMarks.getState().clear();
    expect(chat.sent).toEqual([]);
    sync.stop();
  });

  it("goes without a name the protocol would refuse, and not at all with nothing left", () => {
    expect(changeFrame(HOST, ONE, undefined, { name: "bad\u0007name", archived: 1, at: 1 })).toEqual({
      type: "remote_mark",
      hostId: HOST,
      key: ONE,
      archived: true,
    });
    expect(changeFrame(HOST, ONE, undefined, { name: "bad\u0007name", at: 1 })).toBeUndefined();
    expect(changeFrame(HOST, "not a key", undefined, { name: "x", at: 1 })).toBeUndefined();
    expect(changeFrame(HOST, RUN, { name: "x", at: 1 }, { name: "x", at: 2 })).toBeUndefined();
    expect(holdingFrame(HOST, RUN, { name: "x", archived: 3, deleted: 4, at: 4 })).toEqual({
      type: "remote_mark",
      hostId: HOST,
      key: RUN,
      name: "x",
      archived: true,
      deleted: true,
    });
  });
});

describe("the set from the person's Sylo", () => {
  it("replaces what this device kept for each session it names, and takes a mark with nothing in it away", () => {
    const chat = fakeChat();
    const sync = syncMarks(chat as MarksChat, hostOf);
    useMarks.setState({ marks: { [ONE]: { name: "Mine", at: 1 }, [TWO]: { archived: 2, at: 2 }, [RUN]: { name: "Not named", at: 3 } } });
    chat.tell([
      { hostId: HOST, key: ONE, name: "Theirs", archived: 9, at: 9 },
      { hostId: HOST, key: TWO, at: 10 },
    ]);
    expect(useMarks.getState().marks).toEqual({ [ONE]: { name: "Theirs", archived: 9, at: 9 }, [RUN]: { name: "Not named", at: 3 } });
    sync.stop();
  });

  it("is not applied on a connection that does not speak remote_marks", () => {
    const chat = fakeChat(false);
    const sync = syncMarks(chat as MarksChat, hostOf);
    chat.tell([{ hostId: HOST, key: ONE, name: "Theirs", at: 9 }]);
    expect(useMarks.getState().marks).toEqual({});
    sync.stop();
  });

  it("leaves a key alone that the person changed here a moment ago, then takes it", () => {
    const chat = fakeChat();
    let clock = 1_000;
    const sync = syncMarks(chat as MarksChat, hostOf, () => clock);
    useMarks.getState().rename(ONE, "Mine now");
    chat.tell([{ hostId: HOST, key: ONE, name: "Old", at: 1 }]);
    expect(useMarks.getState().marks[ONE]?.name).toBe("Mine now");
    clock += OWN_CHANGE_MS;
    chat.tell([{ hostId: HOST, key: ONE, name: "Later", at: 2 }]);
    expect(useMarks.getState().marks[ONE]?.name).toBe("Later");
    sync.stop();
  });
});

describe("what this device keeps that the first set does not show", () => {
  it("is sent once, on the first set, and only for the sessions the set does not name", () => {
    const chat = fakeChat();
    useMarks.setState({ marks: { [ONE]: { name: "Kept here", archived: 4, at: 4 }, [TWO]: { name: "Named there", at: 2 }, [RUN]: { deleted: 5, at: 5 } } });
    const sync = syncMarks(chat as MarksChat, hostOf);
    chat.tell([{ hostId: HOST, key: TWO, name: "Named there", at: 7 }]);
    expect(chat.sent).toEqual([
      { type: "remote_mark", hostId: HOST, key: ONE, name: "Kept here", archived: true },
      { type: "remote_mark", hostId: HOST, key: RUN, deleted: true },
    ]);
    chat.tell([{ hostId: HOST, key: TWO, name: "Named there", at: 7 }]);
    expect(chat.sent).toHaveLength(2);
    sync.stop();
  });

  it("is sent again on a new connection, and an empty set is the cue as well", () => {
    const chat = fakeChat();
    useMarks.setState({ marks: { [ONE]: { name: "Kept here", at: 4 } } });
    const sync = syncMarks(chat as MarksChat, hostOf);
    chat.tell([]);
    expect(chat.sent).toHaveLength(1);
    chat.speaks = false;
    chat.changed();
    chat.speaks = true;
    chat.changed();
    chat.tell([]);
    expect(chat.sent).toHaveLength(2);
    sync.stop();
  });

  it("is not sent where the connection does not speak the capability", () => {
    const chat = fakeChat(false);
    useMarks.setState({ marks: { [ONE]: { name: "Kept here", at: 4 } } });
    const sync = syncMarks(chat as MarksChat, hostOf);
    chat.tell([]);
    expect(chat.sent).toEqual([]);
    sync.stop();
  });

  it("waits for a session that is not listed yet, and goes when it is", () => {
    const chat = fakeChat();
    const known = new Set<string>();
    useMarks.setState({ marks: { [ONE]: { archived: 4, at: 4 } } });
    const sync = syncMarks(chat as MarksChat, (key) => (known.has(key) ? HOST : undefined));
    chat.tell([]);
    expect(chat.sent).toEqual([]);
    known.add(ONE);
    sync.flush();
    expect(chat.sent).toEqual([{ type: "remote_mark", hostId: HOST, key: ONE, archived: true }]);
    sync.stop();
  });
});

describe("a set that came before the sync started", () => {
  it("is applied when the sync starts, and the marks it does not name are sent then", () => {
    const chat = fakeChat();
    useMarks.setState({ marks: { [TWO]: { archived: 4, at: 4 } } });
    chat.remoteMarks = { type: "remote_marks", marks: [{ hostId: HOST, key: ONE, name: "From elsewhere", at: 9 }] } as RemoteMarksFrame;
    const sync = syncMarks(chat as MarksChat, hostOf);
    expect(useMarks.getState().marks[ONE]).toEqual({ name: "From elsewhere", at: 9 });
    expect(chat.sent).toEqual([{ type: "remote_mark", hostId: HOST, key: TWO, archived: true }]);
    sync.stop();
  });

  it("is not applied from a connection that no longer speaks remote_marks", () => {
    const chat = fakeChat(false);
    chat.remoteMarks = { type: "remote_marks", marks: [{ hostId: HOST, key: ONE, name: "Stale", at: 9 }] } as RemoteMarksFrame;
    const sync = syncMarks(chat as MarksChat, hostOf);
    expect(useMarks.getState().marks).toEqual({});
    sync.stop();
  });
});

describe("a name typed by the person", () => {
  it("loses the bidirectional controls and any line break before it is kept", () => {
    expect(cleanName("a\u202Eb\u2066c\u2029d\ne")).toBe("abc d e");
  });
});

describe("a mark that holds only what was read", () => {
  it("leaves a local name alone and does not count as naming the session", () => {
    useMarks.getState().rename(ONE, "Mine");
    const chat = fakeChat();
    const sync = syncMarks(chat as unknown as MarksChat, hostOf, () => 1_000_000);
    chat.tell([{ hostId: HOST, key: ONE, read: 5, at: 1 }]);
    expect(useMarks.getState().marks[ONE]?.name).toBe("Mine");
    expect(chat.sent.some((f) => f.key === ONE && f.name === "Mine")).toBe(true);
    sync.stop();
  });
});
