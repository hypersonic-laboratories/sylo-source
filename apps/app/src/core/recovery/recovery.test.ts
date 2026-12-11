// Recovery words against the real crypto core (the module crypto/wasm builds, loaded as Node loads it) and a backend that checks what it gets
// with its own instance of the core, as the real one does: a device shows words and saves their wrap; another device joins the account with
// them, adds itself in a head the backend verifies, registers by its own proof, and signs sessions your Sylo opens.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { ENGLISH_WORDS } from "@sylo/protocol/recovery-words";
import { describe, expect, it, vi } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { SPARE_KEY } from "../device/shelf.ts";
import { scrubbed } from "../errors/options.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { platformKitStore, type SavedKit, savedKit } from "./kit-store.ts";
import { saveProblemLine } from "./lines.ts";
import { createRecovery, type Recovery, type RecoveryDevices } from "./recovery.ts";
import { fakeNativeKitStore } from "./test-kit-store.ts";

const ORIGIN = "https://api.example.com";
const NOW = Date.UTC(2026, 9, 9, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

/** A request as the backend got it: its method, its target as sent, and its body's text. */
interface Sent {
  readonly method: string;
  readonly target: string;
  readonly body: string;
}

/** A backend holding one account's heads, wrap and registrations, checking heads and request proofs with the core. */
class CheckingBackend {
  readonly core = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  readonly heads: Uint8Array[] = [];
  readonly registered = new Map<string, string>();
  readonly sent: string[] = [];
  wrap: { readonly wrap: Uint8Array; readonly at: number } | undefined;
  conflicts = 0;
  /** Whether requests fail as they do without a connection. */
  readonly connection: { isUp: boolean } = { isUp: true };
  /** Whether device registrations reach the backend. */
  readonly registration: { reaches: boolean } = { reaches: true };
  /** How storing a wrap goes wrong while the rest of the connection works: its answer is lost on the way back (it is stored all the same), or it fails before it is stored. */
  readonly storing: { lostReply: boolean; failsBefore: boolean } = { lostReply: false, failsBefore: false };
  /** How the backend answers a wrap instead of storing it, when set. */
  refusal: { readonly status: number; readonly error: string } | undefined;

  readonly fetch: FetchFn = async (url, init) => {
    if (!this.connection.isUp) {
      throw new TypeError("offline");
    }
    const { pathname, search } = new URL(url);
    const request: Sent = { method: init.method ?? "GET", target: `${pathname}${search}`, body: init.body === undefined ? "" : String(init.body) };
    this.sent.push(request.target, request.body);
    const proof = new Headers(init.headers).get("sylo-proof");
    const route = `${request.method} ${pathname.startsWith("/v1/devices/") ? "/v1/devices/{device}" : pathname}`;
    switch (route) {
      case "GET /v1/bundle":
        return Response.json({ heads: this.heads.slice(Number(new URLSearchParams(search).get("from") ?? "0")).map(encodeBase64url) });
      case "POST /v1/bundle":
        return this.#postHead(decodeBase64url(JSON.parse(request.body).head) ?? new Uint8Array());
      case "GET /v1/ark-wrap":
        return this.#getWrap();
      case "PUT /v1/ark-wrap": {
        if (this.storing.failsBefore) {
          throw new TypeError("offline");
        }
        const answered = this.#putWrap(request, proof);
        if (this.storing.lostReply) {
          throw new TypeError("offline");
        }
        return answered;
      }
      case "PUT /v1/devices/{device}":
        if (!this.registration.reaches) {
          throw new TypeError("offline");
        }
        return this.#register(request, pathname.split("/").at(-1) ?? "", proof);
      default:
        return Response.json({ error: "not_found" }, { status: 404 });
    }
  };

  chain() {
    const opened = this.core.openChain({ heads: this.heads, pinned: null });
    if (!opened.ok) {
      throw new Error(`the backend's chain doesn't open: ${opened.code}`);
    }
    return opened.chain;
  }

  #getWrap(): Response {
    const kept = this.wrap;
    if (kept === undefined) {
      return Response.json({ error: "wrap_not_found" }, { status: 404 });
    }
    return Response.json({ wrap: encodeBase64url(kept.wrap), id: encodeBase64url(new Uint8Array(32)), at: kept.at });
  }

  #putWrap(request: Sent, proof: string | null): Response {
    if (this.refusal !== undefined) {
      return Response.json({ error: this.refusal.error }, { status: this.refusal.status });
    }
    if (this.#proven(request, proof) === undefined) {
      return Response.json({ error: "proof_refused" }, { status: 401 });
    }
    this.wrap = { wrap: decodeBase64url(JSON.parse(request.body).wrap) ?? new Uint8Array(), at: NOW };
    return Response.json({ id: encodeBase64url(new Uint8Array(32)), at: NOW });
  }

  #register(request: Sent, device: string, proof: string | null): Response {
    if (this.#proven(request, proof) !== device) {
      return Response.json({ error: "wrong_device" }, { status: 403 });
    }
    const { platform } = JSON.parse(request.body);
    this.registered.set(device, platform);
    return Response.json({ device, platform, at: NOW });
  }

  #postHead(head: Uint8Array): Response {
    if (this.conflicts > 0) {
      this.conflicts -= 1;
      return Response.json({ error: "head_conflict" }, { status: 409 });
    }
    const extended = this.chain().extend(head);
    if (!extended.ok) {
      return Response.json({ error: "bundle_refused", detail: extended.code }, { status: 400 });
    }
    this.heads.push(head);
    return Response.json({ seq: extended.seq, id: encodeBase64url(extended.head) });
  }

  // The device whose proof covers this exact request (rule 86), base64url, or undefined.
  #proven(sent: Sent, proof: string | null): string | undefined {
    const request = this.core.requestDigest({ method: sent.method, target: sent.target, body: new TextEncoder().encode(sent.body) });
    const verified = this.chain().verifyRequestProof({ proof: decodeBase64url(proof ?? "") ?? new Uint8Array(), request, presence: false });
    return verified.ok ? encodeBase64url(verified.device) : undefined;
  }
}

/** A device's recovery as `thisDevice` wires it, with the test's core and clock; `reportSave` hears a failed save's code. */
function recoveryOf(backend: CheckingBackend, store: DeviceStore, onJoined?: () => void, reportSave?: (code: string) => void, kit?: SavedKit): Recovery {
  let opened: Promise<AppDevice> | undefined;
  const open = () => {
    opened ??= AppDevice.open(store, "staging", { now: () => NOW, crypto });
    return opened;
  };
  const devices: RecoveryDevices = {
    current: open,
    join: (input) => AppDevice.join(store, "staging", input, { now: () => NOW, crypto }),
    joined: async (joining) => {
      // The device kept here is set aside first, never written over; one that started no account waits as the spare.
      await (await open()).keepAt(SPARE_KEY);
      opened = joining.keep();
      await opened;
    },
  };
  return createRecovery({
    target: { origin: ORIGIN, backendToken: async () => "backend-token", fetch: backend.fetch },
    devices,
    platform: "web",
    ...(onJoined === undefined ? {} : { onJoined }),
    ...(reportSave === undefined ? {} : { reportSave }),
    ...(kit === undefined ? {} : { kit }),
  });
}

/** An account a first device started, as enrolling leaves it at the backend, with the words that device made and saved. */
async function account(reportSave?: (code: string) => void) {
  const backend = new CheckingBackend();
  const first = memoryStore();
  const device = await AppDevice.open(first, "staging", { now: () => NOW, crypto });
  backend.heads.push(device.genesis);
  const recovery = recoveryOf(backend, first, undefined, reportSave);
  const shown = await recovery.show();
  if (shown === undefined) {
    throw new Error("the first device made no words");
  }
  return { backend, device, recovery, shown };
}

describe("recovery words on the device that holds the account root key", () => {
  it("shows 24 words of the English list and saves their wrap with the device's proof, after which the account has words", async () => {
    const { backend, recovery, shown } = await account();
    expect(shown.words).toHaveLength(24);
    expect(shown.words.every((word) => ENGLISH_WORDS.includes(word))).toBe(true);
    expect(await recovery.status()).toEqual({ kind: "none" });
    expect(await shown.save()).toEqual({ ok: true });
    expect(await recovery.status()).toEqual({ kind: "made", at: NOW });
    expect(backend.wrap).toBeDefined();
  });

  it("says when the wrap couldn't be saved or the status read, as a network problem, and reports the code", async () => {
    const reported: string[] = [];
    const { backend, recovery, shown } = await account((code) => reported.push(code));
    backend.connection.isUp = false;
    expect(await shown.save()).toEqual({ ok: false, problem: "network" });
    expect(await recovery.status()).toEqual({ kind: "unknown" });
    expect(reported).toEqual(["put_ark_wrap:unreachable"]);
  });

  it("says when the backend refused the wrap, apart from a network problem, and reports its code", async () => {
    const reported: string[] = [];
    const { backend, shown } = await account((code) => reported.push(code));
    backend.refusal = { status: 409, error: "no_bundle" };
    expect(await shown.save()).toEqual({ ok: false, problem: "refused" });
    backend.refusal = { status: 503, error: "unavailable" };
    expect(await shown.save()).toEqual({ ok: false, problem: "network" });
    expect(reported).toEqual(["put_ark_wrap:409:no_bundle", "put_ark_wrap:503"]);
    expect(backend.wrap).toBeUndefined();
  });

  it("tells the person to check their connection only when it was the connection", () => {
    expect(saveProblemLine("network")).toContain("connection");
    expect(saveProblemLine("refused")).not.toContain("connection");
    expect(saveProblemLine("refused")).toContain("won't work");
  });
});

describe("joining an account with the recovery words", () => {
  it("makes this device the account's: a head adding it, its registration, and sessions your Sylo opens", async () => {
    const { backend, device: first, shown } = await account();
    await shown.save();
    const second = memoryStore();
    const before = await AppDevice.open(second, "staging", { now: () => NOW, crypto });
    expect(before.account()).not.toEqual(first.account());
    const onJoined = vi.fn();
    expect(await recoveryOf(backend, second, onJoined).join(shown.words.join(" "))).toEqual({ ok: true });
    expect(onJoined).toHaveBeenCalledOnce();
    expect(backend.heads).toHaveLength(2);

    const joined = await AppDevice.open(second, "staging", { now: () => NOW, crypto });
    expect(joined.account()).toEqual(first.account());
    expect(joined.id).not.toEqual(first.id);
    expect([...backend.registered]).toEqual([[encodeBase64url(joined.id), "web"]]);
    // Your Sylo, pinned on the backend's chain, opens the keys of a session the joined device signs.
    const sylo = backend.core.createActivation();
    const session = joined.signSession(encodeBase64url(sylo.keyObject));
    expect(session).toBeDefined();
    const sealed = decodeBase64url(session?.frame.sealedKeys ?? "") ?? new Uint8Array();
    expect(sylo.openIntentKeys({ chain: backend.chain(), intent: session?.intent ?? new Uint8Array(), now: NOW + 1, sealed }).ok).toBe(true);
  });

  it("signs again on the newer chain when another device's head landed first", async () => {
    const { backend, shown } = await account();
    await shown.save();
    backend.conflicts = 1;
    expect(await recoveryOf(backend, memoryStore()).join(shown.words.join(" "))).toEqual({ ok: true });
    expect(backend.heads).toHaveLength(2);
  });

  it("is on the account once its head is stored, even when its registration doesn't reach the backend", async () => {
    const { backend, shown } = await account();
    await shown.save();
    backend.registration.reaches = false;
    const onJoined = vi.fn();
    expect(await recoveryOf(backend, memoryStore(), onJoined).join(shown.words.join(" "))).toEqual({ ok: true });
    expect(onJoined).toHaveBeenCalledOnce();
    expect(backend.heads).toHaveLength(2);
    expect(backend.registered.size).toBe(0);
  });

  it("says how many words it read, then which word it doesn't know, before asking the backend anything", async () => {
    const { backend, shown } = await account();
    await shown.save();
    const recovery = recoveryOf(backend, memoryStore());
    const asked = backend.sent.length;
    expect(await recovery.join(shown.words.slice(1).join(" "))).toEqual({ ok: false, problem: { kind: "count", count: 23 } });
    const misspelt = [...shown.words];
    misspelt[2] = "qwerty";
    expect(await recovery.join(misspelt.join(" "))).toEqual({ ok: false, problem: { kind: "unknown", index: 3, word: "qwerty" } });
    expect(backend.sent).toHaveLength(asked);
  });

  it("says the words don't match for another account's words and for words in the wrong order, and keeps nothing", async () => {
    const { backend, shown } = await account();
    await shown.save();
    const other = await account();
    const store = memoryStore();
    const recovery = recoveryOf(backend, store);
    expect(await recovery.join(other.shown.words.join(" "))).toEqual({ ok: false, problem: { kind: "mismatch" } });
    // Two words that differ: a list can hold one word twice, and swapping a word with itself leaves the words as they were.
    const swapped = [...shown.words];
    const apart = swapped.findIndex((word) => word !== swapped[0]);
    expect(apart).toBeGreaterThan(0);
    [swapped[0], swapped[apart]] = [swapped[apart] ?? "", swapped[0] ?? ""];
    expect(await recovery.join(swapped.join(" "))).toEqual({ ok: false, problem: { kind: "mismatch" } });
    expect(backend.heads).toHaveLength(1);
    expect(await store.get("sylo.device")).toBeUndefined();
  });

  it("says when the account has no words yet, and when the backend can't be reached", async () => {
    const { backend, shown } = await account();
    const recovery = recoveryOf(backend, memoryStore());
    expect(await recovery.join(shown.words.join(" "))).toEqual({ ok: false, problem: { kind: "no-words" } });
    await shown.save();
    backend.connection.isUp = false;
    expect(await recovery.join(shown.words.join(" "))).toEqual({ ok: false, problem: { kind: "network" } });
  });
});

/** An account whose first device has the Kit store of a phone signed in to it, and a second phone on another device with the same store (synced). */
async function accountWithKit(kind = "synced") {
  const native = fakeNativeKitStore(kind);
  const store = platformKitStore(native);
  if (store === undefined) {
    throw new Error("no store");
  }
  const kitOf = (accountId: string) => savedKit(store, async () => accountId);
  const backend = new CheckingBackend();
  const first = memoryStore();
  const device = await AppDevice.open(first, "staging", { now: () => NOW, crypto });
  backend.heads.push(device.genesis);
  const id = encodeBase64url(device.account());
  const recovery = recoveryOf(backend, first, undefined, undefined, kitOf(id));
  return { native, backend, id, recovery, kitOf };
}

describe("the Emergency Kit saved for the account (a phone's credential store)", () => {
  it("is saved after the wrap, and the saved words join a new device to the account", async () => {
    const { native, backend, id, recovery, kitOf } = await accountWithKit();
    const shown = await recovery.show();
    expect(await shown?.save()).toEqual({ ok: true });
    expect(await shown?.keep?.()).toEqual({ ok: true, keeping: "synced" });
    expect(native.items.get(id)).toBe(shown?.words.join(" "));
    // a new phone on the same synced store: finds the Kit by the account and joins with it, typing nothing
    const found = await kitOf(id).find();
    expect(found).toBe(shown?.words.join(" "));
    expect(await recoveryOf(backend, memoryStore()).join(found ?? "")).toEqual({ ok: true });
  });

  it("writes nothing to the store before the account has the words: a keep ahead of the save is refused", async () => {
    const { native, recovery } = await accountWithKit();
    const shown = await recovery.show();
    expect(await shown?.keep?.()).toEqual({ ok: false });
    expect(native.calls).toEqual([]);
    expect(native.items.size).toBe(0);
  });

  it("is not kept where the store only keeps it on this phone: that is not a saved Kit", async () => {
    const { recovery } = await accountWithKit("local");
    const shown = await recovery.show();
    await shown?.save();
    expect(await shown?.keep?.()).toEqual({ ok: false });
  });

  it("leaves the Kit as it was when the account refuses the new words, and a keep after that still writes nothing", async () => {
    const { native, backend, id, recovery } = await accountWithKit();
    const old = await recovery.show();
    await old?.save();
    await old?.keep?.();
    const rotated = await recovery.show();
    backend.refusal = { status: 409, error: "no_bundle" };
    expect(await rotated?.save()).toEqual({ ok: false, problem: "refused" });
    expect(await rotated?.keep?.()).toEqual({ ok: false });
    expect(native.items.get(id)).toBe(old?.words.join(" "));
  });

  it("leaves the Kit as it was when the words couldn't reach the account, whether or not the screen is ever left: no unconfirmed words in the store", async () => {
    const { native, backend, id, recovery } = await accountWithKit();
    const old = await recovery.show();
    await old?.save();
    await old?.keep?.();
    const rotated = await recovery.show();
    backend.connection.isUp = false;
    expect(await rotated?.save()).toEqual({ ok: false, problem: "network" });
    expect(await rotated?.keep?.()).toEqual({ ok: false });
    expect(native.items.get(id)).toBe(old?.words.join(" "));
    // and a first Kit is not made either
    const fresh = await accountWithKit();
    const first = await fresh.recovery.show();
    fresh.backend.refusal = { status: 409, error: "no_bundle" };
    await first?.save();
    await first?.keep?.();
    expect(fresh.native.items.size).toBe(0);
  });

  it("is kept when the save landed but its answer was lost: the account serves these words' wrap, so the Kit is not left on old words", async () => {
    const { native, backend, id, recovery } = await accountWithKit();
    const old = await recovery.show();
    await old?.save();
    await old?.keep?.();
    const rotated = await recovery.show();
    backend.storing.lostReply = true;
    expect(await rotated?.save()).toEqual({ ok: true });
    expect(await rotated?.keep?.()).toEqual({ ok: true, keeping: "synced" });
    expect(native.items.get(id)).toBe(rotated?.words.join(" "));
  });

  it("is still a network failure when the save did not land: the account serves the old words' wrap, and the Kit is left as it was", async () => {
    const { native, backend, id, recovery } = await accountWithKit();
    const old = await recovery.show();
    await old?.save();
    await old?.keep?.();
    const rotated = await recovery.show();
    backend.storing.failsBefore = true;
    expect(await rotated?.save()).toEqual({ ok: false, problem: "network" });
    expect(await rotated?.keep?.()).toEqual({ ok: false });
    expect(native.items.get(id)).toBe(old?.words.join(" "));
    backend.storing.failsBefore = false;
    expect(await rotated?.save()).toEqual({ ok: true });
  });

  it("is not sent to the account again once it took the words: a retry after the Kit failed is never read as the words not being saved", async () => {
    const { backend, recovery } = await accountWithKit();
    const shown = await recovery.show();
    expect(await shown?.save()).toEqual({ ok: true });
    const sent = backend.sent.length;
    // a second try would be refused or dropped; it is not made
    backend.refusal = { status: 429, error: "too_many" };
    expect(await shown?.save()).toEqual({ ok: true });
    backend.refusal = undefined;
    backend.connection.isUp = false;
    expect(await shown?.save()).toEqual({ ok: true });
    expect(backend.sent).toHaveLength(sent);
  });

  it("is not written where the store would keep it only on this phone: a Kit that is backed up is not replaced by one that is not", async () => {
    const { native, id, recovery } = await accountWithKit();
    const old = await recovery.show();
    await old?.save();
    await old?.keep?.();
    native.kind = "local";
    const rotated = await recovery.show();
    await rotated?.save();
    expect(await rotated?.keep?.()).toEqual({ ok: false });
    expect(native.items.get(id)).toBe(old?.words.join(" "));
  });

  it("is written once the retry reaches the account: the same words are tried again, and then kept", async () => {
    const { native, backend, id, recovery } = await accountWithKit();
    const shown = await recovery.show();
    backend.connection.isUp = false;
    expect(await shown?.save()).toEqual({ ok: false, problem: "network" });
    expect(native.items.size).toBe(0);
    backend.connection.isUp = true;
    expect(await shown?.save()).toEqual({ ok: true });
    expect(await shown?.keep?.()).toEqual({ ok: true, keeping: "synced" });
    expect(native.items.get(id)).toBe(shown?.words.join(" "));
  });

  it("is replaced by new words the person keeps again: the old Kit no longer opens the account, and the saved one does", async () => {
    const { native, backend, id, recovery, kitOf } = await accountWithKit();
    const old = await recovery.show();
    await old?.save();
    await old?.keep?.();
    const rotated = await recovery.show();
    expect(rotated?.words).not.toEqual(old?.words);
    expect(await rotated?.save()).toEqual({ ok: true });
    expect(await rotated?.keep?.()).toEqual({ ok: true, keeping: "synced" });
    expect(native.items.get(id)).toBe(rotated?.words.join(" "));
    expect(await recoveryOf(backend, memoryStore()).join(old?.words.join(" ") ?? "")).toEqual({ ok: false, problem: { kind: "mismatch" } });
    expect(await recoveryOf(backend, memoryStore()).join((await kitOf(id).find()) ?? "")).toEqual({ ok: true });
  });

  it("is never written by a plain save: new words the person didn't choose to keep leave the stored Kit as it was", async () => {
    const { native, id, recovery } = await accountWithKit();
    const old = await recovery.show();
    await old?.save();
    await old?.keep?.();
    const writes = native.calls.filter((call) => call.startsWith("save:") || call.startsWith("forget:")).length;
    const rotated = await recovery.show();
    expect(await rotated?.save()).toEqual({ ok: true });
    expect(native.items.get(id)).toBe(old?.words.join(" "));
    expect(native.calls.filter((call) => call.startsWith("save:") || call.startsWith("forget:"))).toHaveLength(writes);
  });

  it("is not started by new words where none was saved", async () => {
    const { native, recovery } = await accountWithKit();
    const shown = await recovery.show();
    expect(await shown?.save()).toEqual({ ok: true });
    expect(native.items.size).toBe(0);
  });

  it("is not offered where the phone has no store", async () => {
    const { backend, recovery } = await account();
    expect(recovery.kit).toBeUndefined();
    const shown = await recovery.show();
    expect(shown?.keep).toBeUndefined();
    await shown?.save();
    expect(backend.wrap).toBeDefined();
  });

  it("never reaches the backend in a request: keeping the words sends it nothing", async () => {
    const { backend, recovery } = await accountWithKit();
    const shown = await recovery.show();
    await shown?.save();
    const before = backend.sent.length;
    await shown?.keep?.();
    expect(backend.sent).toHaveLength(before);
    const words = shown?.words ?? [];
    for (const [index, word] of words.entries()) {
      expect(backend.sent.join("\n")).not.toContain(`${word} ${words[index + 1] ?? ""}`);
    }
  });
});

describe("where the words go", () => {
  it("never in a request to the backend, whether shown, saved or entered", async () => {
    const { backend, shown } = await account();
    await shown.save();
    await recoveryOf(backend, memoryStore()).join(shown.words.join(" "));
    const everything = backend.sent.join("\n");
    expect(everything).not.toContain(shown.words.join(" "));
    for (const [index, word] of shown.words.entries()) {
      const pair = `${word} ${shown.words[index + 1] ?? ""}`;
      expect(everything).not.toContain(pair);
    }
  });

  it("never in an error event: the scrubber keeps no message, value or extra a caught error could carry them in", () => {
    const words = ENGLISH_WORDS.slice(100, 124).join(" ");
    const event = {
      message: words,
      exception: { values: [{ type: "Error", value: words, stacktrace: { frames: [{ function: "join", vars: { words } }] } }] },
      extra: { words },
      breadcrumbs: [{ message: words }],
      tags: { component: "app", site: words },
      contexts: { recovery: { words } },
    };
    expect(JSON.stringify(scrubbed(event))).not.toContain(ENGLISH_WORDS[100]);
  });
});
