// biome-ignore-all lint/style/useNamingConvention: `$secret` is the wire name of a key marker
// The app-call desk (spec 2.4, invariants 1 to 3 and 15): the order of its checks, that nothing runs for a capability the person did not grant or outside lab, what each method
// reaches, and the rate. The saved items are the Hub apps' real `AppKvDesk` over a store of the test's own; the grants are the real sealed `PodGrants`.
import { API } from "@sylo/bundle/api";
import { appManifest } from "@sylo/bundle/manifest";
import { CommandError } from "@sylo/cli/command";
import type { HostAnswer } from "@sylo/cli/context";
import type { GuardedFetch } from "@sylo/cli/guarded-fetch";
import { describe, expect, it, vi } from "vitest";
import type { AppAiResult } from "../hub-apps/ai.ts";
import { HubAppCaps } from "../hub-apps/caps.ts";
import { AppKvDesk, type KvStore } from "../hub-apps/kv.ts";
import type { KvChange } from "../sealed-app-kv.ts";
import {
  AppCalls,
  type AppCallsHost,
  type AppHosts,
  type InstalledApp,
  SELF_TEST_READS,
  type SelfTest,
  VIEW_CALLS_A_SECOND,
  VIEW_CALLS_IN_FLIGHT,
} from "./calls.ts";
import { PodGrants } from "./grants.ts";
import { hostFetchProgram } from "./host-fetch.ts";
import { SERVER_WORDS } from "./limits.ts";
import { NET_CALLS_A_DAY, NET_CALLS_A_MINUTE, NET_TEXT_MAX, NetRefusal } from "./net.ts";
import type { RunReply } from "./runs.ts";
import { AppSecrets } from "./secrets.ts";
import { PodStore } from "./store.ts";
import { TableRefusal } from "./tables.ts";
import { MapKv, ScramblingSealer } from "./test-rig.ts";

const signal = new AbortController().signal;

/** A saved-items store held in a map, with the room checks the real one has left to the caller. */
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

function manifestOf(capabilities: readonly { api: string; why: string; origins?: string[] }[], version = 1) {
  return appManifest.parse({
    sylo: 1,
    kind: "app",
    id: "usage",
    version,
    title: "Usage",
    subtitle: "Limits",
    description: "Shows limits.",
    by: "Me",
    can: ["Read"],
    cannot: ["Write"],
    app: { view: "view/index.html", capabilities, tables: { runs: { fields: { km: { type: "number", required: true }, note: { type: "text", max: 40 } } } } },
  });
}

interface Rig {
  readonly calls: AppCalls;
  readonly grants: PodGrants;
  readonly items: MapItems;
  readonly host: { offered: boolean; installed: InstalledApp | undefined };
  readonly ask: ReturnType<typeof vi.fn>;
  readonly hostCalls: { hostId: string; op: string; args: Record<string, unknown>; key: string }[];
  readonly log: ReturnType<typeof vi.fn>;
  grant(...capabilities: string[]): void;
}

let seed = 0.1;

function rig(
  options: {
    answer?: (op: string, args: Record<string, unknown>) => HostAnswer | Promise<HostAnswer>;
    thrown?: unknown;
    fetched?: GuardedFetch;
    rows?: AppHosts["rows"];
    zone?: string;
    at?: number;
    runs?: AppCallsHost["runs"];
  } = {},
): Rig {
  const state = {
    offered: true,
    installed: {
      version: 1,
      title: "Usage",
      manifest: manifestOf([
        { api: "ai", why: "Ask" },
        { api: "host.fetch", why: "Read" },
        { api: "host.exec", why: "Run" },
        { api: "net", why: "Look", origins: ["https://example.com"] },
      ]),
    } as InstalledApp | undefined,
  };
  const store = new PodStore({ kv: new MapKv(), sealer: new ScramblingSealer(), failed: () => undefined });
  const grants = new PodGrants({ store, failed: () => undefined });
  const items = new MapItems();
  const now = () => options.at ?? 1_800_000_000_000;
  const limits = new HubAppCaps(now);
  const log = vi.fn();
  const kv = new AppKvDesk({ store: items, now, log, take: (app, count) => limits.takeKv(app, count), give: (app, count) => limits.giveKv(app, count) });
  const ask = vi.fn(async (): Promise<AppAiResult> => ({ ok: true, text: "an answer" }));
  const hostCalls: Rig["hostCalls"] = [];
  const hosts: AppHosts = {
    rows: options.rows ?? (() => [{ id: "mac-1", name: "Bison", state: "online", ops: ["code_exec", "files_list", "files_read", "files_find"] }]),
    preferred: () => undefined,
    call: async (hostId, op, args, _signal, key) => {
      hostCalls.push({ hostId, op, args, key });
      if (options.thrown !== undefined) {
        throw options.thrown;
      }
      return options.answer?.(op, args) ?? { outcome: "done", text: "ok" };
    },
  };
  const host: AppCallsHost = {
    offered: () => state.offered,
    installed: (app) => (app === "usage" ? state.installed : undefined),
    grants,
    now,
    ...(options.zone === undefined ? {} : { zone: () => options.zone }),
    random: () => {
      seed = (seed + 0.0173) % 1;
      return seed;
    },
    log,
    kv,
    files: undefined,
    limits,
    ask,
    fetch:
      options.fetched ??
      (async () => ({
        url: "https://example.com/",
        status: 200,
        contentType: "application/json",
        body: new TextEncoder().encode('{"a":1}'),
        truncated: false,
      })),
    hosts,
    ...(options.runs === undefined ? {} : { runs: options.runs }),
  };
  const calls = new AppCalls(host);
  return {
    calls,
    grants,
    items,
    host: state as Rig["host"],
    ask,
    hostCalls,
    log,
    grant: (...capabilities) => {
      const installed = state.installed as InstalledApp;
      grants.set("usage", installed.version, capabilities, {
        version: installed.version,
        capabilities: installed.manifest.app.capabilities.map((each) => each.api),
      });
    },
  };
}

let n = 0;
function call(r: Rig, method: string, args?: Record<string, unknown>, view = "v1:usage", app = "usage") {
  n += 1;
  return r.calls.receive(view, { app, call: `c${n}`, method, ...(args === undefined ? {} : { args }) }, signal);
}

describe("the checks, in their order", () => {
  it("refuses everything outside lab, before the app or the method is looked at", async () => {
    const r = rig();
    r.grant("ai");
    r.host.offered = false;
    expect(await call(r, "ai.ask", { prompt: "hi" })).toEqual({ ok: false, code: "not_available" });
    expect(await call(r, "nope.nope")).toEqual({ ok: false, code: "not_available" });
    expect(r.ask).not.toHaveBeenCalled();
    expect(r.items.data.size).toBe(0);
  });

  it("refuses an app that is not installed", async () => {
    const r = rig();
    expect(await call(r, "kv.get", { key: "a" }, "v1:ghost", "ghost")).toEqual({ ok: false, code: "not_available" });
  });

  it("refuses a method the API does not name, and a method the device answers itself", async () => {
    const r = rig();
    expect(await call(r, "os.system")).toEqual({ ok: false, code: "unknown_method" });
    expect(await call(r, "ui.toast", { text: "x" })).toEqual({ ok: false, code: "unknown_method" });
  });

  it("answers no capability without a grant: nothing runs, then with the grant the handler runs", async () => {
    const r = rig();
    expect(await call(r, "ai.ask", { prompt: "hi" })).toEqual({ ok: false, code: "not_granted" });
    expect(await call(r, "host.fetch", { url: "http://127.0.0.1:4317/x" })).toEqual({ ok: false, code: "not_granted" });
    expect(r.ask).not.toHaveBeenCalled();
    expect(r.hostCalls).toEqual([]);
    r.grant("ai");
    expect(await call(r, "ai.ask", { prompt: "hi" })).toEqual({ ok: true, result: { text: "an answer" } });
    expect(r.ask).toHaveBeenCalledTimes(1);
    // A granted capability is no other: ai does not open host.fetch.
    expect(await call(r, "host.fetch", { url: "http://127.0.0.1:4317/x" })).toEqual({ ok: false, code: "not_granted" });
  });

  it("holds a grant to what the installed manifest names, whatever was stored", async () => {
    const r = rig();
    const store = new PodStore({ kv: new MapKv(), sealer: new ScramblingSealer(), failed: () => undefined });
    store.keepGrants({ v: 1, apps: { usage: { version: 1, capabilities: ["host.exec", "ai"] } } });
    const stored = new PodGrants({ store, failed: () => undefined });
    expect(stored.granted("usage", { version: 1, capabilities: ["ai"] })).toEqual(["ai"]);
    expect(r.grants.set("usage", 1, ["host.exec"], { version: 1, capabilities: ["ai"] })).toBe("not_named");
    expect(r.grants.set("usage", 2, ["ai"], { version: 1, capabilities: ["ai"] })).toBe("version_mismatch");
  });

  it("answers context with the person's day in their zone across a UTC midnight, and in UTC with no zone", async () => {
    const at = Date.UTC(2026, 10, 14, 5, 45);
    const zoned = rig({ zone: "America/Los_Angeles", at });
    expect(await call(zoned, "context")).toEqual({ ok: true, result: { timeZone: "America/Los_Angeles", today: "2026-11-13", now: at } });
    expect(await call(rig({ at }), "context")).toEqual({ ok: true, result: { timeZone: "UTC", today: "2026-11-14", now: at } });
  });

  it("keeps the kind and the first 160 characters of a view report's message, masked, in memory only: never in a log, never past a replaced bundle", async () => {
    const r = rig();
    const token = `sk_live_${"ab12".repeat(8)}`;
    await call(r, "view.report", { kind: "exception", message: `TypeError: cannot read x ${token} ${"y".repeat(400)}` });
    const first = r.calls.viewReport("usage");
    expect(first).toMatchObject({ kind: "exception", count: 1 });
    expect(first?.message.length).toBeLessThanOrEqual(160);
    expect(first?.message).toContain("TypeError: cannot read x");
    expect(first?.message).not.toContain(token);
    await call(r, "view.report", { kind: "something else" });
    expect(r.calls.viewReport("usage")).toMatchObject({ kind: "exception", count: 2, message: "" });
    const lines = r.log.mock.calls.filter((each: unknown[]) => each[0] === "podapp.view");
    expect(lines).toHaveLength(2);
    expect(JSON.stringify(lines)).not.toContain("TypeError");
    expect(r.calls.viewReport("usage", "another-hash")).toBeUndefined();
  });

  it("does not carry net to a version that lists an origin the person was not shown", () => {
    const r = rig();
    const shown = { version: 1, capabilities: ["net"], origins: ["https://a.example.com"] };
    r.grants.set("usage", 1, ["net"], shown);
    expect(r.grants.granted("usage", { version: 2, capabilities: ["net"], origins: ["https://a.example.com"] })).toEqual(["net"]);
    r.grants.set("usage", 2, ["net"], { version: 2, capabilities: ["net"], origins: ["https://a.example.com"] });
    expect(r.grants.granted("usage", { version: 3, capabilities: ["net"], origins: ["https://a.example.com", "https://b.example.com"] })).toEqual([]);
    expect(r.grants.listed(() => ({ version: 3, capabilities: ["net"], origins: ["https://a.example.com", "https://b.example.com"] }))).toEqual([]);
  });

  it("keeps the intersection when a version asks for less, and does not grant again what a later version re-adds", () => {
    const r = rig();
    r.grant("ai", "host.fetch");
    expect(r.grants.granted("usage", { version: 2, capabilities: ["ai"] })).toEqual(["ai"]);
    expect(r.grants.granted("usage", { version: 3, capabilities: ["ai", "host.fetch"] })).toEqual(["ai"]);
  });

  it("takes a grant away with the smaller set, and with the app", () => {
    const r = rig();
    const named = { version: 1, capabilities: ["ai", "host.fetch"] };
    r.grants.set("usage", 1, ["ai", "host.fetch"], named);
    expect(r.grants.set("usage", 1, ["ai"], named)).toBeUndefined();
    expect(r.grants.granted("usage", named)).toEqual(["ai"]);
    r.grants.drop("usage");
    expect(r.grants.granted("usage", named)).toEqual([]);
  });

  it("holds a server-side caller to the same checks", async () => {
    const r = rig();
    const reply = await r.calls.dispatch({ kind: "server", run: "run-1" }, { app: "usage", call: "s1", method: "ai.ask", args: { prompt: "x" } }, signal);
    expect(reply).toEqual({ ok: false, code: "not_granted" });
    r.host.offered = false;
    expect(await r.calls.dispatch({ kind: "server", run: "run-1" }, { app: "usage", call: "s2", method: "kv.get", args: { key: "a" } }, signal)).toEqual({
      ok: false,
      code: "not_available",
    });
  });
});

describe("the rate", () => {
  it("answers the 51st call in a second rate_limited with the seconds to wait, and counts each view alone", async () => {
    const r = rig();
    for (let i = 0; i < VIEW_CALLS_A_SECOND; i += 1) {
      expect((await call(r, "kv.get", { key: "a" })).ok).toBe(true);
    }
    expect(await call(r, "kv.get", { key: "a" })).toEqual({ ok: false, code: "rate_limited", retryAfter: 1 });
    expect((await call(r, "kv.get", { key: "a" }, "v2:usage")).ok).toBe(true);
  });

  it("answers the 33rd call under way too_many_calls", async () => {
    const r = rig();
    r.grant("ai");
    const held: (() => void)[] = [];
    r.ask.mockImplementation(() => new Promise<AppAiResult>((resolve) => held.push(() => resolve({ ok: true, text: "x" }))));
    const under = Array.from({ length: VIEW_CALLS_IN_FLIGHT }, () => call(r, "ai.ask", { prompt: "p" }));
    await vi.waitFor(() => expect(held.length).toBe(VIEW_CALLS_IN_FLIGHT));
    expect(await call(r, "ai.ask", { prompt: "p" })).toEqual({ ok: false, code: "too_many_calls" });
    for (const done of held) {
      done();
    }
    expect((await Promise.all(under)).every((reply) => reply.ok)).toBe(true);
  });
});

describe("the app's own tables and saved items", () => {
  it("keeps rows of a declared table under the app's record id and answers them newest first", async () => {
    const r = rig();
    const first = await call(r, "db.add", { table: "runs", row: { km: 5, note: "easy" } });
    expect(first.ok).toBe(true);
    expect(r.items.data.has("a-usage")).toBe(true);
    const listed = await call(r, "db.list", { table: "runs" });
    expect(listed).toMatchObject({ ok: true, result: { rows: [{ km: 5, note: "easy" }] } });
    const id = (first as { result: { id: string } }).result.id;
    expect(await call(r, "db.update", { table: "runs", id, changes: { km: 6 } })).toEqual({ ok: true, result: { id } });
    expect(await call(r, "db.get", { table: "runs", id })).toMatchObject({ ok: true, result: { id, km: 6, note: "easy" } });
    expect(await call(r, "db.remove", { table: "runs", id })).toEqual({ ok: true, result: { id } });
    expect(await call(r, "db.get", { table: "runs", id })).toEqual({ ok: true, result: null });
  });

  it("refuses a table or a field the manifest does not declare, and a row missing a required field", async () => {
    const r = rig();
    expect(await call(r, "db.add", { table: "secrets", row: { a: 1 } })).toEqual({ ok: false, code: "invalid" });
    expect(await call(r, "db.add", { table: "runs", row: { km: "far" } })).toEqual({ ok: false, code: "invalid" });
    expect(await call(r, "db.add", { table: "runs", row: { note: "no km" } })).toEqual({ ok: false, code: "invalid" });
    expect(await call(r, "db.add", { table: "runs", row: { km: 1, extra: 1 } })).toEqual({ ok: false, code: "invalid" });
    expect(r.items.data.get("a-usage")?.size ?? 0).toBe(0);
  });

  it("runs the generated actions through app.call and refuses an action the table does not have", async () => {
    const r = rig();
    expect((await call(r, "app.call", { action: "add", args: { table: "runs", row: { km: 3, note: "park loop" } } })).ok).toBe(true);
    expect(await call(r, "app.call", { action: "search", args: { table: "runs", q: "park" } })).toMatchObject({ ok: true, result: { rows: [{ km: 3 }] } });
    expect(await call(r, "app.call", { action: "list", args: { table: "runs" } })).toMatchObject({ ok: true, result: { rows: [{ km: 3 }] } });
    expect(await call(r, "app.call", { action: "refresh" })).toEqual({ ok: false, code: "not_found" });
  });

  it("lets a piece of Sylo's work run an action of the app, and still keeps the app's own function from calling one", async () => {
    const r = rig();
    const work = { kind: "work", run: "turn:t1" } as const;
    const ask = (caller: Parameters<typeof r.calls.dispatch>[0], args: Record<string, unknown>) =>
      r.calls.dispatch(caller, { app: "usage", call: "w1", method: "app.call", args }, signal);
    expect((await ask(work, { action: "add", args: { table: "runs", row: { km: 4, note: "morning" } } })).ok).toBe(true);
    expect(await ask(work, { action: "list", args: { table: "runs" } })).toMatchObject({ ok: true, result: { rows: [{ km: 4 }] } });
    expect(await call(r, "app.call", { action: "list", args: { table: "runs" } })).toMatchObject({ ok: true, result: { rows: [{ km: 4 }] } });
    expect(await ask({ kind: "server", run: "run-1" }, { action: "list", args: { table: "runs" } })).toEqual({ ok: false, code: "unknown_method" });
  });

  it("tells a run that a limit ended by that limit: the screen in its wire code, Sylo's work by the code that names it", async () => {
    const replies: RunReply[] = [
      { ok: false, code: "threw", cause: "fetch_too_large" },
      { ok: false, code: "threw", cause: "fetch_too_large" },
      { ok: false, code: "timeout" },
      { ok: false, code: "timeout" },
      { ok: false, code: "threw", cause: "an app's own words" },
    ];
    const r = rig({ runs: { start: async () => replies.shift() } as unknown as AppCallsHost["runs"] });
    const parsed = appManifest.parse({
      ...(r.host.installed as InstalledApp).manifest,
      app: {
        ...(r.host.installed as InstalledApp).manifest.app,
        actions: { read: { says: "Read it.", kind: "read" } },
        server: { entry: "server/index.js", functions: ["read"] },
      },
    });
    r.host.installed = { ...(r.host.installed as InstalledApp), manifest: parsed };
    const work = () => r.calls.dispatch({ kind: "work", run: "turn:t1" }, { app: "usage", call: "w1", method: "app.call", args: { action: "read" } }, signal);
    expect(await call(r, "app.call", { action: "read" })).toEqual({ ok: false, code: "too_large" });
    expect(await work()).toEqual({ ok: false, code: "fetch_too_large" });
    expect(await call(r, "app.call", { action: "read" })).toEqual({ ok: false, code: "unavailable" });
    expect(await work()).toEqual({ ok: false, code: "run_time" });
    expect(await work()).toEqual({ ok: false, code: "failed" });
  });

  it("keeps kv per app and lists keys", async () => {
    const r = rig();
    await call(r, "kv.set", { key: "ui.theme", value: "dark" });
    expect(await call(r, "kv.get", { key: "ui.theme" })).toEqual({ ok: true, result: "dark" });
    expect(await call(r, "kv.list", { prefix: "ui." })).toEqual({ ok: true, result: { keys: ["ui.theme"] } });
    expect(await call(r, "kv.get", { key: "missing" })).toEqual({ ok: true, result: null });
  });

  it("shares nothing between two desks of one isolate", async () => {
    const a = rig();
    const b = rig();
    await call(a, "kv.set", { key: "k", value: 1 });
    expect(await call(b, "kv.get", { key: "k" })).toEqual({ ok: true, result: null });
    a.grant("ai");
    expect(await call(b, "ai.ask", { prompt: "x" })).toEqual({ ok: false, code: "not_granted" });
  });
});

describe("ai", () => {
  it("is booked under the app's record id, one prompt as the only turn", async () => {
    const r = rig();
    r.grant("ai");
    await call(r, "ai.ask", { prompt: "what is 2+2" });
    expect(r.ask).toHaveBeenCalledWith("a-usage", expect.objectContaining({ messages: [{ role: "user", content: "what is 2+2" }] }), expect.anything());
  });

  it("tells a refusal as its one word", async () => {
    const r = rig();
    r.grant("ai");
    r.ask.mockResolvedValueOnce({ ok: false, code: "out_of_sparks", counts: false, sent: false });
    expect(await call(r, "ai.ask", { prompt: "x" })).toEqual({ ok: false, code: "out_of_sparks" });
    expect(await call(r, "ai.chat", { messages: [] })).toEqual({ ok: false, code: "invalid" });
    expect(await call(r, "ai.chat", { messages: [{ role: "assistant", content: "last is not the person's" }] })).toEqual({ ok: false, code: "invalid" });
  });

  it("reads a schema answer and refuses one that does not match", async () => {
    const r = rig();
    r.grant("ai");
    const schema = { type: "object", properties: { price: { type: "number" } } };
    r.ask.mockResolvedValueOnce({ ok: true, text: '{"price": 12.5}' });
    expect(await call(r, "ai.ask", { prompt: "p", schema })).toEqual({ ok: true, result: { value: { price: 12.5 } } });
    r.ask.mockResolvedValueOnce({ ok: true, text: "no json" });
    expect(await call(r, "ai.ask", { prompt: "p", schema })).toEqual({ ok: false, code: "invalid" });
  });
});

describe("host.*", () => {
  const Usage = "http://127.0.0.1:4317/api/profiles";

  it("builds the program on the edge and sends code_exec with changes to the Mac, then reads what it printed", async () => {
    const body = { profiles: [{ name: "a", plan: "max" }] };
    const r = rig({ answer: () => ({ outcome: "done", text: `${JSON.stringify({ status: 200, type: "application/json", body })}\n` }) });
    r.grant("host.fetch");
    const pick = ["profiles[].name", "profiles[].plan"];
    expect(await call(r, "host.fetch", { url: Usage, pick })).toEqual({ ok: true, result: { status: 200, type: "application/json", body } });
    expect(r.hostCalls).toHaveLength(1);
    const sent = r.hostCalls[0] as Rig["hostCalls"][number];
    expect(sent).toMatchObject({ hostId: "mac-1", op: "code_exec", args: { language: "python", changes: true, seconds: 20 } });
    expect(sent.args.code).toBe(
      hostFetchProgram(Usage, [
        ["profiles", "name"],
        ["profiles", "plan"],
      ]),
    );
  });

  it("refuses an address or a pick the grammars refuse, before any Mac is asked", async () => {
    const r = rig();
    r.grant("host.fetch");
    expect(await call(r, "host.fetch", { url: 'http://127.0.0.1/a"b' })).toEqual({ ok: false, code: "invalid" });
    expect(await call(r, "host.fetch", { url: Usage, pick: ["a)"] })).toEqual({ ok: false, code: "invalid" });
    expect(r.hostCalls).toEqual([]);
  });

  it("says no_host with no Mac online that lists the op, and for a host the person has not linked", async () => {
    const away = rig({ rows: () => [{ id: "mac-1", state: "offline", ops: [] }] });
    away.grant("host.fetch");
    expect(await call(away, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "no_host" });
    const r = rig();
    r.grant("host.fetch");
    expect(await call(r, "host.fetch", { url: Usage, host: "mac-9" })).toEqual({ ok: false, code: "no_host" });
    expect(r.hostCalls).toEqual([]);
  });

  it("logs and keeps the code of a refusal, and maps what the hosts throw to no_host or unavailable", async () => {
    const offline = rig({ thrown: new CommandError({ code: "not_connected", message: "The Mac chosen for this isn't connected." }) });
    offline.grant("host.fetch");
    expect(await call(offline, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "no_host" });
    expect(offline.log).toHaveBeenCalledWith("podapp.call", { method: "host.fetch", outcome: "error", code: "no_host" });
    expect(offline.calls.activity("usage").map((each) => ({ method: each.method, ok: each.ok, code: each.code }))).toEqual([
      { method: "host.fetch", ok: false, code: "no_host" },
    ]);
    const lost = rig({ thrown: new CommandError({ code: "unavailable", message: "The Mac can't be reached right now." }) });
    lost.grant("host.fetch");
    expect(await call(lost, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "unavailable" });
    expect(lost.log).toHaveBeenCalledWith("podapp.call", { method: "host.fetch", outcome: "error", code: "unavailable" });
    const odd = rig({ thrown: new CommandError({ code: "http://secret.example/x", message: "words" }) });
    odd.grant("host.fetch");
    await call(odd, "host.fetch", { url: Usage });
    expect(odd.log).toHaveBeenCalledWith("podapp.call", { method: "host.fetch", outcome: "error", code: "failed" });
  });

  it("reads every refusal's code through the fixed set, whatever a refusal class carries", async () => {
    for (const thrown of [new NetRefusal("http://secret.example/x" as never), new TableRefusal("secret words" as never)]) {
      const r = rig({ thrown });
      r.grant("host.fetch");
      expect(await call(r, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "failed" });
      expect(r.log).toHaveBeenCalledWith("podapp.call", { method: "host.fetch", outcome: "error", code: "failed" });
    }
  });

  it("tells what the Mac refused as one fixed word, never its text", async () => {
    const r = rig({ answer: () => ({ outcome: "refused", code: "not_allowed" }) });
    r.grant("host.fetch");
    expect(await call(r, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "not_allowed" });
    const broken = rig({ answer: () => ({ outcome: "done", text: "Traceback: boom" }) });
    broken.grant("host.fetch");
    expect(await call(broken, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "failed" });
  });

  describe("with several linked computers", () => {
    const rows = (): AppHosts["rows"] => () => [
      { id: "mac-a", name: "MacBook", state: "online", ops: ["code_exec"] },
      { id: "mac-b", name: "Bison", state: "online", ops: ["code_exec"] },
    ];
    const refused = JSON.stringify({ status: 0, type: "", body: "", error: "URLError" });
    const real = JSON.stringify({ status: 200, type: "application/json", body: { used: 3 } });

    it("tries the next Mac when the first could not connect, and returns the body of the one that could", async () => {
      const r = rig({ rows: rows(), answer: () => ({ outcome: "done", text: r.hostCalls.length === 1 ? refused : real }) });
      r.grant("host.fetch");
      expect(await call(r, "host.fetch", { url: Usage })).toEqual({ ok: true, result: { status: 200, type: "application/json", body: { used: 3 } } });
      expect(r.hostCalls.map((each) => each.hostId)).toEqual(["mac-a", "mac-b"]);
    });

    it("keeps a refusal for permission final, and never asks a second Mac", async () => {
      const r = rig({ rows: rows(), answer: () => ({ outcome: "refused", code: "not_allowed" }) });
      r.grant("host.fetch");
      expect(await call(r, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "not_allowed" });
      expect(r.hostCalls).toHaveLength(1);
    });

    it("tries the next Mac after a failure that is not a permission, and says the last code when all fail", async () => {
      const r = rig({ rows: rows(), answer: () => ({ outcome: "failed", code: "boom" }) });
      r.grant("host.fetch");
      expect(await call(r, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "failed" });
      expect(r.hostCalls).toHaveLength(2);
    });

    it("gives each attempt its own key, and ends in unavailable when no Mac could connect", async () => {
      const r = rig({ rows: rows(), answer: () => ({ outcome: "done", text: refused }) });
      r.grant("host.fetch");
      expect(await call(r, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "unavailable" });
      const keys = r.hostCalls.map((each) => each.key);
      expect(keys).toHaveLength(2);
      expect(new Set(keys).size).toBe(2);
    });

    it("asks one Mac only for host.exec, which may not run twice", async () => {
      const r = rig({ rows: rows(), answer: () => ({ outcome: "failed", code: "boom" }) });
      r.grant("host.exec");
      await call(r, "host.exec", { language: "shell", code: "echo 1" });
      expect(r.hostCalls).toHaveLength(1);
    });

    it("takes a host named by its name, in any case, or by its id", async () => {
      const r = rig({ rows: rows(), answer: () => ({ outcome: "done", text: real }) });
      r.grant("host.fetch");
      await call(r, "host.fetch", { url: Usage, host: "bison" });
      await call(r, "host.fetch", { url: Usage, host: "mac-a" });
      expect(r.hostCalls.map((each) => each.hostId)).toEqual(["mac-b", "mac-a"]);
      expect(await call(r, "host.fetch", { url: Usage, host: "Nowhere" })).toEqual({ ok: false, code: "no_host" });
    });
  });

  it("lists the linked computers to an app that holds any host capability", async () => {
    const r = rig();
    expect(await call(r, "host.list")).toEqual({ ok: false, code: "not_granted" });
    r.grant("host.fetch");
    expect(await call(r, "host.list")).toEqual({
      ok: true,
      result: { hosts: [{ id: "mac-1", name: "Bison", state: "online", ops: expect.arrayContaining(["code_exec"]) }] },
    });
  });
});

describe("net.fetch", () => {
  it("reaches a listed origin and refuses another, and a redirect to another origin as a first request to it", async () => {
    const vetted: boolean[] = [];
    const fetched: GuardedFetch = async (url, options) => {
      vetted.push(options.vet?.("https://evil.example.org/", 1) ?? true);
      return { url, status: 200, contentType: "text/plain", body: new TextEncoder().encode("hello"), truncated: false };
    };
    const r = rig({ fetched });
    r.grant("net");
    expect(await call(r, "net.fetch", { url: "https://example.com/a" })).toEqual({ ok: true, result: { status: 200, type: "text/plain", body: "hello" } });
    expect(vetted).toEqual([false]);
    expect(await call(r, "net.fetch", { url: "https://other.example.net/a" })).toEqual({ ok: false, code: "not_allowed" });
    expect(await call(r, "net.fetch", { url: "http://example.com/a" })).toEqual({ ok: false, code: "invalid" });
    expect(await call(r, "net.fetch", { url: "https://example.com/a", method: "PUT", body: "x" })).toEqual({ ok: false, code: "invalid" });
    expect(await call(r, "net.fetch", { url: "https://example.com/a", method: "POST", body: 5 })).toEqual({ ok: false, code: "invalid" });
  });

  it("refuses a JSON answer over the limit with the code that names it, and a screen with its wire code; text over it is handed cut", async () => {
    const big = JSON.stringify({ events: Array.from({ length: 4000 }, (_, at) => ({ id: at, title: "x".repeat(60) })) });
    expect(big.length).toBeGreaterThan(NET_TEXT_MAX);
    let type = "application/json";
    const r = rig({ fetched: async (url) => ({ url, status: 200, contentType: type, body: new TextEncoder().encode(big), truncated: false }) });
    r.grant("net");
    const server = (k: number) =>
      r.calls.dispatch(
        { kind: "server", run: "run-1" },
        { app: "usage", call: `big${k}`, method: "net.fetch", args: { url: "https://example.com/a" } },
        signal,
      );
    expect(await server(1)).toEqual({ ok: false, code: "fetch_too_large" });
    expect(SERVER_WORDS.fetch_too_large).toContain(`${NET_TEXT_MAX / 1024} KiB`);
    expect(await call(r, "net.fetch", { url: "https://example.com/a" })).toEqual({ ok: false, code: "too_large" });
    type = "text/plain";
    expect(await server(2)).toMatchObject({ ok: true, result: { status: 200, truncated: true } });
  });

  it("names the minute's and the day's limit to a server function, with the seconds to wait, and a screen gets rate_limited", async () => {
    const r = rig();
    r.grant("net");
    const server = (k: number) =>
      r.calls.dispatch(
        { kind: "server", run: `run-${k}` },
        { app: "usage", call: `m${k}`, method: "net.fetch", args: { url: "https://example.com/a" } },
        signal,
      );
    for (let k = 0; k < NET_CALLS_A_MINUTE; k += 1) {
      expect(await server(k)).toMatchObject({ ok: true });
    }
    expect(await server(NET_CALLS_A_MINUTE)).toEqual({ ok: false, code: "fetch_minute", retryAfter: expect.any(Number) });
    expect(await call(r, "net.fetch", { url: "https://example.com/a" })).toEqual({ ok: false, code: "rate_limited", retryAfter: expect.any(Number) });
    expect(SERVER_WORDS.fetch_minute).toContain(`${NET_CALLS_A_MINUTE} fetches`);
    expect(SERVER_WORDS.fetch_day).toContain(`${NET_CALLS_A_DAY} fetches`);
  });
});

describe("an app's keys through the desk", () => {
  const Key = "sk-ant-oat01-SECRETSECRET-abcd";

  function withKeys() {
    const r = rig();
    const kv = new MapKv();
    const secrets = new AppSecrets({ kv, sealer: new ScramblingSealer(), now: () => 1_800_000_000_000 });
    const installed = {
      version: 1,
      title: "Usage",
      manifest: appManifest.parse({
        ...manifestOf([
          { api: "ai", why: "Ask" },
          { api: "net", why: "Look", origins: ["https://example.com"] },
        ]),
        app: {
          view: "view/index.html",
          capabilities: [
            { api: "ai", why: "Ask" },
            { api: "net", why: "Look", origins: ["https://example.com"] },
          ],
          secrets: [{ name: "tok", label: "Token", origins: ["https://example.com"] }],
        },
      }),
    } satisfies InstalledApp;
    const log = vi.fn();
    const sent: string[] = [];
    const calls = new AppCalls({
      offered: () => true,
      installed: (app) => (app === "usage" ? installed : undefined),
      grants: r.grants,
      now: () => 1_800_000_000_000,
      random: () => 0.5,
      log,
      kv: undefined,
      files: undefined,
      limits: new HubAppCaps(() => 1_800_000_000_000),
      ask: r.ask as never,
      secrets,
      fetch: async (url, options) => {
        sent.push(String(options.post?.headers?.authorization));
        const echo = JSON.stringify({ seen: options.post?.headers?.authorization });
        return { url, status: 200, contentType: "application/json", body: new TextEncoder().encode(echo), truncated: false };
      },
    });
    r.grants.set("usage", 1, ["ai", "net"], { version: 1, capabilities: ["ai", "net"] });
    return { calls, secrets, log, sent, ask: r.ask };
  }

  const call2 = (calls: AppCalls, method: string, args: Record<string, unknown>) =>
    calls.receive("v:usage", { app: "usage", call: `k${++n}`, method, args }, signal);

  it("tells which keys are set and never a value", async () => {
    const k = withKeys();
    k.secrets.set("usage", "tok", Key);
    expect(await call2(k.calls, "secrets.status", {})).toEqual({
      ok: true,
      result: { items: [{ name: "tok", set: true, at: 1_800_000_000_000, tail: "abcd" }] },
    });
  });

  it("puts a key in a request only through net.fetch, answers [secret] for an echo, and logs no value", async () => {
    const k = withKeys();
    k.secrets.set("usage", "tok", Key);
    const answer = await call2(k.calls, "net.fetch", { url: "https://example.com/a", headers: { authorization: { $secret: "tok", prefix: "Bearer " } } });
    expect(k.sent).toEqual([`Bearer ${Key}`]);
    expect(JSON.stringify(answer)).not.toContain("SECRETSECRET");
    expect(JSON.stringify(answer)).toContain("[secret]");
    expect(JSON.stringify(k.log.mock.calls)).not.toContain("SECRETSECRET");
    expect(await call2(k.calls, "net.fetch", { url: "https://example.com/a", headers: { authorization: { $secret: "nope" } } })).toEqual({
      ok: false,
      code: "not_allowed",
    });
  });

  it("tells a server function no_key for a declared key that is not set, and a screen not_allowed, so the wire to a device keeps its fixed set", async () => {
    const k = withKeys();
    const args = { url: "https://example.com/a", headers: { authorization: { $secret: "tok", prefix: "Bearer " } } };
    expect(await call2(k.calls, "net.fetch", args)).toEqual({ ok: false, code: "not_allowed" });
    const refused: SelfTest["refused"] = [];
    const server = await k.calls.dispatch(
      { kind: "server", run: "r1", selfTest: { allow: ["net"], refused } },
      { app: "usage", call: "s1", method: "net.fetch", args },
      signal,
    );
    expect(server).toEqual({ ok: false, code: "no_key" });
    expect(refused).toEqual([{ method: "net.fetch", code: "no_key" }]);
    expect(k.sent).toEqual([]);
  });

  it("records an undeclared key as denied in the self-test alone, and a function and a screen are both told not_allowed", async () => {
    const k = withKeys();
    const args = { url: "https://example.com/a", headers: { authorization: { $secret: "nope", prefix: "Bearer " } } };
    const refused: SelfTest["refused"] = [];
    const server = await k.calls.dispatch(
      { kind: "server", run: "r1", selfTest: { allow: ["net"], refused } },
      { app: "usage", call: "s2", method: "net.fetch", args },
      signal,
    );
    expect(server).toEqual({ ok: false, code: "not_allowed" });
    expect(refused).toEqual([{ method: "net.fetch", code: "denied" }]);
    expect(await call2(k.calls, "net.fetch", args)).toEqual({ ok: false, code: "not_allowed" });
    const unset = { url: "https://example.com/a", headers: { authorization: { $secret: "tok" } } };
    expect(await call2(k.calls, "net.fetch", unset)).toEqual({ ok: false, code: "not_allowed" });
  });

  it("refuses words for the model that hold a key, before the provider is asked", async () => {
    const k = withKeys();
    k.secrets.set("usage", "tok", Key);
    expect(await call2(k.calls, "ai.ask", { prompt: `what is ${Key}?` })).toEqual({ ok: false, code: "not_allowed" });
    expect(k.ask).not.toHaveBeenCalled();
    expect((await call2(k.calls, "ai.ask", { prompt: "hello" })).ok).toBe(true);
  });
});

describe("the self-test grant (invariant 32)", () => {
  // Reviewed by hand: a method added to the API table is refused in a self-test until it is read and added here.
  const REVIEWED_READS = [
    "db.list",
    "db.get",
    "db.query",
    "context",
    "kv.get",
    "kv.list",
    "files.read",
    "files.list",
    "host.list",
    "host.files.list",
    "host.files.find",
    "host.files.read",
    "secrets.status",
    "host.fetch",
    "net.fetch",
  ];

  it("names only methods the API has, and exactly the reviewed reads", () => {
    expect([...SELF_TEST_READS].sort()).toEqual([...REVIEWED_READS].sort());
    for (const method of SELF_TEST_READS) {
      expect(API.some((entry) => entry.method === method)).toBe(true);
    }
  });

  it("refuses every other method of the API table under the self-test grant", async () => {
    const r = rig();
    for (const entry of API) {
      if (REVIEWED_READS.includes(entry.method) || entry.need === "ui" || entry.method === "app.call") {
        continue;
      }
      const selfTest = { allow: ["ai", "host.fetch", "net"], refused: [] };
      const reply = await r.calls.dispatch(
        { kind: "server", run: "run-1", selfTest },
        { app: "usage", call: `t-${entry.method}`, method: entry.method, args: {} },
        signal,
      );
      // A function calling an action is refused before the self-test grant is read.
      expect(reply, entry.method).toEqual({ ok: false, code: entry.method === "apps.call" ? "unknown_method" : "not_allowed" });
    }
    expect(r.ask).not.toHaveBeenCalled();
    expect(r.items.data.size).toBe(0);
  });

  it("answers context, the person's day the guide has every app key its rows by, with nothing refused", async () => {
    const at = Date.UTC(2026, 10, 14, 5, 45);
    const r = rig({ zone: "America/Los_Angeles", at });
    const selfTest: SelfTest = { allow: [], refused: [], called: [] };
    const reply = await r.calls.dispatch({ kind: "server", run: "run-1", selfTest }, { app: "usage", call: "c", method: "context", args: {} }, signal);
    expect(reply).toEqual({ ok: true, result: { timeZone: "America/Los_Angeles", today: "2026-11-13", now: at } });
    expect(selfTest.refused).toEqual([]);
  });

  it("lets net.fetch through only as a GET with no body", async () => {
    const r = rig();
    const selfTest = { allow: ["net"], refused: [] };
    const send = (args: Record<string, unknown>) =>
      r.calls.dispatch(
        { kind: "server", run: "run-1", selfTest },
        { app: "usage", call: "n", method: "net.fetch", args: { url: "https://example.com/a", ...args } },
        signal,
      );
    expect((await send({})).ok).toBe(true);
    expect((await send({ method: "GET" })).ok).toBe(true);
    expect(await send({ method: "POST" })).toEqual({ ok: false, code: "not_allowed" });
    expect(await send({ body: "x" })).toEqual({ ok: false, code: "not_allowed" });
  });
});

describe("host.fetch of a body that does not fit one code_exec output", () => {
  const Usage = "http://127.0.0.1:4317/api/profiles";

  /** What the host keeps of a program's standard output (device-host rule 103: the first 5000 and the last 3000 bytes) and of it masks (rule 13: runs of 32 or more base64url characters). */
  function kept(text: string): string {
    // Rule 13: a run of 32 or more token characters, and a token that starts with a usual prefix (here the one JSON's base64 begins with) and runs on for 10.
    const masked = text.replaceAll(/[A-Za-z0-9_-]+/gu, (run) => (run.length >= 32 || (run.startsWith("eyJ") && run.length >= 13) ? "[secret]" : run));
    const bytes = new TextEncoder().encode(masked);
    if (bytes.length <= 8000) {
      return masked;
    }
    const decode = (part: Uint8Array) => new TextDecoder().decode(part);
    return `${decode(bytes.slice(0, 5000))}\n[${bytes.length - 8000} bytes left out]\n${decode(bytes.slice(-3000))}`;
  }

  const TOKEN = "feedfeedfeedfeed"; // gitleaks:allow
  const hex = (digest: ArrayBuffer) => Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const literal = (code: string, name: string) =>
    /* biome-ignore lint/style/noNonNullAssertion: the program always has the line */ new RegExp(`^${name} = (.*)$`, "mu").exec(code)![1] as string;

  /** What the first program prints for a body: the line itself, the line that says it is too long, or where it kept it. */
  async function firstOutput(envelope: Uint8Array, files: Map<string, Uint8Array>): Promise<string> {
    if (envelope.length > 120 * 1024) {
      return JSON.stringify({ status: 200, type: "application/json", body: "", too_large: envelope.length });
    }
    if (envelope.length <= 7000) {
      return new TextDecoder().decode(envelope);
    }
    files.set(TOKEN, envelope);
    const hash = hex(await crypto.subtle.digest("SHA-256", envelope));
    const sha = [0, 16, 32, 48].map((at) => `h${hash.slice(at, at + 16)}`);
    return JSON.stringify({ status: 200, type: "application/json", body: "", chunked: { token: TOKEN, size: envelope.length, sha } });
  }

  function sliceOutput(code: string, files: Map<string, Uint8Array>, corrupt: boolean): string {
    const index = Number(literal(code, "I"));
    const slice = (files.get(JSON.parse(literal(code, "T")) as string) as Uint8Array).slice(index * 4500, (index + 1) * 4500);
    if (corrupt && index === 1) {
      slice[3] = (slice[3] as number) ^ 1;
    }
    return `SYLO-SLICE ${index}\n${(btoa(String.fromCharCode(...slice)).match(/.{1,24}/gu) ?? []).map((group) => `-${group}`).join(" ")}`;
  }

  /** A Mac that runs the fetch program's three steps the way the Python does: the body kept in a file under a token, read back by slice, deleted. */
  function mac(answerBody: string, options: { corrupt?: boolean } = {}) {
    const files = new Map<string, Uint8Array>();
    const outputs: string[] = [];
    const answer = async (_op: string, args: Record<string, unknown>): Promise<HostAnswer> => {
      const code = String(args.code);
      let printed = "";
      if (code.includes("urlopen")) {
        printed = await firstOutput(new TextEncoder().encode(JSON.stringify({ status: 200, type: "application/json", body: JSON.parse(answerBody) })), files);
      } else if (code.includes("rmtree")) {
        files.delete(JSON.parse(literal(code, "T")) as string);
      } else {
        printed = sliceOutput(code, files, options.corrupt === true);
      }
      outputs.push(printed);
      return { outcome: "done", text: kept(printed) };
    };
    return { answer, files, outputs };
  }

  const usage = (profiles: number) => ({
    profiles: Array.from({ length: profiles }, (_, at) => ({
      name: `account-${at}`,
      plan: "max",
      usage_7d_percent: at % 100,
      usage_5h_percent: null,
      note: `row ${at} `.repeat(8),
    })),
  });

  it("gives the app the whole of a 13 KB body, read back in slices, and deletes the file", async () => {
    const body = JSON.stringify(usage(60));
    expect(body.length).toBeGreaterThan(8000);
    const m = mac(body);
    const r = rig({ answer: m.answer });
    r.grant("host.fetch");
    expect(await call(r, "host.fetch", { url: Usage })).toEqual({ ok: true, result: { status: 200, type: "application/json", body: JSON.parse(body) } });
    // One program to fetch and keep it, a slice per 4500 bytes, one to delete.
    const size = new TextEncoder().encode(JSON.stringify({ status: 200, type: "application/json", body: JSON.parse(body) })).length;
    expect(r.hostCalls).toHaveLength(1 + Math.ceil(size / 4500) + 1);
    expect(new Set(r.hostCalls.map((each) => each.key)).size).toBe(r.hostCalls.length);
    expect(m.files.size).toBe(0);
    // Every printed slice fits what the host keeps whole.
    for (const printed of m.outputs) {
      expect(new TextEncoder().encode(kept(printed)).length).toBe(new TextEncoder().encode(printed).length);
    }
  });

  it("asks the computer that held the file for every slice, not the next one", async () => {
    const rows: AppHosts["rows"] = () => [
      { id: "mac-a", name: "MacBook", state: "online", ops: ["code_exec"] },
      { id: "mac-b", name: "Bison", state: "online", ops: ["code_exec"] },
    ];
    const m = mac(JSON.stringify(usage(60)));
    const refused = JSON.stringify({ status: 0, type: "", body: "", error: "URLError" });
    const r = rig({ rows, answer: (op, args) => (r.hostCalls.length === 1 ? { outcome: "done", text: refused } : m.answer(op, args)) });
    r.grant("host.fetch");
    const reply = await call(r, "host.fetch", { url: Usage });
    expect(reply.ok).toBe(true);
    expect(new Set(r.hostCalls.slice(1).map((each) => each.hostId))).toEqual(new Set(["mac-b"]));
  });

  it("names a body over 120 KiB too_large and reads no slice of it", async () => {
    const m = mac(JSON.stringify(usage(1500)));
    const r = rig({ answer: m.answer });
    r.grant("host.fetch");
    expect(await call(r, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "too_large" });
    expect(r.hostCalls).toHaveLength(1);
  });

  it("never gives the app a body the host cut: a slice that does not check is failed, and the file is still deleted", async () => {
    const m = mac(JSON.stringify(usage(60)), { corrupt: true });
    const r = rig({ answer: m.answer });
    r.grant("host.fetch");
    expect(await call(r, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "failed" });
    expect(m.files.size).toBe(0);
    const cut = rig({
      answer: (_op, args) => (String(args.code).includes("urlopen") ? m.answer(_op, args) : { outcome: "done", text: "SYLO-SLICE 0\n[4000 bytes left out]" }),
    });
    cut.grant("host.fetch");
    expect(await call(cut, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "failed" });
  });

  it("deletes the file even when the call is cancelled while the slices are read", async () => {
    const m = mac(JSON.stringify(usage(60)));
    const stop = new AbortController();
    const r = rig({
      answer: (op, args) => {
        if (String(args.code).includes("SYLO-SLICE")) {
          stop.abort();
        }
        return m.answer(op, args);
      },
    });
    r.grant("host.fetch");
    n += 1;
    const reply = await r.calls.receive("v1:usage", { app: "usage", call: `c${n}`, method: "host.fetch", args: { url: Usage } }, stop.signal);
    expect(reply.ok).toBe(false);
    expect(m.files.size).toBe(0);
  });

  it("names a body the program says it cut", async () => {
    const r = rig({ answer: () => ({ outcome: "done", text: JSON.stringify({ status: 200, type: "application/json", body: '{"a":', truncated: true }) }) });
    r.grant("host.fetch");
    expect(await call(r, "host.fetch", { url: Usage })).toEqual({ ok: false, code: "too_large" });
  });

  it("still answers a small body in one call, with pick", async () => {
    const m = mac(JSON.stringify(usage(2)));
    const r = rig({ answer: m.answer });
    r.grant("host.fetch");
    expect((await call(r, "host.fetch", { url: Usage })).ok).toBe(true);
    expect(r.hostCalls).toHaveLength(1);
  });
});
