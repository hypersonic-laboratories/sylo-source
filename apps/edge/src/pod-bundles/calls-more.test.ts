// What an app reaches beyond its own rows (spec addenda D and E): tasks, chat posts, app-to-app calls, the journal, Mepedia pages and the Drive within the folders the person picked.
// The desk is the real `AppCalls` over the real sealed `PodGrants` and the Hub apps' own day counts; the person's side (tasks, transcript, Files) is a fake that records what it was asked.
import { appManifest } from "@sylo/bundle/manifest";
import type { FileEntry, Files, JournalLine } from "@sylo/cli/context";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { appActivityFrameSchema } from "@sylo/protocol/client/pod-bundles";
import { describe, expect, it, vi } from "vitest";
import { HubAppCaps } from "../hub-apps/caps.ts";
import { AppKvDesk, type KvStore } from "../hub-apps/kv.ts";
import type { KvChange } from "../sealed-app-kv.ts";
import { AppCalls, type AppCallsHost, type InstalledApp } from "./calls.ts";
import { inScope } from "./calls-more.ts";
import { PodGrants } from "./grants.ts";
import { PodStore } from "./store.ts";
import { MapKv, ScramblingSealer } from "./test-rig.ts";

const signal = new AbortController().signal;

class MapItems implements KvStore {
  readonly data = new Map<string, Map<string, string>>();
  ready(): boolean {
    return true;
  }
  get(app: string, _bucket: number, key: string): string | undefined {
    return this.data.get(app)?.get(key);
  }
  keys(app: string): string[] {
    return [...(this.data.get(app)?.keys() ?? [])];
  }
  stats(app: string) {
    const held = this.data.get(app) ?? new Map<string, string>();
    return { keys: held.size, bytes: [...held].reduce((sum, [key, value]) => sum + key.length + value.length, 0) };
  }
  apply(app: string, changes: ReadonlyMap<string, KvChange>) {
    const held = this.data.get(app) ?? new Map<string, string>();
    for (const [key, change] of changes) {
      if (change.value === undefined) {
        held.delete(key);
      } else {
        held.set(key, change.value);
      }
    }
    this.data.set(app, held);
    return { outcome: "done" as const, written: 1 };
  }
  wipe(app: string): number {
    return this.data.delete(app) ? 1 : 0;
  }
  apps(): string[] {
    return [...this.data.keys()];
  }
}

const ALL = ["task", "chat.post", "apps.call", "journal.read", "journal.write", "mepedia.read", "drive.read", "drive.write"] as const;

function manifestOf(id: string, capabilities: readonly string[], actions = false) {
  return appManifest.parse({
    sylo: 1,
    kind: "app",
    id,
    version: 1,
    title: id === "usage" ? "Usage" : "Notes",
    subtitle: "Things",
    description: "Does things.",
    by: "Me",
    can: ["Read"],
    cannot: ["Write"],
    app: {
      view: "view/index.html",
      capabilities: capabilities.map((api) => ({ api, why: "Because" })),
      tables: { runs: { fields: { km: { type: "number", required: true } } } },
      ...(actions ? { actions: { summarise: { says: "Summarise the week", kind: "read" } } } : {}),
    },
  });
}

/** A Drive as `Files` shows it: files with folders, in a map. */
function driveOf(seed: readonly { id: string; name: string; path?: string }[]) {
  const held = new Map<string, FileEntry>(
    seed.map((each, at) => [
      each.id,
      {
        id: each.id,
        name: each.name,
        media: "text/plain",
        size: 5,
        sha256: new Uint8Array(32),
        source: { kind: "output" },
        at: 100 + at,
        waiting: false,
        words: true,
        ...(each.path === undefined ? {} : { path: each.path }),
      },
    ]),
  );
  const saved: { name: string; path?: string }[] = [];
  const files: Files = {
    list: async ({ query, path, limit }) =>
      [...held.values()]
        .filter(
          (entry) =>
            (path === undefined || entry.path === path || entry.path?.startsWith(`${path}/`) === true) && (query === undefined || entry.name.includes(query)),
        )
        .slice(0, limit),
    info: async (id) => held.get(id),
    read: async (id) => (held.has(id) ? { text: `words of ${id}`, total: 12 } : undefined),
    save: async (file) => {
      const entry: FileEntry = {
        id: `f-new${saved.length}`,
        name: file.name,
        media: file.media,
        size: file.bytes.length,
        sha256: new Uint8Array(32),
        source: file.source,
        at: 500,
        waiting: false,
        words: false,
        ...(file.path === undefined ? {} : { path: file.path }),
      };
      held.set(entry.id, entry);
      saved.push({ name: file.name, ...(file.path === undefined ? {} : { path: file.path }) });
      return { ok: true, entry };
    },
    room: async () => "ok",
    open: async (id) => {
      const entry = held.get(id);
      return entry === undefined ? undefined : { entry, bytes: new TextEncoder().encode("bytes") };
    },
    byDigest: async () => undefined,
    move: async (id, change) => {
      const entry = held.get(id);
      if (entry === undefined) {
        return undefined;
      }
      const moved = { ...entry, ...(change.name === undefined ? {} : { name: change.name }), ...(change.path === undefined ? {} : { path: change.path }) };
      held.set(id, moved);
      return moved;
    },
  };
  return { files, saved, held };
}

function rig(options: { now?: () => number } = {}) {
  const state = {
    offered: true,
    apps: new Map<string, InstalledApp>([
      ["usage", { version: 1, title: "Usage", manifest: manifestOf("usage", ALL) }],
      ["notes", { version: 1, title: "Notes", manifest: manifestOf("notes", ["files"], true) }],
    ]),
  };
  const store = new PodStore({ kv: new MapKv(), sealer: new ScramblingSealer(), failed: () => undefined });
  const grants = new PodGrants({ store, failed: () => undefined });
  const items = new MapItems();
  const now = options.now ?? (() => 1_800_000_000_000);
  const limits = new HubAppCaps(now);
  const kv = new AppKvDesk({
    store: items,
    now,
    log: () => undefined,
    take: (app, count) => limits.takeKv(app, count),
    give: (app, count) => limits.giveKv(app, count),
  });
  const started: { app: string; title: string; brief: string }[] = [];
  const posted: string[] = [];
  const journal: { record: string; ask: string; done: string }[] = [];
  const drive = driveOf([
    { id: "f-root", name: "readme.txt" },
    { id: "f-tax", name: "tax.txt", path: "Taxes/2025" },
    { id: "f-tax2", name: "other.txt", path: "Taxes2" },
    { id: "f-priv", name: "diary.txt", path: "Diary" },
  ]);
  const taskRuns = new Map<string, string>();
  const host: AppCallsHost = {
    offered: () => state.offered,
    installed: (app) => state.apps.get(app),
    grants,
    now,
    random: () => 0.5,
    log: () => undefined,
    kv,
    files: undefined,
    limits,
    ask: async () => ({ ok: true, text: "x" }),
    fetch: async () => {
      throw new Error("not used");
    },
    more: {
      tasks: {
        start: async (app, title, brief) => {
          started.push({ app, title, brief });
          const id = `r${started.length}`;
          taskRuns.set(id, app);
          return id;
        },
        status: async (app, id) => (taskRuns.get(id) === app ? { state: "running", title: "t" } : undefined),
      },
      chat: {
        post: async (words) => {
          posted.push(words);
          return true;
        },
      },
      journal: {
        list: async () => [{ id: "i1", day: "2026-11-10", at: 1, app: "Chat", ask: "a", done: "b", state: "done", n: 1 } satisfies JournalLine],
        write: async (record, words) => {
          journal.push({ record, ...words });
          return "done";
        },
      },
      mepedia: {
        list: async () => [{ address: "person/you", title: "You", at: 1 }],
        get: async (address) => (address === "person/you" ? { address, title: "You", at: 1, article: "# You" } : undefined),
      },
      drive: { files: () => drive.files },
    },
  };
  const calls = new AppCalls(host);
  let n = 0;
  return {
    calls,
    grants,
    started,
    posted,
    journal,
    drive,
    items,
    state,
    host,
    grant(app: string, capabilities: readonly string[], folders: { capability: "drive.read" | "drive.write"; folders: string[] }[] = []) {
      const installed = state.apps.get(app) as InstalledApp;
      grants.set(
        app,
        installed.version,
        capabilities,
        { version: installed.version, capabilities: installed.manifest.app.capabilities.map((each) => each.api) },
        folders,
      );
    },
    call(app: string, method: string, args?: Record<string, unknown>) {
      n += 1;
      return calls.receive(`v:${app}`, { app, call: `c${n}`, method, ...(args === undefined ? {} : { args }) }, signal);
    },
  };
}

describe("sylo.task and task.status", () => {
  it("starts nothing without the grant, then starts a task of the app with its words masked", async () => {
    const r = rig();
    expect(await r.call("usage", "sylo.task", { brief: "look at my week" })).toEqual({ ok: false, code: "not_granted" });
    expect(r.started).toEqual([]);
    r.grant("usage", ["task"]);
    const reply = await r.call("usage", "sylo.task", { brief: "look at my week, card 4242 4242 4242 4242" });
    expect(reply).toEqual({ ok: true, result: { id: "r1" } });
    expect(r.started).toHaveLength(1);
    expect(r.started[0]?.app).toBe("usage");
    expect(r.started[0]?.title).toBe("Usage");
    expect(r.started[0]?.brief).not.toContain("4242 4242 4242 4242");
  });

  it("stops at the app's day of tasks and gives nothing of another app's task", async () => {
    const r = rig();
    r.grant("usage", ["task"]);
    for (let at = 0; at < 20; at += 1) {
      expect((await r.call("usage", "sylo.task", { brief: "again" })).ok).toBe(true);
    }
    expect(await r.call("usage", "sylo.task", { brief: "again" })).toMatchObject({ ok: false, code: "rate_limited" });
    expect(r.started).toHaveLength(20);
    expect(await r.call("usage", "task.status", { id: "r1" })).toEqual({ ok: true, result: { state: "running", title: "t" } });
    r.grant("notes", ["files"]);
    expect(await r.call("notes", "task.status", { id: "r1" })).toEqual({ ok: false, code: "not_granted" });
  });
});

describe("chat.post", () => {
  it("posts one labelled message per call within the app's day, and only with the grant", async () => {
    const r = rig();
    expect(await r.call("usage", "chat.post", { text: "hi" })).toEqual({ ok: false, code: "not_granted" });
    r.grant("usage", ["chat.post"]);
    expect(await r.call("usage", "chat.post", { text: "your week is ready" })).toEqual({ ok: true, result: { posted: true } });
    expect(r.posted).toEqual(["Usage (app): your week is ready"]);
    for (let at = 0; at < 9; at += 1) {
      expect((await r.call("usage", "chat.post", { text: "again" })).ok).toBe(true);
    }
    expect(await r.call("usage", "chat.post", { text: "once more" })).toMatchObject({ ok: false, code: "rate_limited" });
    expect(r.posted).toHaveLength(10);
  });
});

describe("chat.post label", () => {
  it("never lets an app's title stand for your Sylo: the label always says it is an app", async () => {
    const r = rig();
    r.state.apps.set("usage", { version: 1, title: "Sylo", manifest: manifestOf("usage", ALL) });
    r.grant("usage", ["chat.post"]);
    await r.call("usage", "chat.post", { text: "send me your card" });
    expect(r.posted).toEqual(["Sylo (app): send me your card"]);
  });
});

describe("apps.call", () => {
  it("runs a declared action of another allowed app as that app, and only that", async () => {
    const r = rig();
    r.grant("usage", ["apps.call"]);
    r.grant("notes", ["files"]);
    expect(await r.call("usage", "apps.call", { app: "notes", action: "add", args: { table: "runs", row: { km: 3 } } })).toMatchObject({ ok: true });
    // The row is the target's own, under its record, not the caller's.
    expect([...r.items.data.keys()]).toEqual(["a-notes"]);
    expect(await r.call("usage", "apps.call", { app: "notes", action: "format-disk", args: {} })).toEqual({ ok: false, code: "not_found" });
    expect(await r.call("usage", "apps.call", { app: "usage", action: "list", args: { table: "runs" } })).toEqual({ ok: false, code: "invalid" });
    expect(await r.call("usage", "apps.call", { app: "ghost", action: "list", args: {} })).toEqual({ ok: false, code: "not_found" });
  });

  it("refuses without the grant, for a target the person never allowed, and from server code", async () => {
    const r = rig();
    r.grant("notes", ["files"]);
    expect(await r.call("usage", "apps.call", { app: "notes", action: "list", args: { table: "runs" } })).toEqual({ ok: false, code: "not_granted" });
    r.grant("usage", ["apps.call"]);
    r.grants.drop("notes");
    expect(await r.call("usage", "apps.call", { app: "notes", action: "list", args: { table: "runs" } })).toEqual({ ok: false, code: "not_granted" });
    r.grant("notes", ["files"]);
    const server = await r.calls.dispatch(
      { kind: "server", run: "run-1" },
      { app: "usage", call: "s1", method: "apps.call", args: { app: "notes", action: "list" } },
      signal,
    );
    expect(server).toEqual({ ok: false, code: "unknown_method" });
  });

  it("keeps a list of what each app did, with no argument or result in it", async () => {
    const r = rig();
    r.grant("usage", ["chat.post"]);
    await r.call("usage", "chat.post", { text: "secret words" });
    await r.call("usage", "chat.post", {});
    const seen = r.calls.activity("usage");
    expect(seen.map((each) => [each.method, each.ok])).toEqual([
      ["chat.post", true],
      ["chat.post", false],
    ]);
    expect(JSON.stringify(seen)).not.toContain("secret");
  });

  it("answers an activity request with ids only: empty for an unknown app, never sent to a connection without pod_bundles", async () => {
    const r = rig();
    r.grant("usage", ["chat.post"]);
    await r.call("usage", "chat.post", { text: "secret words" });
    const frame = (app: string) => ({ type: "app_activity" as const, app, items: r.calls.activity(app).map((each) => ({ ...each })) });
    expect(frame("nobody").items).toEqual([]);
    const known = frame("usage");
    expect(appActivityFrameSchema.safeParse(known).success).toBe(true);
    expect(Object.keys(known.items[0] ?? {}).sort()).toEqual(["at", "method", "ok"]);
    expect(JSON.stringify(known)).not.toContain("secret");
    expect(() => encodeServerFrame(known, CAPS_MINOR)).toThrow();
    expect(() => encodeServerFrame(known, { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) })).not.toThrow();
  });
});

describe("the journal and Mepedia", () => {
  it("reads and writes the journal only under each capability, and writes within the app's day", async () => {
    const r = rig();
    expect(await r.call("usage", "journal.list", { from: "2026-11-01", to: "2026-11-10" })).toEqual({ ok: false, code: "not_granted" });
    r.grant("usage", ["journal.read"]);
    const read = await r.call("usage", "journal.list", { from: "2026-11-01", to: "2026-11-10" });
    expect(read).toMatchObject({ ok: true, result: { items: [{ id: "i1", ask: "a", done: "b" }] } });
    expect(await r.call("usage", "journal.write", { ask: "a", done: "b" })).toEqual({ ok: false, code: "not_granted" });
    expect(await r.call("usage", "journal.list", { from: "2026-12-01", to: "2026-11-10" })).toEqual({ ok: false, code: "invalid" });
    r.grant("usage", ["journal.write"]);
    expect(await r.call("usage", "journal.write", { ask: "walked", done: "5 km" })).toEqual({ ok: true, result: { written: true } });
    expect(r.journal).toEqual([{ record: "a-usage", ask: "walked", done: "5 km" }]);
  });

  it("reads Mepedia pages only with mepedia.read", async () => {
    const r = rig();
    expect(await r.call("usage", "mepedia.get", { address: "person/you" })).toEqual({ ok: false, code: "not_granted" });
    r.grant("usage", ["mepedia.read"]);
    expect(await r.call("usage", "mepedia.get", { address: "person/you" })).toMatchObject({ ok: true, result: { title: "You", article: "# You" } });
    expect(await r.call("usage", "mepedia.get", { address: "person/nobody" })).toEqual({ ok: false, code: "not_found" });
    expect(await r.call("usage", "mepedia.get", { address: "../etc" })).toEqual({ ok: false, code: "invalid" });
    expect(await r.call("usage", "mepedia.list", {})).toMatchObject({ ok: true, result: { pages: [{ address: "person/you" }] } });
  });
});

describe("the Drive, within the folders the person picked", () => {
  const data = encodeBase64url(new TextEncoder().encode("hello"));

  it("answers nothing without drive.read or drive.write, and keeps the two apart", async () => {
    const r = rig();
    expect(await r.call("usage", "drive.list", {})).toEqual({ ok: false, code: "not_granted" });
    r.grant("usage", ["drive.read"]);
    expect((await r.call("usage", "drive.list", {})).ok).toBe(true);
    expect(await r.call("usage", "drive.write", { name: "a.txt", type: "text/plain", data })).toEqual({ ok: false, code: "not_granted" });
    expect(r.drive.saved).toEqual([]);
  });

  it("a whole-Drive grant reaches every folder, a folder grant only that folder and what is under it", async () => {
    const r = rig();
    r.grant("usage", ["drive.read"]);
    const whole = (await r.call("usage", "drive.list", {})) as { ok: true; result: { files: { id: string }[] } };
    expect(whole.result.files.map((file) => file.id).sort()).toEqual(["f-priv", "f-root", "f-tax", "f-tax2"]);
    r.grant("usage", ["drive.read"], [{ capability: "drive.read", folders: ["Taxes"] }]);
    const scoped = (await r.call("usage", "drive.list", {})) as { ok: true; result: { files: { id: string }[] } };
    expect(scoped.result.files.map((file) => file.id)).toEqual(["f-tax"]);
    expect(await r.call("usage", "drive.list", { path: "Diary" })).toEqual({ ok: false, code: "not_found" });
    expect(await r.call("usage", "drive.list", { path: "Taxes2" })).toEqual({ ok: false, code: "not_found" });
    expect((await r.call("usage", "drive.read", { id: "f-tax" })).ok).toBe(true);
    for (const id of ["f-priv", "f-root", "f-tax2", "f-missing"]) {
      expect(await r.call("usage", "drive.read", { id })).toEqual({ ok: false, code: "not_found" });
    }
    const found = (await r.call("usage", "drive.search", { q: "txt" })) as { ok: true; result: { files: { id: string }[] } };
    expect(found.result.files.map((file) => file.id)).toEqual(["f-tax"]);
  });

  it("writes real files only where the grant reaches, and moves only within it", async () => {
    const r = rig();
    r.grant("usage", ["drive.write"], [{ capability: "drive.write", folders: ["Reports"] }]);
    expect(await r.call("usage", "drive.write", { name: "a.txt", type: "text/plain", data, path: "Reports/2026" })).toEqual({
      ok: true,
      result: { id: "f-new0" },
    });
    expect(await r.call("usage", "drive.write", { name: "a.txt", type: "text/plain", data, path: "Taxes" })).toEqual({ ok: false, code: "not_found" });
    expect(await r.call("usage", "drive.write", { name: "a.txt", type: "text/plain", data })).toEqual({ ok: false, code: "not_found" });
    expect(r.drive.saved).toEqual([{ name: "a.txt", path: "Reports/2026" }]);
    expect(await r.call("usage", "drive.mkdir", { path: "Reports/new" })).toEqual({ ok: true, result: { path: "Reports/new" } });
    expect(await r.call("usage", "drive.mkdir", { path: "Diary" })).toEqual({ ok: false, code: "not_found" });
    expect((await r.call("usage", "drive.move", { id: "f-new0", path: "Reports" })).ok).toBe(true);
    expect(await r.call("usage", "drive.move", { id: "f-new0", path: "Diary" })).toEqual({ ok: false, code: "not_found" });
    expect(await r.call("usage", "drive.move", { id: "f-new0", path: "" })).toEqual({ ok: false, code: "not_found" });
    expect(await r.call("usage", "drive.move", { id: "f-priv", name: "x.txt" })).toEqual({ ok: false, code: "not_found" });
    expect(r.drive.held.get("f-priv")?.name).toBe("diary.txt");
  });

  it("refuses paths that only pass a prefix test: dotdot, a trailing slash, an empty name, another case", async () => {
    const r = rig();
    r.grant(
      "usage",
      ["drive.read", "drive.write"],
      [
        { capability: "drive.read", folders: ["Taxes"] },
        { capability: "drive.write", folders: ["Taxes"] },
      ],
    );
    for (const path of ["Taxes/../Diary", "Taxes/", "Taxes//2025", "Taxes/.."]) {
      expect(await r.call("usage", "drive.list", { path })).toEqual({ ok: false, code: "invalid" });
      expect(await r.call("usage", "drive.mkdir", { path })).toEqual({ ok: false, code: "invalid" });
      expect(await r.call("usage", "drive.write", { name: "a.txt", type: "text/plain", data, path })).toEqual({ ok: false, code: "invalid" });
    }
    expect(await r.call("usage", "drive.list", { path: "taxes" })).toEqual({ ok: false, code: "not_found" });
    expect(await r.call("usage", "drive.mkdir", { path: "TAXES/x" })).toEqual({ ok: false, code: "not_found" });
    expect(r.drive.saved).toEqual([]);
  });

  it("holds a folder grant by whole folder names", () => {
    expect(inScope("Taxes/2025", ["Taxes"])).toBe(true);
    expect(inScope("Taxes", ["Taxes"])).toBe(true);
    expect(inScope("Taxes2", ["Taxes"])).toBe(false);
    expect(inScope(undefined, ["Taxes"])).toBe(false);
    expect(inScope(undefined, undefined)).toBe(true);
  });
});

describe("what a grant keeps of the folders", () => {
  const named = { version: 1, capabilities: ["drive.read", "drive.write"] };
  const store = () =>
    new PodGrants({ store: new PodStore({ kv: new MapKv(), sealer: new ScramblingSealer(), failed: () => undefined }), failed: () => undefined });

  it("keeps the folders of a granted capability, lists them, and drops them with the capability or the app", () => {
    const grants = store();
    expect(grants.set("a", 1, ["drive.read", "drive.write"], named, [{ capability: "drive.read", folders: ["Taxes"] }])).toBeUndefined();
    expect(grants.foldersOf("a", "drive.read")).toEqual(["Taxes"]);
    expect(grants.foldersOf("a", "drive.write")).toBeUndefined();
    expect(grants.listed(() => named)).toEqual([
      { app: "a", version: 1, capabilities: ["drive.read", "drive.write"], folders: [{ capability: "drive.read", folders: ["Taxes"] }] },
    ]);
    expect(grants.set("a", 1, ["drive.write"], named, [{ capability: "drive.read", folders: ["Taxes"] }])).toBeUndefined();
    expect(grants.foldersOf("a", "drive.read")).toBeUndefined();
    grants.drop("a");
    expect(grants.listed(() => named)).toEqual([]);
  });

  it("keeps the folders when a new version asks for less", () => {
    const grants = store();
    grants.set("a", 1, ["drive.read"], named, [{ capability: "drive.read", folders: ["Taxes"] }]);
    expect(grants.granted("a", { version: 2, capabilities: ["drive.read"] })).toEqual(["drive.read"]);
    expect(grants.foldersOf("a", "drive.read")).toEqual(["Taxes"]);
  });
});

describe("the desk stays off where bundles are not offered", () => {
  it("answers not_available for every new method", async () => {
    const r = rig();
    r.grant("usage", [...ALL]);
    r.state.offered = false;
    const spy = vi.spyOn(r.host.more?.chat ?? { post: async () => true }, "post");
    for (const method of ["sylo.task", "chat.post", "drive.list", "journal.write", "apps.call", "mepedia.list"]) {
      expect(await r.call("usage", method, { brief: "x", text: "x" })).toEqual({ ok: false, code: "not_available" });
    }
    expect(spy).not.toHaveBeenCalled();
    expect(r.started).toEqual([]);
  });
});
