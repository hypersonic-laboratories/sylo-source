/**
 * Start in, its order and its late state: a folder a session was just started in leads the picker at once (not once a minute's keep lapses), the picker
 * asks a computer again when it opens, and a computer that was asked and did not answer says so, whatever way it did not answer.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FOLDERS_SLOW_MS, foldersOn, lateOn, PICKER_MAX_AGE_MS, useFolders, withUsed } from "./folders";
import type { CodeSource, Folder } from "./source";

afterEach(() => {
  useFolders.getState().clear();
  vi.useRealTimers();
});

const said: Folder[] = [
  { path: "~/a/newest", name: "newest", at: 3_000, kind: "session" },
  { path: "~/a/older", name: "older", at: 2_000, kind: "session" },
  { path: "~/a/project", name: "project", kind: "project" },
];

describe("the folder used last", () => {
  it("leads the kept list at once, whether a session was started there or it was only picked", () => {
    expect(withUsed(said, { "~/a/older": 4_000 }).map((f) => f.path)).toEqual(["~/a/older", "~/a/newest", "~/a/project"]);
    expect(withUsed(said, { "~/a/project": 4_000 }).map((f) => f.path)).toEqual(["~/a/project", "~/a/newest", "~/a/older"]);
    expect(withUsed(said, { "~/a/older": 4_000, "~/a/project": 5_000 }).map((f) => f.path)).toEqual(["~/a/project", "~/a/older", "~/a/newest"]);
  });

  it("gives way to the computer once it lists a newer session there, and lists a folder the computer left out", () => {
    expect(withUsed(said, { "~/a/older": 1_500 }).map((f) => f.path)).toEqual(said.map((f) => f.path));
    expect(withUsed(said, { "~/b/typed": 4_000 }).map((f) => f.path)[0]).toBe("~/b/typed");
  });

  it("is what the store says after a start, within the minute the computer's list is kept", async () => {
    const source = { folders: () => Promise.resolve({ folders: said }) } as unknown as CodeSource;
    await useFolders.getState().load(source, "h1", [], 1_000);
    useFolders.getState().use("h1", "~/a/older", 4_000);
    const { byHost, usedBy } = useFolders.getState();
    expect(withUsed(foldersOn(byHost.h1, [], "h1") ?? [], usedBy.h1)[0]?.path).toBe("~/a/older");
  });
});

describe("a picker that opens", () => {
  it("asks again what the computer said more than a few seconds ago, and draws what it has until it answers", async () => {
    const ask = vi.fn(() => Promise.resolve({ folders: said }));
    const source = { folders: ask } as unknown as CodeSource;
    await useFolders.getState().load(source, "h1", [], 1_000);
    await useFolders.getState().load(source, "h1", [], 1_000 + PICKER_MAX_AGE_MS - 1, false, PICKER_MAX_AGE_MS);
    expect(ask).toHaveBeenCalledTimes(1);
    const second = useFolders.getState().load(source, "h1", [], 1_000 + PICKER_MAX_AGE_MS + 1, false, PICKER_MAX_AGE_MS);
    expect(foldersOn(useFolders.getState().byHost.h1, [], "h1")).toEqual(said);
    await second;
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("calls a computer late over what it said when it is slow or silent the next time, and keeps what it said", async () => {
    vi.useFakeTimers();
    const answers: Array<() => Promise<unknown>> = [() => Promise.resolve({ folders: said }), () => new Promise(() => {})];
    const source = { folders: () => (answers.shift() ?? (() => Promise.resolve(undefined)))() } as unknown as CodeSource;
    await useFolders.getState().load(source, "slow", [], 1_000);
    void useFolders.getState().load(source, "slow", [], 100_000, false, PICKER_MAX_AGE_MS);
    await vi.advanceTimersByTimeAsync(FOLDERS_SLOW_MS + 10);
    expect(lateOn(useFolders.getState().byHost.slow)).toBe(true);
    expect(foldersOn(useFolders.getState().byHost.slow, [], "slow")).toEqual(said);
  });
});

describe("a computer that was asked and did not answer", () => {
  it("is late whether its ask failed, ran out of time or was refused; an older Sylo that cannot say is not", async () => {
    const source = { folders: () => Promise.resolve({ folders: [], unanswered: true }) } as unknown as CodeSource;
    await useFolders.getState().load(source, "h1", [], 1_000);
    expect(lateOn(useFolders.getState().byHost.h1)).toBe(true);
    const old = { folders: () => Promise.resolve(undefined) } as unknown as CodeSource;
    await useFolders.getState().load(old, "h2", [], 1_000);
    expect(lateOn(useFolders.getState().byHost.h2)).toBe(false);
  });

  it("stays late when the ask that was out ends with no answer, and a later answer replaces it", async () => {
    vi.useFakeTimers();
    let end: (value: unknown) => void = () => {};
    const answers = [() => new Promise((resolve) => (end = resolve)), () => Promise.resolve({ folders: said })];
    const source = { folders: () => (answers.shift() ?? (() => Promise.resolve(undefined)))() } as unknown as CodeSource;
    const first = useFolders.getState().load(source, "late", [], 1_000);
    await vi.advanceTimersByTimeAsync(FOLDERS_SLOW_MS + 10);
    expect(lateOn(useFolders.getState().byHost.late)).toBe(true);
    end({ folders: [], unanswered: true });
    await first;
    expect(lateOn(useFolders.getState().byHost.late)).toBe(true);
    await useFolders.getState().load(source, "late", [], Date.now() + 1, true);
    expect(lateOn(useFolders.getState().byHost.late)).toBe(false);
    expect(foldersOn(useFolders.getState().byHost.late, [], "late")).toEqual(said);
  });
});
