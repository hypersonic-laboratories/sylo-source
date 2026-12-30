// This device's notifications with the OS's module and the crypto device faked: the token registered at the backend, after the device's
// registration, with a proof for each request; only once the person allowed it; again when the OS gives a new one; removed on sign-out; and a
// tap opening the conversation.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import type { FetchFn } from "../device/enroll.ts";
import { appLog } from "../diagnostics/app-log.ts";
import { NotificationsCore, type PushModule, type PushPermission, shownInFront, tappedChatLink, tappedKind, tappedPlace } from "./notifications-core.ts";
import { apnsEnvironment, type PushSigner, pushDevice, pushServiceOf } from "./push-device.ts";

const ORIGIN = "https://api.example.com";
const DEVICE = new Uint8Array(16).fill(7);
const DEVICE_ID = encodeBase64url(DEVICE);
const APNS_TOKEN = "a1".repeat(32);

/** A crypto device whose proof is the request it covers, as text, so the backend fake can check which request each proof was made for. */
const signer: PushSigner = {
  id: DEVICE,
  account: () => new Uint8Array(32).fill(1),
  requestProof: ({ method, target, body }) => new TextEncoder().encode(`${method} ${target} ${new TextDecoder().decode(body)}`),
};

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly proved: boolean;
  readonly token: string | null;
}

/** The backend's two routes for a device, answering `status` for each, keeping what each request carried. */
function fakeBackend(status = 200) {
  const seen: Seen[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const { pathname } = new URL(url);
    const headers = new Headers(init.headers);
    const body = init.body === undefined ? "" : String(init.body);
    const proof = new TextDecoder().decode(decodeBase64url(headers.get("sylo-proof") ?? "") ?? new Uint8Array());
    seen.push({
      method: String(init.method),
      path: pathname,
      body: body === "" ? undefined : JSON.parse(body),
      proved: proof === `${init.method} ${pathname} ${body}`,
      token: headers.get("authorization"),
    });
    return Response.json(status === 200 ? {} : { error: "not_registered" }, { status });
  };
  return { seen, fetchFn };
}

/** The OS's module, with the permission it holds, the token it gives, and its listeners within reach. */
function fakeModule(permission: PushPermission = "undetermined", answer: PushPermission = "granted") {
  const state = { permission, asked: 0, dismissed: 0, forgotten: 0, token: APNS_TOKEN as string | undefined };
  const tokenListeners = new Set<(token: string) => void>();
  const openListeners = new Set<(kind: string | undefined, id?: string, link?: string) => void>();
  const module: PushModule = {
    permission: async () => ({ status: state.permission, canAskAgain: state.permission === "undetermined" }),
    ask: async () => {
      state.asked += 1;
      state.permission = answer;
      return answer;
    },
    token: async () => {
      if (state.token === undefined) {
        throw new Error("no token");
      }
      return state.token;
    },
    onToken: (listener) => {
      tokenListeners.add(listener);
      return () => tokenListeners.delete(listener);
    },
    onOpen: (listener) => {
      openListeners.add(listener);
      return () => openListeners.delete(listener);
    },
    dismissAll: async () => {
      state.dismissed += 1;
    },
    forgetConversations: () => {
      state.forgotten += 1;
    },
  };
  return {
    module,
    state,
    newToken: (token: string) => {
      for (const listener of tokenListeners) {
        listener(token);
      }
    },
    tap: (kind?: string, link?: string) => {
      for (const listener of openListeners) {
        listener(kind, undefined, link);
      }
    },
  };
}

function iosDevice(backend: ReturnType<typeof fakeBackend>, environment: "local" | "staging" = "staging") {
  return pushDevice(
    async () => signer,
    { origin: ORIGIN, backendToken: async () => "backend-token", fetch: backend.fetchFn },
    { platform: "ios", environment },
  );
}

describe("pushDevice", () => {
  it("tells the backend this app opens a sealed notice, only when it does", async () => {
    const backend = fakeBackend();
    const android = pushDevice(
      async () => signer,
      { origin: ORIGIN, backendToken: async () => "t", fetch: backend.fetchFn },
      { platform: "android", environment: "staging" },
    );
    await android.register("fcm", "fcm-token", { sealed: true });
    await android.register("fcm", "fcm-token", { sealed: false });
    expect(backend.seen.filter((seen) => seen.path.endsWith("/push")).map((seen) => seen.body)).toEqual([
      { service: "fcm", token: "fcm-token", sealed: true },
      { service: "fcm", token: "fcm-token" },
    ]);
  });

  it("registers the token again without sealed when a backend from before sealed notices refuses it", async () => {
    const backend = fakeBackend();
    const fetchFn: typeof backend.fetchFn = async (url, init) => {
      const answer = await backend.fetchFn(url, init);
      const old = String(init.body ?? "").includes('"sealed"');
      return old ? Response.json({ error: "invalid_request" }, { status: 400 }) : answer;
    };
    const android = pushDevice(
      async () => signer,
      { origin: ORIGIN, backendToken: async () => "t", fetch: fetchFn },
      { platform: "android", environment: "staging" },
    );
    expect(await android.register("fcm", "fcm-token", { sealed: true })).toBe("ok");
    expect(backend.seen.filter((seen) => seen.path.endsWith("/push")).map((seen) => seen.body)).toEqual([
      { service: "fcm", token: "fcm-token", sealed: true },
      { service: "fcm", token: "fcm-token" },
    ]);
  });

  it("tells the backend this app opens a chat's alert only when it does, beside sealed", async () => {
    const backend = fakeBackend();
    const target = { origin: ORIGIN, backendToken: async () => "t", fetch: backend.fetchFn };
    await pushDevice(async () => signer, target, { platform: "android", environment: "staging" }).register("fcm", "fcm-token", { sealed: true, chats: true });
    await pushDevice(async () => signer, target, { platform: "android", environment: "staging" }).register("fcm", "fcm-token", { sealed: true, chats: false });
    await pushDevice(async () => signer, target, { platform: "ios", environment: "staging", app: "im.sylo.app.staging" }).register("apns", APNS_TOKEN, {
      sealed: true,
      chats: true,
    });
    expect(backend.seen.filter((seen) => seen.path.endsWith("/push")).map((seen) => seen.body)).toEqual([
      { service: "fcm", token: "fcm-token", sealed: true, chats: true },
      { service: "fcm", token: "fcm-token", sealed: true },
      { service: "apns", token: APNS_TOKEN, environment: "production", app: "im.sylo.app.staging", sealed: true, chats: true },
    ]);
  });

  it("registers the token again without chats when a backend from before chat alerts refuses it, also in a build that names its app", async () => {
    const backend = fakeBackend();
    const fetchFn: typeof backend.fetchFn = async (url, init) => {
      const answer = await backend.fetchFn(url, init);
      return String(init.body ?? "").includes('"chats"') ? Response.json({ error: "invalid_request" }, { status: 400 }) : answer;
    };
    const target = { origin: ORIGIN, backendToken: async () => "t", fetch: fetchFn };
    const record = vi.spyOn(appLog, "record");
    const ios = pushDevice(async () => signer, target, { platform: "ios", environment: "staging", app: "im.sylo.app.staging" });
    expect(await ios.register("apns", APNS_TOKEN, { sealed: true, chats: true })).toBe("ok");
    const android = pushDevice(async () => signer, target, { platform: "android", environment: "staging" });
    expect(await android.register("fcm", "fcm-token", { sealed: true, chats: true })).toBe("ok");
    expect(backend.seen.filter((seen) => seen.path.endsWith("/push")).map((seen) => seen.body)).toEqual([
      { service: "apns", token: APNS_TOKEN, environment: "production", app: "im.sylo.app.staging", sealed: true, chats: true },
      { service: "apns", token: APNS_TOKEN, environment: "production", app: "im.sylo.app.staging", sealed: true },
      { service: "fcm", token: "fcm-token", sealed: true, chats: true },
      { service: "fcm", token: "fcm-token", sealed: true },
    ]);
    expect(record.mock.calls.filter(([event, fields]) => event === "push.registered" && fields?.step === "token").map(([, fields]) => fields)).toEqual([
      { service: "apns", outcome: "ok", step: "token", http_status: 200, without_chats: true },
      { service: "fcm", outcome: "ok", step: "token", http_status: 200, without_chats: true },
    ]);
    record.mockRestore();
  });

  it("goes down to the fixed words for a backend that knows neither chats nor sealed, where the build names no app", async () => {
    const backend = fakeBackend();
    const fetchFn: typeof backend.fetchFn = async (url, init) => {
      const answer = await backend.fetchFn(url, init);
      const body = String(init.body ?? "");
      return body.includes('"chats"') || body.includes('"sealed"') ? Response.json({ error: "invalid_request" }, { status: 400 }) : answer;
    };
    const android = pushDevice(
      async () => signer,
      { origin: ORIGIN, backendToken: async () => "t", fetch: fetchFn },
      { platform: "android", environment: "staging" },
    );
    expect(await android.register("fcm", "fcm-token", { sealed: true, chats: true })).toBe("ok");
    expect(backend.seen.filter((seen) => seen.path.endsWith("/push")).map((seen) => seen.body)).toEqual([
      { service: "fcm", token: "fcm-token", sealed: true, chats: true },
      { service: "fcm", token: "fcm-token", sealed: true },
      { service: "fcm", token: "fcm-token" },
    ]);
  });

  it("registers the device, then its APNs token for the environment its build is signed for, each with a proof for that request", async () => {
    const backend = fakeBackend();
    expect(await iosDevice(backend).register("apns", APNS_TOKEN)).toBe("ok");
    expect(backend.seen).toEqual([
      { method: "PUT", path: `/v1/devices/${DEVICE_ID}`, body: { platform: "ios" }, proved: true, token: "Bearer backend-token" },
      {
        method: "PUT",
        path: `/v1/devices/${DEVICE_ID}/push`,
        body: { service: "apns", token: APNS_TOKEN, environment: "production" },
        proved: true,
        token: "Bearer backend-token",
      },
    ]);
  });

  it("names the app a build with an id of its own is, for APNs alone, and nothing for the app itself", async () => {
    const backend = fakeBackend();
    const target = { origin: ORIGIN, backendToken: async () => "t", fetch: backend.fetchFn };
    await pushDevice(async () => signer, target, { platform: "ios", environment: "staging", app: "im.sylo.app.staging" }).register("apns", APNS_TOKEN, {
      sealed: true,
    });
    await pushDevice(async () => signer, target, { platform: "ios", environment: "staging", app: undefined }).register("apns", APNS_TOKEN);
    await pushDevice(async () => signer, target, { platform: "android", environment: "staging", app: "im.sylo.app.staging" }).register("fcm", "fcm-token");
    expect(backend.seen.filter((seen) => seen.path.endsWith("/push")).map((seen) => seen.body)).toEqual([
      { service: "apns", token: APNS_TOKEN, environment: "production", app: "im.sylo.app.staging", sealed: true },
      { service: "apns", token: APNS_TOKEN, environment: "production" },
      { service: "fcm", token: "fcm-token" },
    ]);
  });

  it("does not set the token again without the app when the backend refuses it: under the app's own topic no notification would arrive", async () => {
    const backend = fakeBackend();
    const fetchFn: typeof backend.fetchFn = async (url, init) => {
      const answer = await backend.fetchFn(url, init);
      return String(init.body ?? "").includes('"app"') ? Response.json({ error: "invalid_request" }, { status: 400 }) : answer;
    };
    const ios = pushDevice(
      async () => signer,
      { origin: ORIGIN, backendToken: async () => "t", fetch: fetchFn },
      { platform: "ios", environment: "staging", app: "im.sylo.app.staging" },
    );
    expect(await ios.register("apns", APNS_TOKEN)).toBe("refused");
    // Nor without `sealed`: the refusal is for the app, which dropping `sealed` would not change.
    expect(await ios.register("apns", APNS_TOKEN, { sealed: true })).toBe("refused");
    expect(backend.seen.filter((seen) => seen.path.endsWith("/push")).map((seen) => seen.body)).toEqual([
      { service: "apns", token: APNS_TOKEN, environment: "production", app: "im.sylo.app.staging" },
      { service: "apns", token: APNS_TOKEN, environment: "production", app: "im.sylo.app.staging", sealed: true },
    ]);
  });

  it("names a development build's environment, and an FCM token with none", async () => {
    const backend = fakeBackend();
    await iosDevice(backend, "local").register("apns", APNS_TOKEN);
    await pushDevice(
      async () => signer,
      { origin: ORIGIN, backendToken: async () => "t", fetch: backend.fetchFn },
      { platform: "android", environment: "staging" },
    ).register("fcm", "fcm-token");
    expect(backend.seen.map((seen) => seen.body)).toEqual([
      { platform: "ios" },
      { service: "apns", token: APNS_TOKEN, environment: "development" },
      { platform: "android" },
      { service: "fcm", token: "fcm-token" },
    ]);
  });

  it("stops at a registration the backend refused, and removes the token with a proof", async () => {
    const refusing = fakeBackend(409);
    expect(await iosDevice(refusing).register("apns", APNS_TOKEN)).toBe("refused");
    expect(refusing.seen).toHaveLength(1);
    const backend = fakeBackend();
    expect(await iosDevice(backend).remove()).toBe("ok");
    expect(backend.seen).toEqual([{ method: "DELETE", path: `/v1/devices/${DEVICE_ID}/push`, body: undefined, proved: true, token: "Bearer backend-token" }]);
  });

  it("knows each phone's push service and each build's APNs environment", () => {
    expect([pushServiceOf("ios"), pushServiceOf("android"), pushServiceOf("web")]).toEqual(["apns", "fcm", undefined]);
    expect([apnsEnvironment("staging"), apnsEnvironment("production"), apnsEnvironment("local")]).toEqual(["production", "production", "development"]);
  });
});

describe("NotificationsCore", () => {
  it("registers nothing until the person allows it, then registers the token", async () => {
    const backend = fakeBackend();
    const os = fakeModule();
    const core = new NotificationsCore(os.module, iosDevice(backend), "apns", () => undefined);
    await core.start();
    expect([core.getSnapshot(), backend.seen]).toEqual([{ permission: "undetermined", canAskAgain: true, registered: false }, []]);
    expect(await core.ask()).toBe("granted");
    expect(core.getSnapshot()).toEqual({ permission: "granted", canAskAgain: false, registered: true, registeredAt: expect.any(Number) });
    expect(backend.seen.map((seen) => seen.path)).toEqual([`/v1/devices/${DEVICE_ID}`, `/v1/devices/${DEVICE_ID}/push`]);
  });

  it("registers at start when the person allowed it before, and asks no question", async () => {
    const backend = fakeBackend();
    const os = fakeModule("granted");
    const core = new NotificationsCore(os.module, iosDevice(backend), "apns", () => undefined);
    await core.start();
    expect(core.getSnapshot().registered).toBe(true);
    expect(os.state.asked).toBe(0);
  });

  it("registers nothing when the person said no, or the OS has no token to give", async () => {
    const backend = fakeBackend();
    const refused = new NotificationsCore(fakeModule("undetermined", "denied").module, iosDevice(backend), "apns", () => undefined);
    await refused.start();
    expect(await refused.ask()).toBe("denied");
    const tokenless = fakeModule("granted");
    tokenless.state.token = undefined;
    const core = new NotificationsCore(tokenless.module, iosDevice(backend), "apns", () => undefined);
    await core.start();
    expect(core.getSnapshot().registered).toBe(false);
    expect(backend.seen).toEqual([]);
  });

  it("registers a new token the OS gives, and tries again in the foreground after the backend didn't take one", async () => {
    const backend = fakeBackend();
    const os = fakeModule("granted");
    const core = new NotificationsCore(os.module, iosDevice(backend), "apns", () => undefined);
    await core.start();
    os.newToken("b2".repeat(32));
    await core.foreground();
    const pushed = () => backend.seen.filter((seen) => seen.path.endsWith("/push")).map((seen) => (seen.body as { token: string }).token);
    await vi.waitFor(() => expect(pushed()).toEqual([APNS_TOKEN, "b2".repeat(32)]));
    expect(os.state.dismissed).toBe(1);
    // coming forward clears the shade but never the conversation entry: that would reset the person's own settings for it each time
    expect(os.state.forgotten).toBe(0);
    const down = fakeBackend(503);
    const later = new NotificationsCore(fakeModule("granted").module, iosDevice(down), "apns", () => undefined);
    await later.start();
    await later.foreground();
    expect(down.seen).toHaveLength(2);
  });

  it("reads the permission again when the app comes forward, so notifications allowed in the phone's settings are seen without a restart", async () => {
    const os = fakeModule("undetermined");
    const core = new NotificationsCore(os.module, iosDevice(fakeBackend()), "apns", () => undefined);
    await core.start();
    expect(core.getSnapshot().permission).toBe("undetermined");
    const heard = vi.fn();
    core.subscribe(heard);
    os.state.permission = "granted";
    await core.foreground();
    expect(core.getSnapshot().permission).toBe("granted");
    expect(heard).toHaveBeenCalled();
  });

  it("says when the token was registered and why the latest registration didn't go, and logs each try with its HTTP status", async () => {
    appLog.clear();
    const refused = new NotificationsCore(
      fakeModule("granted").module,
      iosDevice(fakeBackend(409)),
      "apns",
      () => undefined,
      () => 5,
    );
    await refused.start();
    expect(refused.getSnapshot()).toMatchObject({ registered: false, registeredAt: undefined, failure: { at: 5, code: "refused" } });
    const tokenless = fakeModule("granted");
    tokenless.state.token = undefined;
    const none = new NotificationsCore(
      tokenless.module,
      iosDevice(fakeBackend()),
      "apns",
      () => undefined,
      () => 6,
    );
    await none.start();
    expect(none.getSnapshot().failure).toEqual({ at: 6, code: "no_token" });
    const taken = new NotificationsCore(
      fakeModule("granted").module,
      iosDevice(fakeBackend()),
      "apns",
      () => undefined,
      () => 7,
    );
    await taken.start();
    expect(taken.getSnapshot()).toMatchObject({ registered: true, registeredAt: 7, failure: undefined });
    const pushed = appLog
      .getSnapshot()
      .filter((entry) => entry.event === "push.registered")
      .map((entry) => entry.fields)
      .toReversed();
    expect(pushed).toEqual([
      { service: "apns", outcome: "refused", step: "device", http_status: 409 },
      { service: "apns", outcome: "no_token" },
      { service: "apns", outcome: "ok", step: "token", http_status: 200 },
    ]);
    expect(JSON.stringify(appLog.getSnapshot())).not.toContain(APNS_TOKEN);
  });

  it("opens the conversation on a tap, and forgets the token on sign-out, hearing nothing after", async () => {
    const backend = fakeBackend();
    const os = fakeModule("granted");
    let opened = 0;
    const core = new NotificationsCore(os.module, iosDevice(backend), "apns", () => {
      opened += 1;
    });
    await core.start();
    os.tap();
    expect(opened).toBe(1);
    await core.forget();
    // Once as the sign-out starts, and once more after the token is gone, for a notice drawn in between.
    expect(os.state.dismissed).toBe(2);
    expect(os.state.forgotten).toBe(1);
    // Once the credential is gone the shade is swept again, and once more a moment later for a draw still queued.
    await core.clearShade();
    expect(os.state.dismissed).toBe(4);
    expect(os.state.forgotten).toBe(2);
    expect(backend.seen.at(-1)).toMatchObject({ method: "DELETE", path: `/v1/devices/${DEVICE_ID}/push`, proved: true });
    os.tap();
    os.newToken("c3".repeat(32));
    expect(opened).toBe(1);
    expect(backend.seen.filter((seen) => seen.method === "PUT")).toHaveLength(2);
  });

  it("wipes an iPhone's notice keys as the person signs out, before the token goes, and goes on when the key module fails", async () => {
    const backend = fakeBackend();
    const os = fakeModule("granted");
    const order: string[] = [];
    const wiping = (fails: boolean): PushModule => ({
      ...os.module,
      noticeKeys: {
        key: async () => new Uint8Array(65),
        keep: async () => undefined,
        wipe: () => {
          order.push(`wipe:${backend.seen.filter((seen) => seen.method === "DELETE").length}`);
          if (fails) {
            throw new Error("keychain");
          }
        },
      },
    });
    await new NotificationsCore(wiping(false), iosDevice(backend), "apns", () => undefined).forget();
    await new NotificationsCore(wiping(true), iosDevice(backend), "apns", () => undefined).forget();
    expect(order).toEqual(["wipe:0", "wipe:1"]);
    expect(backend.seen.filter((seen) => seen.method === "DELETE")).toHaveLength(2);
  });

  it("has the session's notice keeper wipe at sign-out, so a write it had under way can't land after the wipe, and stops it when disposed", async () => {
    const backend = fakeBackend();
    const os = fakeModule("granted");
    const calls: string[] = [];
    const module: PushModule = {
      ...os.module,
      noticeKeys: { key: async () => new Uint8Array(65), keep: async () => undefined, wipe: () => calls.push("module.wipe") },
    };
    const keeper = (name: string) => ({
      refresh: () => calls.push(`${name}.refresh`),
      stop: () => calls.push(`${name}.stop`),
      wipe: () => calls.push(`${name}.wipe`),
    });
    const core = new NotificationsCore(module, iosDevice(backend), "apns", () => undefined);
    core.holdNoticeKeeper(keeper("first"));
    core.holdNoticeKeeper(keeper("second"));
    await core.forget();
    expect(calls).toEqual(["first.stop", "second.stop", "second.wipe"]);

    const disposed = new NotificationsCore(module, iosDevice(backend), "apns", () => undefined);
    disposed.holdNoticeKeeper(keeper("third"));
    disposed.dispose();
    expect(calls.slice(3)).toEqual(["third.stop"]);
  });

  it("says chats with the token only where the module opens a chat's alert, which a build with chats closed never does", async () => {
    const backend = fakeBackend();
    const os = fakeModule("granted");
    await new NotificationsCore({ ...os.module, opensSealedNotices: true }, iosDevice(backend), "apns", () => undefined).start();
    await new NotificationsCore({ ...os.module, opensSealedNotices: true, opensChatAlerts: true }, iosDevice(backend), "apns", () => undefined).start();
    expect(backend.seen.filter((seen) => seen.path.endsWith("/push")).map((seen) => seen.body)).toEqual([
      { service: "apns", token: APNS_TOKEN, environment: "production", sealed: true },
      { service: "apns", token: APNS_TOKEN, environment: "production", sealed: true, chats: true },
    ]);
  });

  it("has the session's alert keeper wipe the alert keys at sign-out, the module's host where there is none, and stops it when disposed", async () => {
    const backend = fakeBackend();
    const os = fakeModule("granted");
    const calls: string[] = [];
    const module: PushModule = {
      ...os.module,
      alertKeys: { key: async () => new Uint8Array(65), keep: async () => undefined, wipe: () => calls.push("alerts.wipe") },
    };
    const keeper = (name: string) => ({
      refresh: () => calls.push(`${name}.refresh`),
      stop: () => calls.push(`${name}.stop`),
      wipe: () => calls.push(`${name}.wipe`),
    });
    await new NotificationsCore(module, iosDevice(backend), "apns", () => undefined).forget();
    expect(calls).toEqual(["alerts.wipe"]);
    const core = new NotificationsCore(module, iosDevice(backend), "apns", () => undefined);
    core.holdAlertKeeper(keeper("first"));
    core.holdAlertKeeper(keeper("second"));
    await core.forget();
    expect(calls.slice(1)).toEqual(["first.stop", "second.stop", "second.wipe"]);
    const disposed = new NotificationsCore(module, iosDevice(backend), "apns", () => undefined);
    disposed.holdAlertKeeper(keeper("third"));
    disposed.dispose();
    expect(calls.slice(4)).toEqual(["third.stop"]);
  });

  it("hands on the link a tap on a chat's alert opens", async () => {
    const os = fakeModule("granted");
    const tapped: (string | undefined)[][] = [];
    const core = new NotificationsCore(os.module, iosDevice(fakeBackend()), "apns", (kind, _id, link) => tapped.push([kind, link]));
    await core.start();
    os.tap("chat", "notice?k=chat");
    expect(tapped).toEqual([["chat", "notice?k=chat"]]);
  });

  it("removes the token on sign-out even when this launch never registered it (the person refused the permission, or the token came late)", async () => {
    const backend = fakeBackend();
    const os = fakeModule("denied");
    const core = new NotificationsCore(os.module, iosDevice(backend), "apns", () => undefined);
    await core.start();
    expect(backend.seen.filter((seen) => seen.method === "PUT")).toHaveLength(0);
    await core.forget();
    expect(backend.seen.filter((seen) => seen.method === "DELETE")).toHaveLength(1);
  });

  it("hands on the kind a tap carried, so a login's or a device's notice opens the person's devices", async () => {
    const os = fakeModule("granted");
    const tapped: (string | undefined)[] = [];
    const core = new NotificationsCore(os.module, iosDevice(fakeBackend()), "apns", (kind) => tapped.push(kind));
    await core.start();
    os.tap("login");
    os.tap("message");
    os.tap();
    expect(tapped).toEqual(["login", "message", undefined]);
    expect(tapped.map(tappedPlace)).toEqual(["devices", "conversation", "conversation"]);
    expect(["device", "card", "deletion", "task"].map(tappedPlace)).toEqual(["devices", "conversation", "conversation", "tasks"]);
  });

  it("opens the page that approves a device for a device asking to join (rule 156)", async () => {
    const os = fakeModule("granted");
    const tapped: (string | undefined)[] = [];
    const core = new NotificationsCore(os.module, iosDevice(fakeBackend()), "apns", (kind) => tapped.push(kind));
    await core.start();
    os.tap("join");
    expect(tapped.map(tappedPlace)).toEqual(["approve"]);
  });
});

describe("a tapped notification's kind", () => {
  it("is FCM's data.kind, as expo-notifications gives the content's data on Android", () => {
    expect(tappedKind({ kind: "device" }, { type: "push" })).toBe("device");
  });

  it("is APNs's kind beside aps, which expo-notifications gives only in the trigger's payload on iOS", () => {
    expect(tappedKind(null, { aps: { alert: { body: "A browser logged in to your Sylo" } }, kind: "login" })).toBe("login");
  });

  it("opens a chat's alert at its sender, whom the extension put beside the kind, and at the Chats page where it didn't", () => {
    const from = "S".repeat(43);
    expect(tappedChatLink(null, { aps: {}, kind: "chat", alert: "AAAA", from })).toBe(`notice?k=chat&p=${from}`);
    expect(tappedChatLink(null, { aps: {}, kind: "chat", alert: "AAAA" })).toBe("notice?k=chat");
    expect(tappedChatLink(null, { aps: {}, kind: "chat", from: "not an account" })).toBe("notice?k=chat");
    expect(tappedChatLink(null, { aps: {}, kind: "message", from })).toBeUndefined();
  });

  it("opens a group's alert at its group, whose id the extension put beside the kind", () => {
    const ref = "G".repeat(22);
    expect(tappedChatLink(null, { aps: {}, kind: "chat", alert: "AAAA", group: ref })).toBe(`notice?k=chat&g=${ref}`);
    expect(tappedChatLink(null, { aps: {}, kind: "chat", group: `g.${ref}` })).toBe("notice?k=chat");
    // shown in front unless that group is the one open
    const payload = { aps: {}, kind: "chat", group: ref };
    expect([shownInFront(null, payload, `g.${ref}`), shownInFront(null, payload, `g.${"H".repeat(22)}`), shownInFront(null, payload, "S".repeat(43))]).toEqual([
      false,
      true,
      true,
    ]);
  });

  it("shows a chat's alert with the app in front unless its chat is the one open, and no other kind", () => {
    const sam = "S".repeat(43);
    const kim = "K".repeat(43);
    const payload = { aps: {}, kind: "chat", from: sam };
    expect([shownInFront(null, payload, undefined), shownInFront(null, payload, kim), shownInFront(null, payload, sam)]).toEqual([true, true, false]);
    // one the extension couldn't open names no sender: it shows, whichever chat is open
    expect(shownInFront(null, { aps: {}, kind: "chat" }, sam)).toBe(true);
    expect(shownInFront(null, { aps: {}, kind: "message" }, undefined)).toBe(false);
  });

  it("is no kind when neither carries one as text", () => {
    expect(tappedKind(undefined, undefined)).toBeUndefined();
    expect(tappedKind({}, { aps: {} })).toBeUndefined();
    expect(tappedKind({ kind: 7 }, "login")).toBeUndefined();
  });
});
