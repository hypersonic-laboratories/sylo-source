import { POD_PART_BYTES, podPartBytes } from "@sylo/protocol/client/pod-bundles";
import { describe, expect, it, vi } from "vitest";

import type { PodAppEvent } from "@/core/chat/store";
import { podPackGlyphs } from "@/design/glyphs/pod-glyph";
import { podFilesHash } from "@/features/apps-host/bundle";
import { base64Of } from "@/features/apps-host/inline";
import { usageFiles } from "./fixture";
import {
  allowedFor,
  decodeBase64Url,
  fetchPodBundle,
  hostLine,
  needsSheet,
  type PodTransport,
  podArtOf,
  podForwarder,
  podManifestOf,
  resetPodFetch,
  sheetCapabilities,
} from "./index";
import { refusalsOf, resetRefusals } from "./refusals";

const enc = (text: string) => new TextEncoder().encode(text);
const url = (bytes: Uint8Array) => base64Of(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

class Stub implements PodTransport {
  listeners = new Set<(event: PodAppEvent) => void>();
  sent: { app: string; call: string; method: string; args: unknown }[] = [];
  asked: string[] = [];
  reply: ((id: string) => PodAppEvent[]) | undefined;
  connected = true;
  bundleGet(id: string) {
    this.asked.push(id);
    for (const event of this.reply?.(id) ?? []) this.emit(event);
    return this.connected;
  }
  appCall(app: string, call: string, method: string, args?: Readonly<Record<string, unknown>>) {
    this.sent.push({ app, call, method, args });
    return this.connected;
  }
  appGrant() {
    return true;
  }
  onPodApp(listener: (event: PodAppEvent) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  emit(event: PodAppEvent) {
    for (const listener of this.listeners) listener(event);
  }
}

/** The `bundle_data` frames the pod sends for `files`, in path order, in parts. */
function framesOf(id: string, files: Record<string, Uint8Array>, hash = podFilesHash(files)): PodAppEvent[] {
  const paths = Object.keys(files).sort();
  const out: PodAppEvent[] = [];
  paths.forEach((path, index) => {
    const bytes = files[path] as Uint8Array;
    const parts = Math.max(1, Math.ceil(bytes.length / POD_PART_BYTES));
    for (let part = 1; part <= parts; part++) {
      const width = podPartBytes(bytes.length, part) as number;
      const slice = bytes.slice((part - 1) * POD_PART_BYTES, (part - 1) * POD_PART_BYTES + width);
      out.push({
        kind: "data",
        data: {
          type: "bundle_data",
          id,
          hash,
          path,
          size: bytes.length,
          part,
          parts,
          files: paths.length,
          data: url(slice),
          ...(index === paths.length - 1 && part === parts ? { last: true as const } : {}),
        },
      });
    }
  });
  return out;
}

const manifest = {
  sylo: 1,
  kind: "app",
  id: "usage",
  version: 1,
  title: "Usage",
  subtitle: "Limits",
  description: "d",
  by: "Your Sylo",
  can: ["Read"],
  cannot: ["Write"],
  app: {
    view: "view/index.html",
    capabilities: [
      { api: "ai", why: "Summarise" },
      { api: "host.fetch", why: "Read your Mac" },
      { api: "files", why: "Keep a picture" },
      { api: "memory.read", why: "Know your habits" },
      { api: "host.files", why: "Read your notes folder" },
    ],
  },
};
const files = (): Record<string, Uint8Array> => ({
  "sylo.json": enc(JSON.stringify(manifest)),
  "view/index.html": enc("<p>hi</p>"),
  "big.bin": new Uint8Array(POD_PART_BYTES + 100).fill(7),
});

describe("fetching a pod app's files", () => {
  it("puts the parts of every file together and checks them against the registry's hash", async () => {
    resetPodFetch();
    const chat = new Stub();
    const given = files();
    chat.reply = (id) => framesOf(id, given);
    const got = await fetchPodBundle(chat, { id: "usage", hash: podFilesHash(given) });
    expect(got).toEqual({ files: given });
    // kept by hash: a second look asks nothing
    await fetchPodBundle(chat, { id: "usage", hash: podFilesHash(given) });
    expect(chat.asked).toEqual(["usage"]);
  });

  it("is broken, and shows no file, when the bytes are not the bytes the registry hashes", async () => {
    resetPodFetch();
    const chat = new Stub();
    const given = files();
    chat.reply = (id) => framesOf(id, { ...given, "view/index.html": enc("<p>changed</p>") }, podFilesHash(given));
    expect(await fetchPodBundle(chat, { id: "usage", hash: podFilesHash(given) })).toEqual({ broken: true });
  });

  it("asks for a new version while the one before is still on its way, and takes each version's own files only", async () => {
    resetPodFetch();
    const chat = new Stub();
    const [before, after] = [files(), { ...files(), "view/index.html": enc("<p>new</p>") }];
    const old = fetchPodBundle(chat, { id: "usage", hash: podFilesHash(before) });
    const next = fetchPodBundle(chat, { id: "usage", hash: podFilesHash(after) });
    expect(chat.asked).toEqual(["usage", "usage"]);
    for (const event of [...framesOf("usage", before), ...framesOf("usage", after)]) chat.emit(event);
    expect(await old).toEqual({ files: before });
    expect(await next).toEqual({ files: after });
  });

  it("says missing for an item the pod does not hold, and times out when the pod is silent", async () => {
    resetPodFetch();
    const chat = new Stub();
    chat.reply = (id) => [{ kind: "data", data: { type: "bundle_data", id, missing: true } }];
    expect(await fetchPodBundle(chat, { id: "gone", hash: "0".repeat(64) })).toEqual({ missing: true });
    chat.reply = undefined;
    expect(await fetchPodBundle(chat, { id: "quiet", hash: "1".repeat(64) }, 10)).toEqual({ timedOut: true });
  });

  it("decodes base64url with and without padding", () => {
    expect([...(decodeBase64Url("-_8") ?? [])]).toEqual([251, 255]);
    expect(decodeBase64Url("a+b")).toBeUndefined();
  });
});

describe("the forwarder", () => {
  it("sends every non-ui method as app_call and resolves on the app_result of that call", async () => {
    const chat = new Stub();
    const { handlers } = podForwarder(chat, "usage");
    expect(Object.keys(handlers).some((method) => method.startsWith("ui."))).toBe(false);
    for (const method of ["db.add", "ai.image", "web.search", "net.fetch", "memory.search", "host.fetch", "app.call"])
      expect(handlers[method], method).toBeDefined();
    const pending = (handlers["memory.search"] as (a: unknown) => Promise<unknown>)({ q: "x" });
    const [sent] = chat.sent;
    expect(sent).toMatchObject({ app: "usage", method: "memory.search", args: { q: "x" } });
    chat.emit({ kind: "result", result: { type: "app_result", call: "other", ok: true, result: 1 } });
    chat.emit({ kind: "result", result: { type: "app_result", call: sent?.call ?? "", ok: true, result: [{ id: "n1" }] } });
    expect(await pending).toEqual([{ id: "n1" }]);
  });

  it("rejects with the pod's code, when not granted, when the connection is gone, on silence and on dispose", async () => {
    const chat = new Stub();
    const forward = podForwarder(chat, "usage", 20);
    const call = forward.handlers["ai.ask"] as (a: unknown) => Promise<unknown>;
    const refused = call({ prompt: "x" });
    chat.emit({ kind: "result", result: { type: "app_result", call: chat.sent[0]?.call ?? "", ok: false, error: { code: "not_granted" } } });
    await expect(refused).rejects.toThrow("not_granted");
    chat.connected = false;
    await expect(call({ prompt: "x" })).rejects.toThrow("unavailable");
    chat.connected = true;
    await expect(call({ prompt: "x" })).rejects.toThrow("unavailable");
    const second = podForwarder(chat, "usage", 5000);
    const waiting = (second.handlers["kv.get"] as (a: unknown) => Promise<unknown>)({ key: "k" });
    second.dispose();
    await expect(waiting).rejects.toThrow("unavailable");
    await expect((second.handlers["kv.get"] as (a: unknown) => Promise<unknown>)([1])).rejects.toThrow("invalid");
  });

  it("sends a call made while the connection was down once it reopens, and a read a drop left unanswered, but never a write twice", async () => {
    class Linked extends Stub {
      open = true;
      changed = new Set<() => void>();
      subscribe(listener: () => void) {
        this.changed.add(listener);
        return () => void this.changed.delete(listener);
      }
      getSnapshot() {
        return { isOpen: this.open };
      }
      move(open: boolean) {
        this.open = open;
        this.connected = open;
        for (const listener of this.changed) listener();
      }
    }
    const chat = new Linked();
    const forward = podForwarder(chat, "usage", 5000);
    const run = (method: string, args: unknown) => (forward.handlers[method] as (a: unknown) => Promise<unknown>)(args);
    const read = run("db.list", { table: "t" });
    const write = run("db.add", { table: "t", row: {} });
    expect(chat.sent.map((each) => each.method)).toEqual(["db.list", "db.add"]);
    chat.move(false);
    const queued = run("kv.get", { key: "k" });
    expect(chat.sent).toHaveLength(3);
    chat.move(true);
    // the read and the call made while down went out again; the write that had left did not
    expect(chat.sent.slice(3).map((each) => each.method)).toEqual(["db.list", "kv.get"]);
    for (const method of ["db.list", "kv.get"]) {
      const again = chat.sent.slice(3).find((each) => each.method === method);
      chat.emit({ kind: "result", result: { type: "app_result", call: again?.call ?? "", ok: true, result: method } });
    }
    expect(await Promise.all([read, queued])).toEqual(["db.list", "kv.get"]);
    chat.emit({ kind: "result", result: { type: "app_result", call: chat.sent[1]?.call ?? "", ok: true, result: "w" } });
    expect(await write).toBe("w");
    forward.dispose();
    expect(chat.changed.size).toBe(0);
  });

  it("keeps the code of a refusal for the detail page: not allowed, no answer, too many calls", async () => {
    resetRefusals();
    const chat = new Stub();
    const forward = podForwarder(chat, "usage", 20);
    const call = forward.handlers["ai.ask"] as (a: unknown) => Promise<unknown>;
    const refused = call({ prompt: "x" });
    chat.emit({ kind: "result", result: { type: "app_result", call: chat.sent[0]?.call ?? "", ok: false, error: { code: "not_granted" } } });
    await expect(refused).rejects.toThrow("not_granted");
    const busy = call({ prompt: "x" });
    chat.emit({ kind: "result", result: { type: "app_result", call: chat.sent[1]?.call ?? "", ok: false, error: { code: "too_many_calls" } } });
    await expect(busy).rejects.toThrow("too_many_calls");
    await expect(call({ prompt: "x" })).rejects.toThrow("unavailable");
    expect(refusalsOf("usage").map((each) => `${each.method}:${each.code}`)).toEqual(["ai.ask:not_granted", "ai.ask:limited", "ai.ask:unavailable"]);
    resetRefusals();
  });

  it("stops listening when the view is gone", () => {
    const chat = new Stub();
    podForwarder(chat, "usage").dispose();
    expect(chat.listeners.size).toBe(0);
    vi.restoreAllMocks();
  });
});

describe("the grant sheet's model", () => {
  it("lists sensitive capabilities first, marked, each with its why, and the Mac line on host.*", () => {
    const read = podManifestOf(files());
    expect(read?.id).toBe("usage");
    const rows = sheetCapabilities(read as NonNullable<typeof read>);
    expect(rows.map((row) => [row.api, row.sensitive])).toEqual([
      ["host.fetch", true],
      ["memory.read", true],
      ["host.files", true],
      ["ai", false],
      ["files", false],
    ]);
    expect(rows.every((row) => row.why !== "")).toBe(true);
    expect(rows[0]?.note).toBe(hostLine());
    expect(rows[1]?.note).toBeUndefined();
    expect(rows[2]?.note).toBe(hostLine());
  });

  it("names the sites a net grant covers", () => {
    const manifest = {
      app: { capabilities: [{ api: "net", why: "Town search", origins: ["https://geocoding-api.open-meteo.com", "https://api.open-meteo.com"] }] },
    };
    const rows = sheetCapabilities(manifest as unknown as Parameters<typeof sheetCapabilities>[0]);
    expect(rows[0]?.note).toBe("geocoding-api.open-meteo.com, api.open-meteo.com");
  });

  it("asks on the first open and when a version asks for more, and not for what was allowed", () => {
    const grant = { app: "usage", version: 1, capabilities: ["ai", "files"] };
    expect(needsSheet(["ai", "files"], undefined)).toBe(true);
    expect(needsSheet(["ai", "files"], grant)).toBe(false);
    expect(needsSheet(["ai", "host.exec"], grant)).toBe(true);
    expect(needsSheet([], undefined)).toBe(false);
    expect(allowedFor(["ai", "host.exec"], grant)).toEqual(["ai"]);
    expect(allowedFor(["ai"], undefined)).toEqual([]);
  });

  it("draws the pack glyph the manifest names, never a glyph a bundle carries, and its picture as a data URL", () => {
    const base = JSON.parse(new TextDecoder().decode(usageFiles()["sylo.json"])) as { app: Record<string, unknown> };
    const manifest = (glyph?: string) => enc(JSON.stringify({ ...base, app: { ...base.app, glyph } }));
    const named = podArtOf({ "sylo.json": manifest("timer"), "icon.png": new Uint8Array([1, 2, 3]) });
    expect(named.glyphs).toEqual(podPackGlyphs("timer"));
    expect(named.glyphs.idle).toContain("currentColor");
    expect(named.glyphs.selected).not.toBe(named.glyphs.idle);
    expect(named.icon).toBe("data:image/png;base64,AQID");
    // an older bundle's own svg, no id and an id the pack does not know never reach the bar: the pack's closest fit to what the app is called ("Usage": a chart) is drawn
    const own = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" fill="currentColor"/></svg>';
    const fitted: Record<string, Uint8Array>[] = [
      { "sylo.json": manifest(), "glyph/idle.svg": enc(own), "glyph/selected.svg": enc(own) },
      { "sylo.json": manifest("not-in-the-pack") },
    ];
    for (const files of fitted) expect(podArtOf(files).glyphs).toEqual(podPackGlyphs("chart-bar"));
    // a bundle that cannot be read has nothing to fit: the default
    expect(podArtOf({ "sylo.json": enc("{") }).glyphs).toEqual(podPackGlyphs(undefined));
    expect(podPackGlyphs("chart-bar")).not.toEqual(podPackGlyphs(undefined));
    expect(podPackGlyphs(undefined)).not.toEqual(named.glyphs);
  });
});
