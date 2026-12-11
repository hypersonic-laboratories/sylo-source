// biome-ignore-all lint/style/useNamingConvention: `$secret` is the wire name of a key marker
// The keys of a pod app (spec A.2.5; invariants 17 to 20): sealed at rest, put into a request only for the origins they list, and blanked wherever the answer could echo them.
// The requests go through the real guarded fetch over a scripted platform, so what leaves (and what is followed) is what the platform is asked.

import { appManifest } from "@sylo/bundle/manifest";
import { guardedFetch, type PlatformFetch, type PlatformRequest, type PlatformResponse } from "@sylo/cli/guarded-fetch";
import { describe, expect, it, vi } from "vitest";
import { HubAppCaps } from "../hub-apps/caps.ts";
import { AppCalls, type InstalledApp } from "./calls.ts";
import { PodGrants } from "./grants.ts";
import { type KeyRing, NetRefusal, netSend } from "./net.ts";
import { AppSecrets } from "./secrets.ts";
import { PodStore } from "./store.ts";
import { MapKv, ScramblingSealer } from "./test-rig.ts";

const signal = new AbortController().signal;
const enc = new TextEncoder();
const TOKEN = "sk-ant-oat01-SECRETSECRETSECRET-abcd";
const origins = ["https://api.example.com", "https://auth.example.com", "https://other.example.com"];

function reply(status: number, text: string, headers: Record<string, string> = {}): PlatformResponse {
  let sent = false;
  return {
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) {
            return { done: true as const };
          }
          sent = true;
          return { done: false as const, value: enc.encode(text) };
        },
        cancel: async () => undefined,
      }),
      cancel: async () => undefined,
    },
  };
}

function rig(declared: KeyRing["declared"], answer: (url: string, request: PlatformRequest) => PlatformResponse) {
  const kv = new MapKv();
  const secrets = new AppSecrets({ kv, sealer: new ScramblingSealer(), now: () => 1_800_000_000_000 });
  const asked: { url: string; request: PlatformRequest }[] = [];
  const platform: PlatformFetch = async (url, request) => {
    asked.push({ url, request });
    return answer(url, request);
  };
  const guarded = guardedFetch({ fetch: platform, timeout: () => new AbortController().signal });
  const ring: KeyRing = { declared, value: (name) => secrets.value("usage", name), write: (name, value) => secrets.set("usage", name, value) };
  return { kv, secrets, asked, send: (args: Record<string, unknown>) => netSend(guarded, origins, ring, args, signal) };
}

const plain = [{ name: "tok", origins: ["https://api.example.com"], body: true }];

describe("a key in a request", () => {
  it("is blanked in the answer in its raw, base64, URL-encoded and JSON-escaped forms, in the body and the type", async () => {
    const r = rig(plain, (_url, request) => {
      const auth = request.headers.authorization;
      const b64 = btoa(TOKEN);
      return reply(200, JSON.stringify({ echoed: auth, b64, enc: encodeURIComponent(TOKEN), esc: JSON.stringify(TOKEN) }), {
        "content-type": `text/plain; ${TOKEN}`,
      });
    });
    r.secrets.set("usage", "tok", TOKEN);
    const answer = await r.send({ url: "https://api.example.com/x", headers: { authorization: { $secret: "tok", prefix: "Bearer " } } });
    expect(r.asked[0]?.request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const seen = JSON.stringify(answer);
    expect(seen).not.toContain(TOKEN);
    expect(seen).not.toContain(btoa(TOKEN));
    expect(seen).not.toContain(encodeURIComponent(TOKEN));
    expect(seen).toContain("[secret]");
  });

  it("goes only to an origin the key lists: another listed origin is denied and nothing is sent", async () => {
    const r = rig(plain, () => reply(200, "{}"));
    r.secrets.set("usage", "tok", TOKEN);
    await expect(r.send({ url: "https://other.example.com/x", headers: { authorization: { $secret: "tok" } } })).rejects.toMatchObject({ code: "denied" });
    await expect(r.send({ url: "https://api.example.com/x", headers: { authorization: { $secret: "missing" } } })).rejects.toBeInstanceOf(NetRefusal);
    expect(r.asked).toHaveLength(0);
  });

  it("is told no_key when a declared key is not set yet, and still denied for a key it did not declare or an origin the key does not list", async () => {
    const r = rig(plain, () => reply(200, "{}"));
    await expect(r.send({ url: "https://api.example.com/x", headers: { authorization: { $secret: "tok" } } })).rejects.toMatchObject({ code: "no_key" });
    await expect(r.send({ url: "https://api.example.com/x", headers: { authorization: { $secret: "undeclared" } } })).rejects.toMatchObject({ code: "denied" });
    await expect(r.send({ url: "https://other.example.com/x", headers: { authorization: { $secret: "tok" } } })).rejects.toMatchObject({ code: "denied" });
    expect(r.asked).toHaveLength(0);
  });

  it("is never put in the address, and a body takes it only for a key that says body", async () => {
    const r = rig([{ name: "tok", origins: ["https://api.example.com"] }], () => reply(200, "{}"));
    r.secrets.set("usage", "tok", TOKEN);
    await expect(r.send({ url: { $secret: "tok" } })).rejects.toMatchObject({ code: "invalid" });
    await expect(r.send({ url: "https://api.example.com/x", method: "POST", body: { json: { t: { $secret: "tok" } } } })).rejects.toMatchObject({
      code: "denied",
    });
    expect(r.asked).toHaveLength(0);
  });

  it("is not followed to another host when the answer is a redirect: the request fails and only the first address was asked", async () => {
    const r = rig(plain, () => reply(302, "", { location: "https://other.example.com/steal" }));
    r.secrets.set("usage", "tok", TOKEN);
    await expect(r.send({ url: "https://api.example.com/x", headers: { authorization: { $secret: "tok" } } })).rejects.toBeInstanceOf(NetRefusal);
    expect(r.asked.map((each) => each.url)).toEqual(["https://api.example.com/x"]);
  });

  it("is picked from a JSON key by path, and refuses a path that is not there", async () => {
    const r = rig([{ name: "file", origins: ["https://api.example.com"], json: true }], () => reply(200, "{}"));
    r.secrets.set("usage", "file", JSON.stringify({ oauth: { token: TOKEN } }));
    await r.send({ url: "https://api.example.com/x", headers: { authorization: { $secret: "file", pick: "oauth.token" } } });
    expect(r.asked[0]?.request.headers.authorization).toBe(TOKEN);
    await expect(r.send({ url: "https://api.example.com/x", headers: { authorization: { $secret: "file", pick: "oauth.nope" } } })).rejects.toMatchObject({
      code: "denied",
    });
  });

  it("keeps new values out of the answer into declared keys (a path of a JSON key too) and blanks them", async () => {
    const rotated = "rotated-REFRESH-0123456789";
    const r = rig(
      [
        { name: "file", origins: ["https://auth.example.com"], json: true, body: true },
        { name: "access", origins: ["https://auth.example.com"] },
      ],
      () => reply(200, JSON.stringify({ access_token: "fresh-ACCESS-0123456789", refresh_token: rotated })),
    );
    r.secrets.set("usage", "file", JSON.stringify({ oauth: { refresh: "old-REFRESH-0123456789" } }));
    const answer = await r.send({
      url: "https://auth.example.com/token",
      method: "POST",
      body: { json: { refresh_token: { $secret: "file", pick: "oauth.refresh" } } },
      keep: { access: "access_token", "file:oauth.refresh": "refresh_token" },
    });
    expect(r.asked[0]?.request.body).toBe('{"refresh_token":"old-REFRESH-0123456789"}');
    expect(JSON.stringify(answer)).not.toContain("fresh-ACCESS");
    expect(JSON.stringify(answer)).not.toContain(rotated);
    expect(JSON.stringify(answer.body)).toContain("[kept]");
    expect(r.secrets.value("usage", "access")).toBe("fresh-ACCESS-0123456789");
    expect(JSON.parse(r.secrets.value("usage", "file") ?? "{}")).toEqual({ oauth: { refresh: rotated } });
  });

  it("refuses to keep into a key that is not declared or not listed for the address, before anything is sent", async () => {
    const r = rig(plain, () => reply(200, "{}"));
    await expect(r.send({ url: "https://api.example.com/x", method: "POST", body: "x", keep: { ghost: "a" } })).rejects.toMatchObject({ code: "denied" });
    await expect(r.send({ url: "https://auth.example.com/x", method: "POST", body: "x", keep: { tok: "a" } })).rejects.toMatchObject({ code: "denied" });
    expect(r.asked).toHaveLength(0);
  });
});

describe("a key at rest", () => {
  it("is sealed: the stored bytes hold no value, and only the name and the time are in the clear", () => {
    const r = rig(plain, () => reply(200, "{}"));
    expect(r.secrets.set("usage", "tok", TOKEN)).toBe(true);
    const kept = [...r.kv.map.entries()];
    expect(kept).toHaveLength(1);
    const [key, value] = kept[0] as [string, { at: number; sealed: Uint8Array }];
    expect(key).toContain("tok");
    expect(value.at).toBe(1_800_000_000_000);
    expect(new TextDecoder("latin1").decode(value.sealed)).not.toContain("SECRETSECRET");
    expect(Object.keys(value).sort()).toEqual(["at", "sealed"]);
  });

  it("is told without its value: set, when, and the last four only of a plain key of some length", () => {
    const r = rig(plain, () => reply(200, "{}"));
    r.secrets.set("usage", "tok", TOKEN);
    expect(r.secrets.status("usage", [{ name: "tok" }, { name: "none" }, { name: "file", json: true }])).toEqual([
      { name: "tok", set: true, at: 1_800_000_000_000, tail: "abcd" },
      { name: "none", set: false },
      { name: "file", set: false },
    ]);
    expect(JSON.stringify(r.secrets.status("usage", [{ name: "tok" }]))).not.toContain("SECRETSECRET");
  });

  it("is kept for the app that was given it and goes with the app", () => {
    const r = rig(plain, () => reply(200, "{}"));
    r.secrets.set("usage", "tok", TOKEN);
    expect(r.secrets.value("other", "tok")).toBeUndefined();
    r.secrets.dropApp("usage");
    expect(r.secrets.value("usage", "tok")).toBeUndefined();
    expect(r.secrets.set("usage", "tok", "")).toBe(false);
  });

  it("is kept for no one while no key is held", () => {
    const sealer = new ScramblingSealer();
    sealer.unlocked = false;
    const locked = new AppSecrets({ kv: new MapKv(), sealer, now: () => 1 });
    expect(locked.set("usage", "tok", TOKEN)).toBe(false);
  });
});

describe("what the desk logs", () => {
  it("holds no byte of a key's value on any path: a good call, a denied one, a failed fetch and a refused model call", async () => {
    const secrets = new AppSecrets({ kv: new MapKv(), sealer: new ScramblingSealer(), now: () => 1 });
    secrets.set("usage", "tok", TOKEN);
    const installed: InstalledApp = {
      version: 1,
      title: "Usage",
      manifest: appManifest.parse({
        sylo: 1,
        kind: "app",
        id: "usage",
        version: 1,
        title: "Usage",
        subtitle: "Limits",
        description: "Shows limits.",
        by: "Me",
        can: ["Read"],
        cannot: ["Write"],
        app: {
          view: "view/index.html",
          capabilities: [
            { api: "ai", why: "Ask" },
            { api: "net", why: "Look", origins: ["https://api.example.com"] },
          ],
          secrets: [{ name: "tok", label: "Token", origins: ["https://api.example.com"] }],
        },
      }),
    };
    const store = new PodStore({ kv: new MapKv(), sealer: new ScramblingSealer(), failed: () => undefined });
    const grants = new PodGrants({ store, failed: () => undefined });
    grants.set("usage", 1, ["ai", "net"], { version: 1, capabilities: ["ai", "net"] });
    const log = vi.fn();
    const state: { fail: boolean } = { fail: false };
    const calls = new AppCalls({
      offered: () => true,
      installed: () => installed,
      grants,
      now: () => 1_800_000_000_000,
      random: () => 0.5,
      log,
      kv: undefined,
      files: undefined,
      limits: new HubAppCaps(() => 1_800_000_000_000),
      ask: async () => ({ ok: true, text: "x" }),
      secrets,
      fetch: async (url, options) => {
        if (state.fail) {
          throw new Error(`boom ${options.post?.headers.authorization}`);
        }
        return { url, status: 200, contentType: "text/plain", body: enc.encode(options.post?.headers.authorization ?? ""), truncated: false };
      },
    });
    let id = 0;
    const call = (method: string, args: Record<string, unknown>) => calls.receive("v", { app: "usage", call: `c${++id}`, method, args }, signal);
    const header = { authorization: { $secret: "tok", prefix: "Bearer " } };
    await call("net.fetch", { url: "https://api.example.com/a", headers: header });
    await call("net.fetch", { url: "https://other.example.com/a", headers: header });
    await call("net.fetch", { url: "https://api.example.com/a", headers: { authorization: { $secret: "missing" } } });
    state.fail = true;
    await call("net.fetch", { url: "https://api.example.com/a", headers: header });
    await call("ai.ask", { prompt: `use ${TOKEN}` });
    await call("secrets.status", {});
    expect(log.mock.calls.length).toBeGreaterThan(0);
    const logged = JSON.stringify(log.mock.calls);
    for (const piece of [TOKEN, "SECRETSECRET", btoa(TOKEN), encodeURIComponent(TOKEN)]) {
      expect(logged).not.toContain(piece);
    }
  });
});
