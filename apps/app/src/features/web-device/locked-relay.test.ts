// The browser's Locked relay on the app's side (spec 2.3.8): the frame the key page is asked to send, the answers it relays back and from whom, the relay's attaching only while the page
// holds a joined device, a refusal told to its op, and the web host's device being the passkey or nothing.
import { STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";

import { webLockHost } from "../library/locked/web-lock-host";
import { FakeKeyPage } from "./fake-key-page";
import { KeyFrameClient } from "./key-frame";
import { linkLockedRelay } from "./locked-relay";

const ORIGIN = STAGING_KEY_PAGE;

async function setup(state: "empty" | "locked" | "unlocked", script: ConstructorParameters<typeof FakeKeyPage>[0]["script"] = {}) {
  const page = new FakeKeyPage({ origin: ORIGIN, state, script });
  const client = new KeyFrameClient({ origin: ORIGIN, hub: page.hub });
  client.attach(page.window);
  // the page tells its state at load (the controller asks); the client knows none before
  await client.status();
  page.received.length = 0;
  return { page, client };
}

function chatStub() {
  const log: string[] = [];
  let relay: ((wire: string) => void) | undefined;
  return {
    log,
    get relay() {
      return relay;
    },
    attachLockedRelay: (send: ((wire: string) => void) | undefined) => {
      relay = send;
    },
    relayed: (wire: string) => void log.push(`relayed:${wire}`),
    relayRefused: (opId: string, code: string) => void log.push(`refused:${opId}:${code}`),
  };
}

const wire = JSON.stringify({ v: 1, type: "items_move", opId: "m-1", items: ["fAAAAAAAAAAAAAAAAAAAAA"], locked: true, lockPut: "AAAA" });

describe("the key frame's relay", () => {
  it("asks the page to send one frame as wire text, and passes the lock a page may need to adopt", async () => {
    const { page, client } = await setup("unlocked", { locked_relay: { state: "unlocked" } });
    expect(await client.lockedRelay(wire)).toMatchObject({ ok: true });
    await client.lockedOpen({ lock: "L", kid: "K" });
    await client.lockedOpen();
    expect(page.received[0]).toMatchObject({ op: "locked_relay", wire });
    expect(page.received[1]).toMatchObject({ op: "locked_open", lock: "L", kid: "K" });
    expect(page.received[2]).not.toHaveProperty("lock");
  });

  it("hears a relayed frame from the key page's own window and origin only, and not an oversize one", async () => {
    const { page, client } = await setup("unlocked");
    const heard: string[] = [];
    const off = client.onRelay((text) => heard.push(text));
    page.raw({ v: 1, event: "relay", wire: "one" });
    page.raw({ v: 1, event: "relay", wire: "other origin" }, { origin: "https://evil.example" });
    page.raw({ v: 1, event: "relay", wire: "other window" }, { source: {} });
    page.raw({ v: 1, event: "relay", wire: 7 });
    page.raw({ v: 1, event: "relay", wire: "x".repeat(20_000) });
    off();
    page.raw({ v: 1, event: "relay", wire: "after" });
    expect(heard).toEqual(["one"]);
  });
});

describe("linking the chat to the key page", () => {
  it("attaches the relay only while the page holds a joined device, and sends the frame to the page", async () => {
    const { page, client } = await setup("empty", { locked_relay: { state: "unlocked" } });
    const chat = chatStub();
    const undo = linkLockedRelay(chat, client);
    expect(chat.relay).toBeUndefined();
    page.push("locked");
    expect(chat.relay).toBeDefined();
    chat.relay?.(wire);
    expect(page.received.map((request) => request.op)).toEqual(["locked_relay"]);
    page.push("empty");
    expect(chat.relay).toBeUndefined();
    page.push("unlocked");
    page.raw({ v: 1, event: "relay", wire: "answer" });
    expect(chat.log).toEqual(["relayed:answer"]);
    undo();
    expect(chat.relay).toBeUndefined();
    page.raw({ v: 1, event: "relay", wire: "late" });
    expect(chat.log).toEqual(["relayed:answer"]);
  });

  it("tells the op refused, with the page's code, when the page cannot take the frame (a locked page, a bad frame)", async () => {
    const { client } = await setup("unlocked", { locked_relay: { code: "locked" } });
    const chat = chatStub();
    linkLockedRelay(chat, client);
    chat.relay?.(wire);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(chat.log).toEqual(["refused:m-1:locked"]);
  });
});

describe("the web host's check", () => {
  const host = async (state: "empty" | "locked" | "unlocked") => {
    const { page, client } = await setup(state, {
      locked_open: { state: "unlocked", held: { lock: "AAAAAAAAAAAAAAAAAAAAAA", kid: "AAAAAAAAAAAAAAAAAAAAAA", ls: "A".repeat(43) } },
    });
    const made = webLockHost({
      crypto: {} as never,
      account: new Uint8Array(32),
      keys: client,
      workerPk: undefined,
      activationKey: () => undefined,
    });
    return { page, made };
  };

  it("is the passkey when the page holds a device and nothing when it holds none: no assertion is asked, nothing is signed", async () => {
    const none = await host("empty");
    expect(none.made.platform).toBe("web");
    expect(none.made.device.hasCheck()).toBe(false);
    expect(await none.made.device.unseal("open")).toEqual({ result: "none" });
    expect(await none.made.device.signPut({ lock: new Uint8Array(16), kid: new Uint8Array(16), items: ["fAAAAAAAAAAAAAAAAAAAAA"], nbf: 1, exp: 2 })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(none.page.received).toEqual([]);
    const some = await host("locked");
    expect(some.made.device.hasCheck()).toBe(true);
    expect(await some.made.device.unseal("open", { lock: new Uint8Array(16), kid: new Uint8Array(16) })).toMatchObject({ result: "passed" });
    expect(some.page.received.map((request) => request.op)).toEqual(["locked_open"]);
    // the host keeps nothing in the vault and sets nothing up
    expect(some.made.keepInVault).toBeUndefined();
    expect(some.made.readFromVault).toBeUndefined();
    expect(some.made.forgetInVault).toBeUndefined();
  });

  it("tells the world when the page leaves unlocked, and not while it stays unlocked", async () => {
    const { page, made } = await host("unlocked");
    let left = 0;
    const off = made.onKeyPageLeavesUnlocked?.(() => {
      left += 1;
    });
    page.push("unlocked");
    expect(left).toBe(0);
    page.push("locked");
    page.push("empty");
    expect(left).toBe(2);
    off?.();
    page.push("locked");
    expect(left).toBe(2);
  });
});
