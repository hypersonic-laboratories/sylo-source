// The app's device against the real crypto core (the module crypto/wasm builds, loaded as Node loads it), and a backend that checks what it
// receives with the core as the backend does: the genesis opens a chain, and the registration's request proof verifies under it.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { devicePlatform, enrollDevice, type FetchFn } from "./enroll.ts";

const ORIGIN = "https://api.example.com";
const NOW = Date.UTC(2026, 9, 8, 12, 0, 0);

/** A backend that takes the genesis and the registration, checking both with its own instance of the core. */
function checkingBackend(answer: { readonly bundle?: Response } = {}) {
  const backend = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const seen: { genesis?: Uint8Array | undefined; platform?: unknown; proofOk?: boolean; device?: string | undefined } = {};
  const register = (pathname: string, body: string, headers: Headers): Response => {
    const opened = backend.openChain({ heads: [seen.genesis ?? new Uint8Array()], pinned: null });
    if (!opened.ok) {
      return Response.json({ error: "no_bundle" }, { status: 409 });
    }
    const proof = decodeBase64url(headers.get("sylo-proof") ?? "") ?? new Uint8Array();
    const request = backend.requestDigest({ method: "PUT", target: pathname, body: new TextEncoder().encode(body) });
    seen.proofOk = opened.chain.verifyRequestProof({ proof, request, presence: false }).ok;
    seen.platform = JSON.parse(body).platform;
    seen.device = pathname.split("/").at(-1);
    return seen.proofOk ? Response.json({ device: seen.device, platform: seen.platform, at: NOW }) : Response.json({ error: "proof_refused" }, { status: 401 });
  };
  const fetchFn: FetchFn = async (url, init) => {
    const { pathname } = new URL(url);
    const body = String(init.body);
    if (init.method === "POST" && pathname === "/v1/bundle") {
      seen.genesis = decodeBase64url(JSON.parse(body).head);
      return answer.bundle ?? Response.json({ seq: 0, id: "x" });
    }
    if (init.method === "PUT" && pathname.startsWith("/v1/devices/")) {
      return register(pathname, body, new Headers(init.headers));
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  };
  return { fetch: fetchFn, seen };
}

const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

describe("the app's device", () => {
  it("makes its keys and genesis once, keeps them, and comes back as the same device", async () => {
    const store = memoryStore();
    const first = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
    const again = await AppDevice.open(store, "staging", { now: () => NOW + 1000, crypto });
    expect(again.identity).toEqual(first.identity);
    expect(again.id).toEqual(first.id);
    expect(again.genesis).toEqual(first.genesis);
    expect(first.identity).toHaveLength(32);
    await first.forget();
    const fresh = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
    expect(fresh.identity).not.toEqual(first.identity);
  });

  it("comes back as the same device from a store kept before it knew its chain, which held its genesis alone", async () => {
    const store = memoryStore();
    const first = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
    const kept = JSON.parse((await store.get("sylo.device")) ?? "{}");
    await store.set("sylo.device", JSON.stringify({ file: kept.file, genesis: kept.heads[0] }));
    const again = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
    expect(again.id).toEqual(first.id);
    expect(again.genesis).toEqual(first.genesis);
    expect(again.account()).toEqual(first.account());
  });

  it("enrolls: the backend takes its genesis, and its registration's request proof verifies", async () => {
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    const backend = checkingBackend();
    expect(await enrollDevice({ origin: ORIGIN, backendToken: "b", device, platform: "web", fetch: backend.fetch })).toEqual({ ok: true });
    expect(backend.seen.genesis).toEqual(device.genesis);
    expect(backend.seen.proofOk).toBe(true);
    expect(backend.seen.platform).toBe("web");
    expect(backend.seen.device).toBe(encodeBase64url(device.id));
  });

  it("registers as the phone it runs on, as the desktop app's system on Windows, macOS and Linux, and as the web everywhere else", async () => {
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    for (const os of ["android", "ios"] as const) {
      const backend = checkingBackend();
      expect(devicePlatform(os)).toBe(os);
      expect(await enrollDevice({ origin: ORIGIN, backendToken: "b", device, platform: devicePlatform(os), fetch: backend.fetch })).toEqual({ ok: true });
      expect(backend.seen.platform).toBe(os);
    }
    for (const desktop of ["windows", "macos", "linux"] as const) {
      const backend = checkingBackend();
      expect(devicePlatform("web", desktop)).toBe(desktop);
      expect(await enrollDevice({ origin: ORIGIN, backendToken: "b", device, platform: devicePlatform("web", desktop), fetch: backend.fetch })).toEqual({
        ok: true,
      });
      expect(backend.seen.platform).toBe(desktop);
    }
    expect(devicePlatform("web")).toBe("web");
    expect(devicePlatform("windows")).toBe("web");
    expect(devicePlatform("ios", "windows")).toBe("ios");
  });

  it("says when the account began elsewhere, or the sign-in named another identity", async () => {
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    const taken = checkingBackend({ bundle: Response.json({ error: "head_conflict" }, { status: 409 }) });
    expect(await enrollDevice({ origin: ORIGIN, backendToken: "b", device, platform: "web", fetch: taken.fetch })).toEqual({
      ok: false,
      problem: "account_exists",
    });
    const mismatch = checkingBackend({ bundle: Response.json({ error: "bundle_refused", detail: "key_mismatch" }, { status: 400 }) });
    expect(await enrollDevice({ origin: ORIGIN, backendToken: "b", device, platform: "web", fetch: mismatch.fetch })).toEqual({
      ok: false,
      problem: "identity_mismatch",
    });
    const offline: FetchFn = () => Promise.reject(new TypeError("offline"));
    expect(await enrollDevice({ origin: ORIGIN, backendToken: "b", device, platform: "web", fetch: offline })).toEqual({ ok: false, problem: "network" });
  });

  it("names a new routine by an id that never starts with -, which `sylo schedule` would read as a flag", async () => {
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    // Two draws of sixteen bytes whose base64url starts with `-` (62 is the top six bits of 0xf8), then the platform's own.
    const dashed = <T extends ArrayBufferView | null>(array: T): T => {
      if (array instanceof Uint8Array) {
        array.fill(0xf8);
      }
      return array;
    };
    const fill = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementationOnce(dashed).mockImplementationOnce(dashed);
    try {
      const signed = await device.signRoutine({ schedule: { tz: "Europe/Lisbon", at: [420] }, scopes: ["core"] });
      expect(fill.mock.calls.slice(0, 3).map(([array]) => array?.byteLength)).toEqual([16, 16, 16]);
      expect(signed.ok && signed.routine).toMatch(/^[A-Za-z0-9_][A-Za-z0-9_-]{21}$/);
    } finally {
      fill.mockRestore();
    }
  });
});
