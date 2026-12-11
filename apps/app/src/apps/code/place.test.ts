// Where a new session starts and what a session's next words switch it to: the folders each computer knows, the choices kept for the next one, and the
// model read from a session's own started line.
import { afterEach, describe, expect, it, vi } from "vitest";

import { runningOf, usePicks } from "./choices";
import { createFixture } from "./fixture";
import { KEPT_MS, OFF_KEPT_MS, recentOn, useFolders } from "./folders";
import { HARNESSES } from "./harness";
import type { Session } from "./model";

afterEach(() => {
  vi.useRealTimers();
  useFolders.getState().clear();
});

const claude = HARNESSES.claude;
const at = (folder: string, hostId: string, ago: number): Session => ({
  key: `${hostId}:${folder}:${ago}`,
  hostId,
  run: undefined,
  session: "00000000-0000-4000-8000-000000000001",
  folder,
  title: "t",
  state: "waiting",
  at: 1_000_000 - ago,
  harness: "claude",
});

describe("the folders of a computer", () => {
  it("are the folders of its listed sessions, newest first, when it cannot say", () => {
    const sessions = [at("~/a", "h1", 500), at("~/b", "h1", 100), at("~/a", "h1", 50), at("~/c", "h2", 10), at("/etc", "h1", 5), at("~", "h1", 4)];
    expect(recentOn(sessions, "h1").map((f) => f.path)).toEqual(["~/a", "~/b"]);
    expect(recentOn(sessions, "h2").map((f) => f.name)).toEqual(["c"]);
  });

  it("come from the computer when it says, and are read again only after a minute", async () => {
    const host = createFixture("two", { hold: true });
    const ask = vi.spyOn(host, "folders");
    await useFolders.getState().load(host, "host-pro", [], 1000);
    const first = useFolders.getState().byHost["host-pro"];
    expect(first).not.toBe("loading");
    expect(first !== undefined && first !== "loading" ? first.folders.map((f) => f.name) : []).toEqual(["Notes", "site", "portfolio"]);
    await useFolders.getState().load(host, "host-pro", [], 1000 + KEPT_MS - 1);
    expect(ask).toHaveBeenCalledTimes(1);
    await useFolders.getState().load(host, "host-pro", [], 1000 + KEPT_MS + 1);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("are read again within seconds while the computer says Remote is off there, so turning it on shows at once", async () => {
    const host = createFixture("remoteoff", { hold: true });
    const ask = vi.spyOn(host, "folders");
    const id = host.snapshot().hosts[0]?.id ?? "";
    await useFolders.getState().load(host, id, [], 1000);
    const first = useFolders.getState().byHost[id];
    expect(first !== undefined && first !== "loading" ? first.off : undefined).toBe(true);
    await useFolders.getState().load(host, id, [], 1000 + OFF_KEPT_MS - 1);
    expect(ask).toHaveBeenCalledTimes(1);
    await useFolders.getState().load(host, id, [], 1000 + OFF_KEPT_MS + 1);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(OFF_KEPT_MS).toBeLessThan(KEPT_MS);
  });

  it("fall back to the folders of the listed sessions when the computer cannot be asked", async () => {
    const host = { ...createFixture("two", { hold: true }), folders: undefined };
    await useFolders.getState().load(host, "host-bison", host.snapshot().sessions);
    const known = useFolders.getState().byHost["host-bison"];
    expect(known !== undefined && known !== "loading" ? known.from : "").toBe("recent");
  });
});

describe("the scripted host with two computers", () => {
  it("has both on, each with sessions and its own folders", async () => {
    const host = createFixture("two", { hold: true });
    const { hosts, sessions } = host.snapshot();
    expect(hosts.filter((h) => h.online).map((h) => h.label)).toEqual(["Bison", "MacBook Pro"]);
    expect(new Set(sessions.map((s) => s.hostId)).size).toBe(2);
    expect((await host.folders?.("host-bison"))?.folders.some((f) => f.path === "~/Developer/sylo-app")).toBe(true);
    expect((await host.folders?.("host-pro"))?.folders.some((f) => f.path === "~/Notes")).toBe(true);
  });

  it("lists each computer's folders most recently used first, the ones never used last", async () => {
    const host = createFixture("two", { hold: true });
    for (const id of ["host-bison", "host-pro"]) {
      const folders = (await host.folders?.(id))?.folders ?? [];
      const used = folders.filter((f) => f.at !== undefined).map((f) => f.at ?? 0);
      expect(used.length).toBeGreaterThan(1);
      expect(used).toEqual([...used].sort((a, b) => b - a));
      expect(folders.findIndex((f) => f.at === undefined)).toBeGreaterThanOrEqual(used.length);
    }
  });

  it("records the model the next words switched a session to", async () => {
    const host = createFixture("two", { hold: true });
    const waiting = host.snapshot().sessions.find((s) => s.run !== undefined && s.state === "working");
    expect(waiting).toBeDefined();
    if (!waiting) return;
    await host.send(waiting, "go on", { model: "haiku" });
    await host.send(waiting, "and again");
    expect(host.changes).toEqual([{ key: waiting.key, model: "haiku" }]);
  });
});

describe("what a session runs on", () => {
  it("is read from its latest started line", () => {
    const lines = [
      "started: model claude-opus-4-1, session s1, permissions default",
      "says: hello",
      "started: model claude-sonnet-4-5, session s1, permissions bypassPermissions",
      "says: again",
    ];
    expect(runningOf(lines, claude.parse)).toEqual({ model: "claude-sonnet-4-5" });
    expect(runningOf(["says: nothing yet"], claude.parse)).toEqual({});
  });

  it("follows each change the host says its program applied, the newest of each word winning", () => {
    const lines = [
      "started: model claude-opus-4-1, session s1, permissions default",
      "says: hello",
      "now: permissions acceptEdits",
      "now: model opus[1m]",
      "says: again",
      "now: permissions default",
    ];
    expect(runningOf(lines, claude.parse)).toEqual({ model: "opus[1m]" });
    expect(runningOf(lines.slice(0, 3), claude.parse)).toEqual({ model: "claude-opus-4-1" });
    // a word in the same line as another, and a line that holds none
    expect(runningOf(["now: model haiku\nsays: x"], claude.parse)).toEqual({ model: "haiku" });
  });

  it("keeps the pick for one session apart from another's, and clears it once the words went", () => {
    usePicks.getState().pick("a", { model: "haiku" });
    expect(usePicks.getState().by.a).toEqual({ model: "haiku" });
    expect(usePicks.getState().by.b).toBeUndefined();
    usePicks.getState().clear("a");
    expect(usePicks.getState().by.a).toBeUndefined();
  });

  it("drops a pick once the host says the session is so, and keeps one it does not match", () => {
    usePicks.getState().pick("s", { model: "haiku" });
    usePicks.getState().settle("s", { model: "opus" });
    expect(usePicks.getState().by.s).toEqual({ model: "haiku" });
    usePicks.getState().settle("s", { model: "haiku" });
    expect(usePicks.getState().by.s).toBeUndefined();
    usePicks.getState().pick("s", { model: "haiku" });
    usePicks.getState().drop("s", "model");
    expect(usePicks.getState().by.s).toBeUndefined();
  });
});
