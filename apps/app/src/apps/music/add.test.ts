import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatStore } from "@/core/chat/store";
import type { DriveAnswer } from "@/core/files/files";
import { sha256 } from "@/core/platform/sha256";
import { addFromDevice, type PickedSong } from "./add";
import { deviceAddWords } from "./words";

const files = vi.hoisted(() => ({ fileTree: vi.fn(), fileUpload: vi.fn(), folderMake: vi.fn() }));
vi.mock("@/core/files/files", () => files);
vi.mock("expo-file-system", () => ({ File: class {} }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

type Kind = "open" | "connecting" | "stopped";

function fakeChat(kind: Kind) {
  let now = kind;
  const listeners = new Set<() => void>();
  const chat = {
    get takesFiles() {
      return now === "open";
    },
    takesDriveFolders: true,
    getSnapshot: () => ({ isOpen: now === "open", status: { kind: now === "stopped" ? "stopped" : now } }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  } as unknown as ChatStore;
  return {
    chat,
    set: (next: Kind) => {
      now = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

const song = (name: string, size = 100): Omit<PickedSong, "discard"> & { discard: ReturnType<typeof vi.fn<() => void>> } => ({
  name,
  size,
  read: async () => new Uint8Array(size),
  discard: vi.fn<() => void>(),
});
const ok = (id: string): DriveAnswer => ({ ok: true, id });
const base = { onLink: () => () => {}, add: async () => ({ ok: true as const }) };

beforeEach(() => {
  vi.useFakeTimers();
  files.fileTree.mockReset().mockResolvedValue({ folders: [{ id: "fm", name: "Music", parent: undefined, trashed: undefined }] });
  files.fileUpload.mockReset();
  files.folderMake.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("adding songs from this device", () => {
  it("succeeds on a connection that is coming back and opens a moment later", async () => {
    const { chat, set } = fakeChat("connecting");
    files.fileUpload.mockResolvedValue(ok("f1"));
    const add = vi.fn(async () => ({ ok: true as const }));
    const done = addFromDevice({ ...base, pick: async () => [song("a.mp3")], chat: () => chat, add });
    await vi.advanceTimersByTimeAsync(50);
    expect(files.fileTree).not.toHaveBeenCalled();
    set("open");
    await vi.advanceTimersByTimeAsync(0);
    expect(await done).toEqual({ added: 1 });
    expect(add).toHaveBeenCalledWith(["f1"]);
  });

  it("reads the chat after the pick resolves, and waits for one to link", async () => {
    const { chat } = fakeChat("open");
    files.fileUpload.mockResolvedValue(ok("f1"));
    let picked = false;
    let link: () => void = () => {};
    let live: ChatStore | undefined = chat;
    const read = vi.fn(() => {
      expect(picked).toBe(true);
      return live;
    });
    live = undefined;
    const done = addFromDevice({
      ...base,
      pick: async () => ((picked = true), [song("a.mp3")]),
      chat: read,
      onLink: (listener) => ((link = listener), () => {}),
    });
    await vi.advanceTimersByTimeAsync(100);
    live = chat;
    link();
    expect(await done).toEqual({ added: 1 });
  });

  it("waits for a chat that is stopped while the chooser's answer lands, and uploads when it reconnects", async () => {
    const { chat, set } = fakeChat("stopped");
    files.fileUpload.mockResolvedValue(ok("f1"));
    const done = addFromDevice({ ...base, pick: async () => [song("a.mp3")], chat: () => chat });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(files.fileUpload).not.toHaveBeenCalled();
    set("connecting");
    set("open");
    await vi.advanceTimersByTimeAsync(0);
    expect(await done).toEqual({ added: 1 });
  });

  it("says offline, not can't-be-reached, when no connection comes, and discards the copy", async () => {
    const { chat } = fakeChat("stopped");
    const one = song("a.mp3");
    const done = addFromDevice({ ...base, pick: async () => [one], chat: () => chat });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await done).toEqual({ added: 0, why: "no_connection" });
    expect(files.fileUpload).not.toHaveBeenCalled();
    expect(one.discard).toHaveBeenCalled();
    expect(deviceAddWords(0, "no_connection")).not.toBe(deviceAddWords(0, "offline"));
  });

  it("says a file that cannot be read as such, never as the connection", async () => {
    const { chat } = fakeChat("open");
    files.fileUpload.mockRejectedValue(new Error("read failed"));
    const one = song("a.mp3");
    const done = addFromDevice({ ...base, pick: async () => [one], chat: () => chat });
    await vi.advanceTimersByTimeAsync(0);
    const result = await done;
    expect(result).toEqual({ added: 0, why: "unreadable" });
    expect(deviceAddWords(0, "unreadable")).toBe("Couldn’t read that song.");
    expect(one.discard).toHaveBeenCalled();
  });

  it("says a chooser that throws as unreadable", async () => {
    const { chat } = fakeChat("open");
    const done = await addFromDevice({
      ...base,
      pick: async () => {
        throw new Error("picker");
      },
      chat: () => chat,
    });
    expect(done).toEqual({ added: 0, why: "unreadable" });
  });

  it.each([["full"], ["no_keys"], ["too_large"], ["unavailable"]] as const)("says %s as its own words", async (code) => {
    const { chat } = fakeChat("open");
    files.fileUpload.mockResolvedValue({ ok: false, code });
    const done = addFromDevice({ ...base, pick: async () => [song("a.mp3")], chat: () => chat });
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await done;
    expect(result?.why).toBe(code);
    const connection = deviceAddWords(0, "offline");
    if (code === "unavailable") expect(deviceAddWords(0, code)).toBe(connection);
    else expect(deviceAddWords(0, code)).not.toBe(connection);
  });

  it("sends once more after a cold unavailable, and not after a late one", async () => {
    const { chat } = fakeChat("open");
    files.fileUpload.mockResolvedValueOnce({ ok: false, code: "unavailable" }).mockResolvedValueOnce(ok("f1"));
    const cold = addFromDevice({ ...base, pick: async () => [song("a.mp3")], chat: () => chat });
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await cold).toEqual({ added: 1 });
    expect(files.fileUpload).toHaveBeenCalledTimes(2);

    files.fileUpload.mockReset().mockImplementationOnce(async () => {
      vi.advanceTimersByTime(6_000);
      return { ok: false, code: "unavailable" };
    });
    const late = await addFromDevice({ ...base, pick: async () => [song("b.mp3")], chat: () => chat });
    expect(late).toEqual({ added: 0, why: "unavailable" });
    expect(files.fileUpload).toHaveBeenCalledTimes(1);
  });

  it("discards each copy after a kept and after a failed upload, and a song over the cap is never sent", async () => {
    const { chat } = fakeChat("open");
    files.fileUpload.mockResolvedValueOnce(ok("f1")).mockResolvedValueOnce({ ok: false, code: "full" });
    const [kept, failed, big] = [song("a.mp3"), song("b.mp3"), song("c.mp3", 11 * 1024 * 1024)];
    const done = addFromDevice({ ...base, pick: async () => [kept, failed, big], chat: () => chat });
    await vi.advanceTimersByTimeAsync(0);
    expect(await done).toEqual({ added: 1, why: "full" });
    expect(files.fileUpload).toHaveBeenCalledTimes(2);
    for (const one of [kept, failed, big]) expect(one.discard).toHaveBeenCalled();
  });

  it("says how many went in and why the rest did not", () => {
    expect(deviceAddWords(2, "no_keys")).toContain("2");
    expect(deviceAddWords(0, "no_keys")).not.toContain("2");
  });
});

describe("a pick the Music already holds", () => {
  const digestOf = (size: number): string => encodeBase64url(sha256(new Uint8Array(size)));

  it("sends no file for a digest a held song has, adds nothing and says it was already there", async () => {
    const { chat } = fakeChat("open");
    const one = song("a.mp3", 100);
    const add = vi.fn(async () => ({ ok: true as const }));
    const done = addFromDevice({ ...base, pick: async () => [one], chat: () => chat, add, held: async () => new Set([digestOf(100)]) });
    await vi.advanceTimersByTimeAsync(0);
    expect(await done).toEqual({ added: 0, already: 1 });
    expect(files.fileUpload).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(one.discard).toHaveBeenCalled();
  });

  it("uploads the songs it does not hold and counts the one it does, and the same pick twice once", async () => {
    const { chat } = fakeChat("open");
    files.fileUpload.mockResolvedValue(ok("f9"));
    const add = vi.fn(async () => ({ ok: true as const }));
    const done = addFromDevice({
      ...base,
      pick: async () => [song("held.mp3", 100), song("new.mp3", 200), song("again.mp3", 200)],
      chat: () => chat,
      add,
      held: async () => new Set([digestOf(100)]),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(await done).toEqual({ added: 1, already: 2 });
    expect(files.fileUpload).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(["f9"]);
  });
});
