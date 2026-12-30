// Where the alert keys are kept (./alert-host.ts): an iPhone's shared keychain group in a binary whose key module has the alert functions, Android's key
// module where its notification module draws a chat's alert, nowhere else; a wipe through any host after a write under way; and Android's background task
// opening an alert with the item, the key's answer and the core.
import { describe, expect, it, vi } from "vitest";
import {
  type AlertCore,
  type AlertKeysNative,
  ANDROID_ALERT_ALIAS,
  ANDROID_ALERT_BLOB,
  alertKeysHost,
  androidAlertReader,
  openAlertWith,
} from "./alert-host.ts";

const KEY = new Uint8Array(65).fill(4);

function iosModule(): AlertKeysNative & { kept: Uint8Array[]; wipes: number } {
  return {
    kept: [],
    wipes: 0,
    noticeGroup: () => "ABCDE12345.im.sylo.app.notice",
    alertKey: async () => KEY,
    async alertKeep(sealed) {
      this.kept.push(sealed);
    },
    alertWipe() {
      this.wipes += 1;
    },
  };
}

function androidModule() {
  const keys = new Map<string, Uint8Array>();
  const blobs = new Map<string, Uint8Array>();
  const native = {
    generate: vi.fn(async (alias: string, purpose: string) => {
      keys.set(alias, KEY);
      return { publicKey: KEY, level: purpose === "vault" ? "strongbox" : "none" };
    }),
    publicKey: (alias: string) => keys.get(alias) ?? null,
    agree: vi.fn(async (_alias: string, point: Uint8Array) => point.map((byte) => byte ^ 1)),
    remove: (alias: string) => void keys.delete(alias),
    store: (name: string, bytes: Uint8Array) => void blobs.set(name, bytes),
    load: (name: string) => blobs.get(name) ?? null,
    erase: (name: string) => void blobs.delete(name),
  };
  return { native, keys, blobs };
}

describe("an iPhone's host", () => {
  it("keeps the item in the shared group with its own key, and wipes both", async () => {
    const module = iosModule();
    const host = alertKeysHost(module, "ios");
    expect(await host?.key()).toEqual(KEY);
    await host?.keep(new Uint8Array([1]));
    host?.wipe();
    expect([module.kept, module.wipes]).toEqual([[new Uint8Array([1])], 1]);
  });

  it("is none on a binary built before the alert functions, in a build without the extension, and on the web", () => {
    const { alertKey: _key, ...before } = iosModule();
    expect(alertKeysHost(before, "ios")).toBeUndefined();
    expect(alertKeysHost({ ...iosModule(), noticeGroup: () => null }, "ios")).toBeUndefined();
    expect(alertKeysHost(null, "ios")).toBeUndefined();
    expect(alertKeysHost(iosModule(), "web", true)).toBeUndefined();
  });

  it("wipes once more after a write under way, whichever host over the module wipes", async () => {
    const module = iosModule();
    let letGo: (() => void) | undefined;
    module.alertKeep = () =>
      new Promise((resolve) => {
        letGo = () => resolve();
      });
    const keeper = alertKeysHost(module, "ios");
    const writing = keeper?.keep(new Uint8Array([1]));
    alertKeysHost(module, "ios")?.wipe();
    expect(module.wipes).toBe(1);
    letGo?.();
    await writing;
    await Promise.resolve();
    expect(module.wipes).toBe(2);
  });
});

describe("Android's host", () => {
  it("makes a key that agrees in the Keystore once, keeps the item as a blob no backup holds, and wipes both", async () => {
    const { native, keys, blobs } = androidModule();
    const host = alertKeysHost(native, "android", true);
    expect(await host?.key()).toEqual(KEY);
    expect(await host?.key()).toEqual(KEY);
    expect(native.generate.mock.calls).toEqual([[ANDROID_ALERT_ALIAS, "vault"]]);
    await host?.keep(new Uint8Array([9]));
    expect(blobs.get(ANDROID_ALERT_BLOB)).toEqual(new Uint8Array([9]));
    host?.wipe();
    expect([keys.size, blobs.size]).toEqual([0, 0]);
  });

  it("is none where the notification module draws no chat's alert, and has no key where the Keystore refuses one", async () => {
    const { native } = androidModule();
    expect(alertKeysHost(native, "android", false)).toBeUndefined();
    native.generate.mockRejectedValueOnce(new Error("NoSecureHardware"));
    expect(await alertKeysHost(native, "android", true)?.key()).toBeUndefined();
  });
});

describe("opening an alert on Android", () => {
  /** The core's two calls, standing in: the point is the item's first bytes, and the alert opens with the key's answer to it. */
  const core = (opens = true) => {
    const dropped: string[] = [];
    const fake: AlertCore = {
      requestAlert: (sealed) =>
        sealed.length === 0
          ? { ok: false, code: "invalid_object" }
          : ({ ok: true, point: sealed.slice(0, 2), request: { drop: () => dropped.push("request") } } as unknown as ReturnType<AlertCore["requestAlert"]>),
      openAlert: ({ shared, alert, now }) =>
        opens && shared[0] === 0 && alert.length === 3
          ? { ok: true, name: "Sam", words: "Hi", from: new Uint8Array(32).fill(255), chat: "d.x", id: new Uint8Array([251]), at: now - 5 }
          : { ok: false, code: "stale_item" },
    };
    return { fake, dropped };
  };

  it("opens it with the item and the key's answer, giving bytes as base64url", async () => {
    const { native, blobs } = androidModule();
    blobs.set(ANDROID_ALERT_BLOB, new Uint8Array([1, 2, 3]));
    const reader = androidAlertReader(native);
    if (reader === undefined) {
      throw new Error("no reader");
    }
    const opened = await openAlertWith(core().fake, reader, new Uint8Array(3), 1000);
    expect(opened).toEqual({ name: "Sam", words: "Hi", from: `${"_".repeat(42)}8`, chat: "d.x", id: "-w", at: 995 });
    expect(native.agree.mock.calls[0]?.[0]).toBe(ANDROID_ALERT_ALIAS);
  });

  it("gives a group's alert its group's name and whether the sender's name is their own word (rule 388)", async () => {
    const { native, blobs } = androidModule();
    blobs.set(ANDROID_ALERT_BLOB, new Uint8Array([1, 2, 3]));
    const reader = androidAlertReader(native);
    if (reader === undefined) {
      throw new Error("no reader");
    }
    const group = { name: "Book club", own: true };
    const { fake } = core();
    const grouped: AlertCore = {
      ...fake,
      openAlert: (input) => ({ ...(fake.openAlert(input) as object), chat: "g.x", group }) as ReturnType<AlertCore["openAlert"]>,
    };
    expect(await openAlertWith(grouped, reader, new Uint8Array(3), 1000)).toMatchObject({ name: "Sam", chat: "g.x", group });
  });

  it("opens nothing with no item, a refused item, a key that doesn't answer or an alert the core refuses", async () => {
    const { native, blobs } = androidModule();
    const reader = androidAlertReader(native);
    if (reader === undefined) {
      throw new Error("no reader");
    }
    expect(await openAlertWith(core().fake, reader, new Uint8Array(3), 1000)).toBeUndefined();
    blobs.set(ANDROID_ALERT_BLOB, new Uint8Array());
    expect(await openAlertWith(core().fake, reader, new Uint8Array(3), 1000)).toBeUndefined();
    blobs.set(ANDROID_ALERT_BLOB, new Uint8Array([1, 2, 3]));
    native.agree.mockRejectedValueOnce(new Error("keystore"));
    const refusing = core();
    expect(await openAlertWith(refusing.fake, reader, new Uint8Array(3), 1000)).toBeUndefined();
    expect(refusing.dropped).toEqual(["request"]);
    expect(await openAlertWith(core(false).fake, reader, new Uint8Array(3), 1000)).toBeUndefined();
  });
});
