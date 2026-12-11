// `memory.propose` of the app API: under the grant it files the fact in the app's name through the desk and opens no card; without the grant nothing is asked of the desk.
import { appManifest } from "@sylo/bundle/manifest";
import { describe, expect, it, vi } from "vitest";
import { HubAppCaps } from "../hub-apps/caps.ts";
import { AppCalls, type AppCallsHost } from "./calls.ts";
import type { AppMemory } from "./calls-memory.ts";
import { PodGrants } from "./grants.ts";
import { PodStore } from "./store.ts";
import { MapKv, ScramblingSealer } from "./test-rig.ts";

const signal = new AbortController().signal;
const NOW = 1_800_000_000_000;

function rig() {
  const manifest = appManifest.parse({
    sylo: 1,
    kind: "app",
    id: "notes",
    version: 1,
    title: "Notes",
    subtitle: "Facts",
    description: "Keeps facts.",
    by: "Me",
    can: ["Write"],
    cannot: ["Read"],
    app: { view: "view/index.html", capabilities: [{ api: "memory.propose", why: "Needed" }] },
  });
  const grants = new PodGrants({ store: new PodStore({ kv: new MapKv(), sealer: new ScramblingSealer(), failed: () => undefined }), failed: () => undefined });
  const limits = new HubAppCaps(() => NOW);
  const memory = {
    notes: vi.fn(async () => []),
    remember: vi.fn(async (): Promise<"done" | "present" | "full" | "refused" | "unavailable"> => "done"),
    remind: vi.fn(),
  };
  const host: AppCallsHost = {
    offered: () => true,
    installed: (app) => (app === "notes" ? { version: 1, title: "Notes", manifest } : undefined),
    grants,
    now: () => NOW,
    random: () => 0.5,
    log: () => undefined,
    kv: undefined,
    files: undefined,
    limits,
    ask: async () => ({ ok: true, text: "x" }),
    fetch: vi.fn() as never,
    memory: memory as unknown as AppMemory,
  };
  const calls = new AppCalls(host);
  return {
    calls,
    memory,
    grant: () => grants.set("notes", 1, ["memory.propose"], { version: 1, capabilities: ["memory.propose"] }),
    call: (fact: string) => calls.receive("v1:notes", { app: "notes", call: "c1", method: "memory.propose", args: { fact } }, signal),
  };
}

describe("memory.propose", () => {
  it("under the grant files the fact in the app's name through the desk, counted and shown in the app's activity", async () => {
    const r = rig();
    r.grant();
    expect(await r.call("likes tea")).toEqual({ ok: true, result: { proposed: true } });
    expect(r.memory.remember).toHaveBeenCalledWith("likes tea", "a-notes", expect.anything());
    expect(r.calls.activity("notes").map((each) => [each.method, each.ok])).toEqual([["memory.propose", true]]);
  });

  it("is refused not_granted without the grant, and the desk is never asked", async () => {
    const r = rig();
    expect(await r.call("likes tea")).toEqual({ ok: false, code: "not_granted" });
    expect(r.memory.remember).not.toHaveBeenCalled();
  });

  it("counts under the day's write limit and hands the count back when the desk refuses", async () => {
    const r = rig();
    r.grant();
    r.memory.remember.mockResolvedValueOnce("refused");
    expect(await r.call("x")).toEqual({ ok: false, code: "content_refused" });
    expect(await r.call("y")).toEqual({ ok: true, result: { proposed: true } });
  });
});
