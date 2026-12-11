// The pod copy over the wire, end to end on the device: the REAL crypto core makes the copy, the REAL chat store (and the protocol's session) carries it, and the frame that
// leaves the socket is decoded as the edge decodes it (`receiveClientFrame`, the connection's minor and the capabilities its `welcome` named). The fake of ./pod-copy.real.test.ts
// replaces the chat, so a copy that is made but never reaches the socket (a connection that does not count as speaking `vault_pod`, a frame the codec refuses) passes there; here it fails.
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR, settleCaps } from "@sylo/protocol/client/caps";
import { encodeServerFrame, type Phase, receiveClientFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, PodLoginPutFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { SocketLike } from "../chat/connection.ts";
import { ChatStore } from "../chat/store.ts";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { fakeBackend } from "../device/test-backend.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { PodCopy } from "./pod-copy.ts";
import { vaultRecords } from "./records.ts";
import { makeLogin } from "./test-made-login.ts";
import { fakeAccount, fakeVaultBackend } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const checker = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const USERNAME = "pod.wire.user@example.com";
const PASSWORD = "pod-wire-fixture-password-5512-qw";

async function person() {
  const store = memoryStore();
  const dev: DevDevice = (await crypto()).createDevDevice();
  const at = NOW - 86_400_000;
  const made = dev.genesis({ at, epochs: ["connectors", "conversation", "core", "profile"].map((scope) => ({ scope, epoch: 1, from: at })) });
  if (!made.ok) {
    throw new Error(made.code);
  }
  await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(dev.export()), heads: [encodeBase64url(made.head)] }));
  const desktop = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null });
  const server = fakeBackend(checker, made.head);
  const words = desktop.recoveryWords();
  if (words === undefined) {
    throw new Error("no words");
  }
  const joined = await AppDevice.join(
    memoryStore(),
    "staging",
    { heads: [...server.heads], words: words.words, wrap: words.wrap },
    { now: () => NOW, crypto, keys: fakeKeys() },
  );
  if (!joined.ok) {
    throw new Error(joined.code);
  }
  server.heads.push(joined.joining.head);
  const phone = await joined.joining.keep();
  const records = fakeVaultBackend(fakeAccount(1));
  const forward = (url: string, init: Parameters<FetchFn>[1]) =>
    new URL(url).pathname.startsWith("/v1/bundle") ? server.fetch(url, init) : (records.target.fetch as FetchFn)(url, init);
  const target: BackendTarget = { origin: "https://api.example.com", backendToken: async () => "token", fetch: async (url, init) => forward(url, init) };
  const vault = new VaultCore({ keys: async () => phone.vaultKeys(), records: vaultRecords(target), target, store: memoryStore(), now: () => NOW });
  return { phone, server, vault };
}

/** A socket the edge's decoder reads: every frame the app writes is checked as the edge checks it on a connection that said `vault_pod`. */
class EdgeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  readonly refused: string[] = [];
  /** What the edge's connection settled: `vault_pod` alone, or with `pod_made` (rules 1164 to 1167). */
  static caps: readonly string[] = ["vault_pod"];
  #phase: Phase = "hello";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  readonly url: string;
  readonly protocols: string[];
  constructor(url: string, protocols: string[]) {
    this.url = url;
    this.protocols = protocols;
  }
  send(data: string): void {
    const received = receiveClientFrame(this.#phase, data, { role: "client", minor: CAPS_MINOR, caps: new Set(EdgeSocket.caps) });
    if (received.ok) {
      this.#phase = received.phase;
      this.sent.push(received.frame);
    } else {
      this.refused.push(received.code);
    }
  }
  close(): void {
    this.readyState = 3;
  }
  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }
  tell(...frames: ServerFrame[]): void {
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(EdgeSocket.caps) }) });
    }
  }
}

const until = async (check: () => boolean, ms = 4000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe("the pod copy over the wire", () => {
  it("an `own` login saved on a connection that speaks `vault_pod` leaves the socket as a pod_login_put the edge accepts", async () => {
    const { vault } = await person();
    await vault.refresh();
    const sockets: EdgeSocket[] = [];
    const store = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      socket: (url, protocols) => {
        const socket = new EdgeSocket(url, protocols);
        sockets.push(socket);
        return socket;
      },
      now: () => NOW,
    });
    store.start();
    await until(() => sockets.length > 0);
    const socket = sockets[0];
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    // the hello names `vault_pod`, so the edge's welcome names it back (a build that left it out would never be told the list nor take a put)
    const hello = socket.sent.find((frame) => frame.type === "hello");
    expect(hello?.type === "hello" ? settleCaps(hello.caps) : []).toContain("vault_pod");
    // what the edge says to a full device on its sync: the welcome naming `vault_pod`, then the list of copies, `on`
    socket.tell(
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, activationKey: "act-1", caps: ["vault_pod"] } as ServerFrame,
      { type: "presence", state: "idle", since: NOW },
      { type: "pod_logins", on: true, logins: [] },
      { type: "pong" },
    );
    expect(store.takesVaultPod).toBe(true);
    expect(store.podLoginsHeard?.on).toBe(true);
    const copy = new PodCopy({ chat: store, vault });
    try {
      await vault.addLogin({ site: "login.example.com" }, { username: USERNAME, password: PASSWORD }, "own");
      await until(() => socket.sent.some((frame) => frame.type === "pod_login_put"));
      expect(socket.refused).toEqual([]);
      const put = socket.sent.find((frame): frame is PodLoginPutFrame => frame.type === "pod_login_put");
      expect(put).toMatchObject({ type: "pod_login_put", version: 1, epoch: 1, domains: ["example.com"] });
      // a seal, never the words
      expect(JSON.stringify(socket.sent)).not.toContain(PASSWORD);
      expect(JSON.stringify(socket.sent)).not.toContain(USERNAME);
    } finally {
      copy.dispose();
      store.stop();
    }
  });

  it("a login your Sylo made, listed with `made` on a connection that speaks `pod_made`, is asked for, adopted by the real core and replaced by this device's own copy, all frames the edge accepts", async () => {
    const { phone, server, vault } = await person();
    await vault.refresh();
    expect(await vault.ensureLoginsEpoch()).toBe(true);
    const c = await crypto();
    const made = await makeLogin(c, phone, server, { frame: "https://login.example.com", top: "https://www.example.com", now: NOW, username: USERNAME });
    EdgeSocket.caps = ["vault_pod", "pod_made"];
    const sockets: EdgeSocket[] = [];
    const store = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      socket: (url, protocols) => {
        const socket = new EdgeSocket(url, protocols);
        sockets.push(socket);
        return socket;
      },
      now: () => NOW,
    });
    store.start();
    await until(() => sockets.length > 0);
    const socket = sockets[0];
    if (socket === undefined) {
      throw new Error("no socket");
    }
    socket.accept();
    // the hello of an app with this code names `pod_made`, which is what makes the edge list the logins it made and answer a get
    const hello = socket.sent.find((frame) => frame.type === "hello");
    expect(hello?.type === "hello" ? settleCaps(hello.caps) : []).toContain("pod_made");
    socket.tell(
      { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, activationKey: "act-1", caps: ["vault_pod", "pod_made"] } as ServerFrame,
      { type: "presence", state: "idle", since: NOW },
      { type: "pod_logins", on: true, makes: true, logins: [{ item: made.item, version: 1, epoch: 1, made: true }] },
      { type: "pong" },
    );
    expect(store.takesPodMade).toBe(true);
    const copy = new PodCopy({ chat: store, vault });
    try {
      await until(() => socket.sent.some((frame) => frame.type === "pod_login_get"));
      expect(socket.sent.find((frame) => frame.type === "pod_login_get")).toEqual({ type: "pod_login_get", item: made.item });
      // nothing else went before the copy came: a made login is never dropped for the Vault not holding it
      expect(socket.sent.some((frame) => frame.type === "pod_login_drop")).toBe(false);
      socket.tell({ type: "pod_login_copy", item: made.item, version: 1, sealed: encodeBase64url(made.copy) });
      await until(() => socket.sent.some((frame) => frame.type === "pod_login_put"));
      expect(socket.refused).toEqual([]);
      const put = socket.sent.find((frame): frame is PodLoginPutFrame => frame.type === "pod_login_put");
      expect(put).toMatchObject({ type: "pod_login_put", item: made.item, version: 1, epoch: 1, domains: ["example.com"] });
      expect(vault.holds(made.item)).toBe(true);
      expect(vault.ownLogins()).toEqual([{ id: made.item, version: 1 }]);
      expect(socket.sent.some((frame) => frame.type === "pod_login_drop")).toBe(false);
      // a seal, never the words
      expect(JSON.stringify(socket.sent)).not.toContain(made.password);
      expect(JSON.stringify(socket.sent)).not.toContain(USERNAME);
    } finally {
      EdgeSocket.caps = ["vault_pod"];
      copy.dispose();
      store.stop();
    }
  });
});
