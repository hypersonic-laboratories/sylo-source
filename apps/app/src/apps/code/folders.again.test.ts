/**
 * Why the picker once showed only a field to type in: a computer that did not answer `remote_folders` in time (busy, slow, not sent) was stored as
 * if it had answered, with the folders of whatever sessions Remote listed at that instant, for a minute. Opened right after launch that was nothing, and the picker
 * said "No folders yet". The fallback now stands in for a computer that did not say: it is read from the sessions as they stand when the picker draws, and the
 * computer is asked again within seconds, never a minute.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FOLDERS_SLOW_MS, foldersOn, lateOn, RECENT_KEPT_MS, recentOn, useFolders } from "./folders";
import type { Session } from "./model";
import { distinctHosts, type Host } from "./model";
import type { CodeSource } from "./source";

afterEach(() => useFolders.getState().clear());

const session = (folder: string, hostId = "h1", at = 1_000): Session => ({
  key: `${hostId}:${folder}`,
  hostId,
  run: undefined,
  session: "00000000-0000-4000-8000-000000000001",
  folder,
  title: "t",
  state: "waiting",
  at,
  harness: "claude",
});
describe("a computer that did not say what it can start in", () => {
  it("is not kept as an answer: the picker reads the sessions as they stand when it draws", async () => {
    const source = { folders: () => Promise.resolve(undefined) } as unknown as CodeSource;
    await useFolders.getState().load(source, "h1", [], 1000);
    const known = useFolders.getState().byHost.h1;
    // the sessions came after the ask: their folders are listed, though the ask saw none
    const later = [session("~/Developer/sylo-cloud"), session("~/Developer/quoll-workspace", "h1", 2_000)];
    expect(foldersOn(known, later, "h1")?.map((f) => f.name)).toEqual(["quoll-workspace", "sylo-cloud"]);
    expect(foldersOn("loading", [], "h1")).toBeUndefined();
    expect(foldersOn(undefined, later, "h1")).toHaveLength(2);
  });

  it("is asked again within seconds, and a computer that said is not asked for a minute", async () => {
    const ask = vi.fn(() => Promise.resolve(undefined));
    const source = { folders: ask } as unknown as CodeSource;
    await useFolders.getState().load(source, "h1", [], 1000);
    await useFolders.getState().load(source, "h1", [], 1000 + RECENT_KEPT_MS - 1);
    expect(ask).toHaveBeenCalledTimes(1);
    await useFolders.getState().load(source, "h1", [], 1000 + RECENT_KEPT_MS + 1);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(RECENT_KEPT_MS).toBeLessThan(60_000);
  });

  it("gives way to the computer's own list once it answers", async () => {
    const answers = [
      () => Promise.resolve(undefined),
      () => Promise.resolve({ folders: [{ path: "~/Developer/pods", name: "pods", kind: "project" as const }] }),
    ];
    const source = { folders: () => (answers.shift() ?? (() => Promise.resolve(undefined)))() } as unknown as CodeSource;
    await useFolders.getState().load(source, "h1", [], 1000);
    await useFolders.getState().load(source, "h1", [session("~/Developer/sylo-cloud")], 1000 + RECENT_KEPT_MS + 1);
    const known = useFolders.getState().byHost.h1;
    expect(foldersOn(known, [session("~/Developer/sylo-cloud")], "h1")?.map((f) => f.path)).toEqual(["~/Developer/pods"]);
  });

  it("lists only folders in the home form: a path the computer writes in full is outside its home, where no session can be started", () => {
    const listed = recentOn([session("/private/tmp/x"), session("/Users/maya/Developer/app"), session("~/Developer/app")], "h1");
    expect(listed.map((f) => f.path)).toEqual(["~/Developer/app"]);
  });
});

describe("a computer that is being asked", () => {
  it("is not asked again while the first ask is out, though the screens re-run on every change of the sessions", async () => {
    let answer: (said: undefined) => void = () => {};
    const ask = vi.fn();
    ask.mockImplementationOnce(() => new Promise<undefined>((resolve) => (answer = resolve)));
    ask.mockImplementation(() => Promise.resolve(undefined));
    const source = { folders: ask } as unknown as CodeSource;
    const first = useFolders.getState().load(source, "h1", [], 1000);
    // the stand-in of an older answer is there, past its few seconds, which was the case that asked again
    useFolders.setState({ byHost: { h1: { folders: [], from: "recent", at: 0 } } });
    await useFolders.getState().load(source, "h1", [session("~/a")], 1000 + RECENT_KEPT_MS * 3);
    await useFolders.getState().load(source, "h1", [session("~/a")], 1000 + RECENT_KEPT_MS * 3);
    expect(ask).toHaveBeenCalledTimes(1);
    answer(undefined);
    await first;
    // answered: the next ask, once its time is up, goes out
    await useFolders.getState().load(source, "h1", [], 1000 + RECENT_KEPT_MS * 6);
    expect(ask).toHaveBeenCalledTimes(2);
  });
});

describe("the order a computer lists its folders in", () => {
  it("is the order the picker draws: what the computer said, never re-sorted by name, and with a computer that cannot say, the folders of its sessions newest first", async () => {
    const said = [
      { path: "~/zz/used-last", name: "used-last", at: 3_000, kind: "session" as const },
      { path: "~/aa/used-before", name: "used-before", at: 2_000, kind: "session" as const },
      { path: "~/zz/changed-latest", name: "changed-latest", kind: "project" as const },
      { path: "~/aa/changed-earlier", name: "changed-earlier", kind: "project" as const },
    ];
    const source = { folders: () => Promise.resolve({ folders: said }) } as unknown as CodeSource;
    await useFolders.getState().load(source, "h1", [], 1000);
    expect(foldersOn(useFolders.getState().byHost.h1, [], "h1")?.map((f) => f.path)).toEqual(said.map((f) => f.path));
    const sessions = [session("~/aa/old", "h1", 1_000), session("~/zz/new", "h1", 5_000), session("~/mm/mid", "h1", 3_000)];
    expect(recentOn(sessions, "h1").map((f) => f.path)).toEqual(["~/zz/new", "~/mm/mid", "~/aa/old"]);
  });
});

describe("a computer that does not answer", () => {
  it("stops being asked about after a few seconds, is marked late, and a late answer still replaces that", async () => {
    vi.useFakeTimers();
    try {
      let answer: (value: { folders: never[] }) => void = () => {};
      const source = { folders: () => new Promise((resolve) => (answer = resolve as typeof answer)) } as unknown as CodeSource;
      const loading = useFolders.getState().load(source, "h1", [], 1000);
      expect(useFolders.getState().byHost.h1).toBe("loading");
      await vi.advanceTimersByTimeAsync(FOLDERS_SLOW_MS + 10);
      const known = useFolders.getState().byHost.h1;
      expect(lateOn(known)).toBe(true);
      expect(foldersOn(known, [], "h1")).toEqual([]);
      answer({ folders: [] });
      await loading;
      expect(lateOn(useFolders.getState().byHost.h1)).toBe(false);
      expect(useFolders.getState().byHost.h1).toMatchObject({ from: "host" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("is asked again when the person asks, though the first ask is still out", async () => {
    vi.useFakeTimers();
    try {
      const ask = vi.fn(() => new Promise<never>(() => {}));
      const source = { folders: ask } as unknown as CodeSource;
      void useFolders.getState().load(source, "h1", [], 1000);
      await vi.advanceTimersByTimeAsync(FOLDERS_SLOW_MS + 10);
      void useFolders.getState().load(source, "h1", [], 2000);
      expect(ask).toHaveBeenCalledTimes(1);
      void useFolders.getState().load(source, "h1", [], 2000, true);
      expect(ask).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists one Mac once, though two entries carry its machine id", () => {
    const host = (id: string, machine?: string): Host => ({ id, label: "Bison", online: true, harnesses: [], ...(machine === undefined ? {} : { machine }) });
    expect(distinctHosts([host("a", "m1"), host("b", "m1"), host("c", "m2"), host("d"), host("e")]).map((h) => h.id)).toEqual(["a", "c", "d", "e"]);
  });
});

// a host of its own: the test above leaves an ask out for "h1", which `load` skips while it is out
describe("a computer that said, then did not answer (its link dropped)", () => {
  it("keeps what it said: the picker is not emptied, and it is asked again within seconds", async () => {
    const said = { folders: [{ path: "~/Developer/a", name: "a", at: 5, kind: "project" as const }] };
    const answers: (typeof said | undefined)[] = [said, undefined];
    const ask = vi.fn(() => Promise.resolve(answers.shift()));
    const source = { folders: ask } as unknown as CodeSource;
    await useFolders.getState().load(source, "h9", [], 1000);
    await useFolders.getState().load(source, "h9", [], 1000 + 61_000);
    const known = useFolders.getState().byHost.h9;
    expect(foldersOn(known, [], "h9")?.map((f) => f.path)).toEqual(["~/Developer/a"]);
    expect(known !== "loading" && known?.from).toBe("host");
    await useFolders.getState().load(source, "h9", [], 1000 + 61_000 + RECENT_KEPT_MS + 1);
    expect(ask).toHaveBeenCalledTimes(3);
  });
});
