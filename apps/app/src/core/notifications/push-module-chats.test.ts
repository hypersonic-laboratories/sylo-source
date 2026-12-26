// The phones' push module (./push-module.native.ts) and chats' alerts: the backend is told this phone opens a chat's alert only in a build where chats are
// open and the binary draws one (an iPhone's key module with the alert functions, an Android notification module with `showChat`); with chats closed, as
// every build has them today, nothing changes. A session's end wipes the alert keys wherever the binary can keep them, and an iPhone with the app in front
// shows a chat's alert unless its chat is the one open.
import { afterEach, describe, expect, it, vi } from "vitest";

const os = vi.hoisted(() => ({
  platform: "ios",
  keys: null as Record<string, unknown> | null,
  notify: null as Record<string, unknown> | null,
  handler: undefined as undefined | { handleNotification: (n: unknown) => Promise<{ shouldShowBanner: boolean }> },
  wipes: [] as string[],
  kept: new Map<string, string>(),
}));

// biome-ignore-start lint/style/useNamingConvention: React Native's and the modules' own names
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return os.platform;
    },
  },
}));
vi.mock("react-native-mmkv", () => ({
  createMMKV: () => ({
    getBoolean: () => true,
    getString: (key: string) => os.kept.get(key),
    set: (key: string, value: unknown) => void os.kept.set(key, String(value)),
  }),
}));
vi.mock("expo-notifications", () => ({
  setNotificationHandler: (handler: typeof os.handler) => {
    os.handler = handler;
  },
  AndroidImportance: { HIGH: 4 },
}));
vi.mock("../../../modules/sylo-keys/index.ts", () => ({
  get SyloKeys() {
    return os.keys;
  },
}));
vi.mock("../../../modules/sylo-notify/index.ts", () => ({
  get SyloNotify() {
    return os.notify;
  },
}));
// biome-ignore-end lint/style/useNamingConvention: React Native's and the modules' own names

const { alertKeysHere, pushModule, settleAlertKeys, wipeNoticeKeys } = await import("./push-module.native.ts");
const { holdChatInFront } = await import("./chat-in-front.ts");

/** An iPhone binary's key module: the shared group, and the alert functions where `alerts`. */
function iosKeys(alerts: boolean): Record<string, unknown> {
  return {
    noticeGroup: () => "ABCDE12345.im.sylo.app.notice",
    noticeKey: async () => new Uint8Array(65),
    noticeKeep: async () => undefined,
    noticeWipe: () => os.wipes.push("notice"),
    ...(alerts ? { alertKey: async () => new Uint8Array(65), alertKeep: async () => undefined, alertWipe: () => os.wipes.push("alert") } : {}),
  };
}

/** An Android binary's key module, whose blobs and keys the alert keys use. */
function androidKeys(): Record<string, unknown> {
  return {
    generate: async () => ({ publicKey: new Uint8Array(65), level: "tee" }),
    publicKey: () => null,
    agree: async () => new Uint8Array(32),
    remove: () => os.wipes.push("alias"),
    store: () => undefined,
    load: () => null,
    erase: () => os.wipes.push("blob"),
  };
}

afterEach(() => {
  os.wipes.length = 0;
  os.keys = null;
  os.notify = null;
});

describe("a chat's alert in the phones' push module", () => {
  it("with chats closed, says nothing of chats and keeps no alert keys, whatever the binary can do", () => {
    os.platform = "ios";
    os.keys = iosKeys(true);
    const module = pushModule(false);
    expect([module.opensChatAlerts, module.alertKeys, alertKeysHere(false)]).toEqual([false, undefined, undefined]);
    os.platform = "android";
    os.keys = androidKeys();
    os.notify = { showChat: async () => undefined, previews: () => true };
    expect([pushModule(false).opensChatAlerts, alertKeysHere(false)]).toEqual([false, undefined]);
  });

  it("with chats open, says it opens one only where the binary draws one", () => {
    os.platform = "ios";
    os.keys = iosKeys(true);
    expect(pushModule(true).opensChatAlerts).toBe(true);
    os.keys = iosKeys(false);
    expect([pushModule(true).opensChatAlerts, alertKeysHere(true)]).toEqual([false, undefined]);
    os.platform = "android";
    os.keys = androidKeys();
    os.notify = { previews: () => true };
    expect(pushModule(true).opensChatAlerts).toBe(false);
    os.notify = { showChat: async () => undefined, previews: () => true };
    expect(pushModule(true).opensChatAlerts).toBe(true);
  });

  it("wipes the alert keys at a session's end wherever the binary can keep them, beside the notice keys", () => {
    os.platform = "ios";
    os.keys = iosKeys(true);
    wipeNoticeKeys();
    expect(os.wipes).toEqual(["notice", "alert"]);
    os.wipes.length = 0;
    os.keys = iosKeys(false);
    wipeNoticeKeys();
    expect(os.wipes).toEqual(["notice"]);
    os.wipes.length = 0;
    os.platform = "android";
    os.keys = androidKeys();
    os.notify = { showChat: async () => undefined };
    wipeNoticeKeys();
    expect(os.wipes).toEqual(["blob", "alias"]);
  });

  it("wipes the alert keys at start on the first run after an install, and once when chats turned off since the last run", () => {
    os.platform = "ios";
    os.keys = iosKeys(true);
    os.kept.clear();
    // the first run of this install, chats on: an item a deleted install left goes before anything is written
    settleAlertKeys(true);
    settleAlertKeys(true);
    expect(os.wipes).toEqual(["alert"]);
    // an update turns chats off: wiped once, and not at each start after
    settleAlertKeys(false);
    settleAlertKeys(false);
    expect(os.wipes).toEqual(["alert", "alert"]);
    // on again: the keeper writes, nothing is wiped
    settleAlertKeys(true);
    expect(os.wipes).toEqual(["alert", "alert"]);
    // a first run with chats off wipes too
    os.kept.clear();
    settleAlertKeys(false);
    expect(os.wipes).toEqual(["alert", "alert", "alert"]);
  });

  it("shows a chat's alert with the app in front unless that chat is open, and no notice of the Sylo's", async () => {
    os.platform = "ios";
    os.keys = iosKeys(true);
    pushModule(true);
    const sam = "S".repeat(43);
    const pushed = (kind: string) => ({ request: { content: { data: {} }, trigger: { type: "push", payload: { aps: {}, kind, from: sam } } } });
    expect((await os.handler?.handleNotification(pushed("chat")))?.shouldShowBanner).toBe(true);
    const stop = holdChatInFront(sam);
    expect((await os.handler?.handleNotification(pushed("chat")))?.shouldShowBanner).toBe(false);
    stop();
    expect((await os.handler?.handleNotification(pushed("message")))?.shouldShowBanner).toBe(false);
  });
});
