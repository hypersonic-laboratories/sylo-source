// The ceremony gate (DESIGN-3 section 2.7): in the frame only after 500 ms of visibility, else in the top-level window, joined over a channel
// that carries the raw fields back; the window answers only a request that carries its nonce.
import { describe, expect, it } from "vitest";
import { Authenticator } from "./authenticator.fixture.ts";
import { CEREMONY_PATH, Ceremonies, type ChannelLike, fromWire, serveCeremony, toWire, WINDOW_MS } from "./ceremony.ts";
import { assertionOptions, creationOptions } from "./passkey.ts";
import { VISIBLE_FOR_MS, VisibilityGate } from "./visible.ts";

/** A channel pair: what one end posts the other hears, a tick later, as a BroadcastChannel delivers to the others of its name. */
function channels() {
  const ends = [new Set<(event: { data: unknown }) => void>(), new Set<(event: { data: unknown }) => void>()];
  const end = (mine: number): ChannelLike & { closed: boolean } => ({
    closed: false,
    postMessage(message) {
      const copy = structuredClone(message);
      queueMicrotask(() => {
        for (const listener of ends[1 - mine] ?? []) {
          listener({ data: copy });
        }
      });
    },
    addEventListener: (_type, listener) => void ends[mine]?.add(listener),
    removeEventListener: (_type, listener) => void ends[mine]?.delete(listener),
    close() {
      this.closed = true;
    },
  });
  return { frame: end(0), window: end(1) };
}

const gateSince = (since: number | undefined): VisibilityGate => {
  const gate = new VisibilityGate((_element, listener) => {
    if (since !== undefined) {
      listener({ time: since, intersectionRatio: 1, isVisible: true });
    }
    return () => undefined;
  });
  gate.watch({});
  return gate;
};

const random = (n: number) => new Uint8Array(n).fill(7);
const options = () => assertionOptions({ rpId: "keys.example", challenge: new Uint8Array(32), salt: new Uint8Array(32).fill(3) });
const timers = { setTimeout: () => 1, clearTimeout: () => undefined };

describe("ceremonies", () => {
  it("unlock_needs_click_in_visible_frame: a click 499 ms after the button was seen takes the window, one at 500 ms runs in the frame", async () => {
    for (const [at, inFrame] of [
      [VISIBLE_FOR_MS - 1, false],
      [VISIBLE_FOR_MS, true],
    ] as const) {
      const authenticator = new Authenticator({ cancel: true });
      const opened: string[] = [];
      const pair = channels();
      const ceremonies = new Ceremonies({
        passkeys: authenticator,
        gate: gateSince(1000),
        openWindow: (nonce) => {
          opened.push(nonce);
          return { closed: false, close: () => undefined };
        },
        channel: () => pair.frame,
        random,
        ...timers,
      });
      const run = ceremonies.run("get", options(), { timeStamp: 1000 + at, isTrusted: true }, { kind: "get", words: "unlock" });
      run.catch(() => undefined);
      if (inFrame) {
        await expect(run).rejects.toMatchObject({ name: "NotAllowedError" });
        expect(authenticator.calls.map((call) => call.kind)).toEqual(["get"]);
        expect(opened).toEqual([]);
      } else {
        expect(opened).toHaveLength(1);
        expect(authenticator.calls).toEqual([]);
      }
    }
  });

  it("an untrusted click, a gate that never saw the button and a browser with no observer all take the window", () => {
    for (const [gate, click] of [
      [gateSince(1000), { timeStamp: 5000, isTrusted: false }],
      [gateSince(undefined), { timeStamp: 5000, isTrusted: true }],
      [new VisibilityGate(undefined), { timeStamp: 5000, isTrusted: true }],
    ] as const) {
      const authenticator = new Authenticator();
      const opened: string[] = [];
      const ceremonies = new Ceremonies({
        passkeys: authenticator,
        gate,
        openWindow: (nonce) => {
          opened.push(nonce);
          return { closed: false, close: () => undefined };
        },
        channel: () => channels().frame,
        random,
        ...timers,
      });
      ceremonies.run("get", options(), click, { kind: "get", words: "unlock" }).catch(() => undefined);
      expect(opened).toHaveLength(1);
      expect(authenticator.calls).toEqual([]);
    }
  });

  it("a refused window is a cancel, and one that never answers ends at its deadline", async () => {
    const refused = new Ceremonies({
      passkeys: new Authenticator(),
      gate: new VisibilityGate(undefined),
      openWindow: () => null,
      channel: () => channels().frame,
      random,
      ...timers,
    });
    await expect(refused.run("get", options(), { timeStamp: 0, isTrusted: true }, { kind: "get", words: "unlock" })).rejects.toMatchObject({
      name: "NotAllowedError",
    });
    const pair = channels();
    let fire: () => void = () => undefined;
    let waited = 0;
    const silent = new Ceremonies({
      passkeys: new Authenticator(),
      gate: new VisibilityGate(undefined),
      openWindow: () => ({ closed: false, close: () => undefined }),
      channel: () => pair.frame,
      random,
      setTimeout: (run, ms) => {
        fire = run;
        waited = ms;
        return 1;
      },
      clearTimeout: () => undefined,
    });
    const pending = silent.run("get", options(), { timeStamp: 0, isTrusted: true }, { kind: "get", words: "unlock" });
    expect(waited).toBe(WINDOW_MS);
    fire();
    await expect(pending).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(pair.frame.closed).toBe(true);
  });

  it("the frame takes nothing over the channel without its own nonce: another nonce's ready, cancel or credential is ignored", async () => {
    const pair = channels();
    const asked: unknown[] = [];
    pair.window.addEventListener("message", (event) => void asked.push(event.data));
    let opened = "";
    const ceremonies = new Ceremonies({
      passkeys: new Authenticator(),
      gate: new VisibilityGate(undefined),
      openWindow: (nonce) => {
        opened = nonce;
        return { closed: false, close: () => undefined };
      },
      channel: () => pair.frame,
      random,
      ...timers,
    });
    let settled = false;
    const pending = ceremonies.run("get", options(), { timeStamp: 0, isTrusted: true }, { kind: "get", words: "unlock" });
    void pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    const other = "0".repeat(32);
    expect(opened).not.toBe(other);
    const wire = { rawId: new ArrayBuffer(16), prfEnabled: true, prfFirst: new ArrayBuffer(32) };
    pair.window.postMessage({ nonce: other, ready: true });
    pair.window.postMessage({ nonce: other, cancelled: true });
    pair.window.postMessage({ nonce: other, credential: wire });
    pair.window.postMessage({ ready: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(asked).toEqual([]);
    expect(settled).toBe(false);
    // Its own nonce is heard.
    pair.window.postMessage({ nonce: opened, cancelled: true });
    await expect(pending).rejects.toMatchObject({ name: "NotAllowedError" });
  });

  it("the window path round-trips a real ceremony: the frame's options go over the channel, the credential's raw fields come back", async () => {
    const authenticator = new Authenticator();
    const pair = channels();
    const nonces: string[] = [];
    const created = await authenticator.create(
      creationOptions({ rpId: "keys.example", handle: new Uint8Array(16).fill(9), challenge: new Uint8Array(32).fill(1), salt: new Uint8Array(32).fill(3) }),
    );
    expect(created).toBeDefined();
    const ceremonies = new Ceremonies({
      passkeys: authenticator,
      gate: new VisibilityGate(undefined),
      openWindow: (nonce) => {
        nonces.push(nonce);
        void serveCeremony({ nonce, channel: pair.window, passkeys: authenticator, button: async () => undefined, close: () => undefined });
        return { closed: false, close: () => undefined };
      },
      channel: () => pair.frame,
      random,
      ...timers,
    });
    authenticator.calls.length = 0;
    const credential = (await ceremonies.run("get", options(), { timeStamp: 0, isTrusted: true }, { kind: "get", words: "unlock" })) as {
      rawId: ArrayBuffer;
      getClientExtensionResults(): { prf?: { results?: { first?: ArrayBuffer } } };
    };
    expect(authenticator.calls.map((call) => call.kind)).toEqual(["get"]);
    expect(nonces[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(credential.rawId.byteLength).toBeGreaterThan(0);
    expect(credential.getClientExtensionResults().prf?.results?.first?.byteLength).toBe(32);
  });

  it("the window ignores a request without its nonce, and a window whose person cancels answers cancelled", async () => {
    const pair = channels();
    const authenticator = new Authenticator({ cancel: true });
    const served = serveCeremony({
      nonce: "a".repeat(32),
      channel: pair.window,
      passkeys: authenticator,
      button: async () => undefined,
      close: () => undefined,
    });
    const heard: unknown[] = [];
    pair.frame.addEventListener("message", (event) => heard.push(event.data));
    pair.frame.postMessage({ nonce: "b".repeat(32), request: { kind: "get", options: {}, action: { kind: "get", words: "unlock" } } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(authenticator.calls).toEqual([]);
    pair.frame.postMessage({ nonce: "a".repeat(32), request: { kind: "get", options: options(), action: { kind: "get", words: "unlock" } } });
    await served;
    expect(heard).toContainEqual({ nonce: "a".repeat(32), ready: true });
    expect(heard).toContainEqual({ nonce: "a".repeat(32), cancelled: true });
  });

  it("wire fields survive the round trip and leave nothing a clone can't carry", () => {
    const credential = {
      rawId: new Uint8Array([1, 2, 3]).buffer,
      // biome-ignore lint/style/useNamingConvention: WebAuthn's own member name.
      response: { authenticatorData: new Uint8Array([4]).buffer, clientDataJSON: new Uint8Array([5]).buffer, signature: new Uint8Array([6]).buffer },
      getClientExtensionResults: () => ({ prf: { enabled: true, results: { first: new Uint8Array([7, 8]).buffer } } }),
    };
    const wire = toWire(credential);
    expect(() => structuredClone(wire)).not.toThrow();
    const back = fromWire(structuredClone(wire)) as typeof credential;
    expect(new Uint8Array(back.rawId)).toEqual(new Uint8Array([1, 2, 3]));
    expect(new Uint8Array((back.getClientExtensionResults() as { prf: { results: { first: ArrayBuffer } } }).prf.results.first)).toEqual(
      new Uint8Array([7, 8]),
    );
    expect(CEREMONY_PATH).toBe("/ceremony");
  });
});
