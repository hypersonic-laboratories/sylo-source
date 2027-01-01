// The session owner (./owner.ts) as the app runs it, with everything it builds mocked to a stand-in that records what happened to it: what a root
// layout that mounts again does to the session (nothing), and what ending an account does before the next one exists. The hooks, the host and the owner's
// own logic are real; each core and link is a stand-in, as the cores' own tests hold what they do.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppleInbox } from "../core/billing/apple/inbox.ts";
import { FakePurchases, fakeTransaction } from "../core/billing/purchases/fake.ts";

const world = vi.hoisted(() => ({
  log: [] as string[],
  kept: undefined as unknown,
  readKept: 0,
  tokenSources: [] as { credential: unknown; calls: number }[],
  chats: [] as { id: number; stop: ReturnType<typeof vi.fn<() => void>>; start: ReturnType<typeof vi.fn<() => void>> }[],
  cores: [] as { name: string; dispose: ReturnType<typeof vi.fn<() => void>> }[],
  standingSetters: [] as { user: string | undefined; set: (known: string) => void }[],
  // what the enrolment sends the person back to sign in with, what the device answers for its cache, and each close of the cache
  sendBack: undefined as undefined | (() => void),
  deviceCache: async (): Promise<unknown> => undefined,
  closes: [] as unknown[],
  signedOutAt: [] as string[],
  // a server of the person's own: whether the build offers it, the pin the store holds, and each install's endpoints' pin
  offers: false,
  pin: undefined as unknown,
  endpointPins: [] as unknown[],
  // the codes each install's sign-in client was made to take
  clientCodes: [] as unknown[],
  // the gate's deps as the owner made them, whether its proof fails, and whether erasing the server's devices fails
  gateDeps: undefined as undefined | { onNewer?: (server: unknown) => void },
  proofFails: false,
  // what the gate's proof says: whether the server proves its connections
  proves: true,
  forgetFails: false,
  // whether leaving anyway stops at its devices, and whether the namespace's erase stops
  anywayFails: false,
  // the code a stopped leave carries ("rotation_kept" for a kept key rotation, "failed" for anything else), and what the device says is at stake
  forgetCode: "rotation_kept",
  stake: "new_words",
  eraseFails: false,
  pushPinned: [] as boolean[],
  // the launch's own inbox, and what the account's backend was asked of billing: reads of `GET /billing`, and the transactions posted to it
  inbox: undefined as unknown,
  billingReads: 0,
  posted: [] as string[],
  // how each launch had the device look for purged accounts, whether the one it was on is gone, and whether that waits to be told
  sweeps: [] as { signedIn: boolean }[],
  sweptOwn: false,
  // whether the walk is over, each look at this device's standing, what the device list tells of a removal with, and who hears the app come back
  over: false,
  lookAgain: vi.fn<() => void>(),
  onRemoved: undefined as undefined | (() => void),
  isRemoved: false,
  standingSources: undefined as undefined | { isRemoved?: () => Promise<boolean> },
  // what the words' join tells once it is done, and what is told of it: the standing and the device list
  onJoined: undefined as undefined | (() => void),
  joined: [] as string[],
  offline: false,
  presence: new Set<(event: string) => void>(),
}));

/** A value that is every export and every call: for the modules the owner wires and these tests do not read. */
const ghost = vi.hoisted(() => {
  const make = (): never =>
    // biome-ignore lint/complexity/useArrowFunction: a Proxy's target must be a function that can be constructed, which an arrow function is not
    new Proxy(function () {}, {
      get: (_target, key) =>
        key === "then" || key === "constructor" || key === "toJSON" || key === "asymmetricMatch" || key === "$$typeof" || typeof key === "symbol"
          ? undefined
          : make(),
      apply: () => make(),
      construct: () => make(),
      has: () => true,
    }) as never;
  return Object.assign(make, {
    module: () =>
      new Proxy(
        {},
        {
          get: (_target, key) =>
            key === "then" || key === "constructor" || key === "toJSON" || key === "asymmetricMatch" || key === "$$typeof" || typeof key === "symbol"
              ? undefined
              : make(),
          has: () => true,
        },
      ) as never,
  });
});

/** An object that has what it was given and a ghost for anything else. */
const withGhosts = vi.hoisted(
  () => (given: Record<string | symbol, unknown>) =>
    new Proxy(given, { get: (target, key) => (key in target ? target[key] : key === "then" ? undefined : ghost()) }),
);

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("expo-router", () => ({ router: { navigate: () => undefined, replace: () => undefined } }));
vi.mock("../i18n", () => ({ i18n: { locale: "en", on: () => () => undefined } }));
vi.mock("@sylo/protocol/base64url", () => ({ decodeBase64url: () => new Uint8Array() }));
vi.mock("@sylo/protocol/client/audit-sink", () => ({ NO_AUDIT: {} }));
vi.mock("./kept.ts", () => ({
  readKept: async () => {
    world.readKept += 1;
    return world.kept;
  },
  settleKept: async () => undefined,
}));
vi.mock("./kept", () => ({
  readKept: async () => {
    world.readKept += 1;
    return world.kept;
  },
  settleKept: async () => undefined,
}));
vi.mock("@/core/config/endpoints", () => ({
  ConfigError: class extends Error {},
  endpointsFor: (_settings: unknown, _platform: unknown, pin: unknown) => ({
    pinned: world.endpointPins.push(pin),
    env: "dev",
    apiOrigin: "https://api.example.invalid",
    edgeOrigin: "https://edge.example.invalid",
    connectUrl: "wss://edge.example.invalid/connect",
  }),
}));
vi.mock("@/core/config/firebase", () => ({ firebaseFor: () => undefined }));
vi.mock("@/core/config/build-settings", () => ({ buildSettings: () => ({}), firebaseBuildSettings: () => ({}), keyReleaseBuildSetting: () => undefined }));
vi.mock("@/core/platform/storage", () => ({
  deviceStore: () => ({}),
  installPins: {
    get offered() {
      return world.offers;
    },
    now: () => (world.offers ? { known: false, reading: Promise.resolve(world.pin) } : { known: true, pin: undefined }),
    read: async () => {
      world.log.push("pin.read");
      return world.pin;
    },
    adopt: (pin: unknown) => {
      world.log.push(pin === undefined ? "pin.adopt none" : "pin.adopt");
      world.pin = pin;
    },
  },
  rawStore: () => ({}),
  replaceStore: () => world.log.push("store.replace"),
  leaveStore: () => world.log.push("store.leave"),
  serverStore: () => ({ server: true }),
  eraseServerNamespace: async () => {
    world.log.push("namespace.erase");
    if (world.eraseFails) throw new Error("the store stopped");
  },
  leavesKept: async () => false,
  sharesPhone: async () => false,
  signedInHere: async () => undefined,
}));
vi.mock("@/core/auth/credentials", () => ({
  sessionTokens: (credential: unknown) => {
    if (credential === undefined) return undefined;
    const source = {
      credential,
      calls: 0,
      backendToken: () => (source.calls += 1),
      edgeToken: () => {
        world.log.push("edge.token");
        if (world.offline) throw new Error("offline");
        return (source.calls += 1);
      },
      renewAhead: () => (source.calls += 1),
    };
    world.tokenSources.push(source);
    return source;
  },
  edgeTokens: (_credential: unknown, sessions: { edgeToken: () => unknown } | undefined) =>
    sessions === undefined ? undefined : async () => sessions.edgeToken(),
  heldEdgeToken: (_credential: unknown, sessions: unknown) => (sessions === undefined ? undefined : () => undefined),
  saveCredential: async () => undefined,
  forgetCredential: async (store: { server?: true }) => {
    world.log.push(store.server === true ? "server.forgetCredential" : "forgetCredential");
    if (store.server === true && world.eraseFails) throw new Error("the store stopped");
  },
}));
vi.mock("@/core/auth/refusals", () => ({
  SessionRefusals: class {
    watching() {
      return () => undefined;
    }
    tell() {}
  },
}));
vi.mock("@/core/auth/sign-in-client", () => ({
  SignInClient: class {
    constructor(_origin: unknown, _fetch: unknown, codes: unknown) {
      world.clientCodes.push(codes);
    }
    signOut(session: string) {
      world.signedOutAt.push(session);
    }
  },
}));
vi.mock("@/core/auth/sign-in-again", () => ({
  enrollOrSignInAgain: (_enroll: unknown, { signInAgain }: { signInAgain: () => void }) => {
    world.sendBack = signInAgain;
    return () => undefined;
  },
}));
vi.mock("@/core/device/this-device", () => ({
  thisDevice: () =>
    withGhosts({
      identity: async () => undefined,
      account: async () => {
        world.log.push("device.account");
        return undefined;
      },
      cache: () => world.deviceCache(),
      isRemoved: async () => world.isRemoved,
      recovery: (_token: unknown, onJoined: () => void) => {
        world.onJoined = onJoined;
        return {};
      },
      sealedView: undefined,
      lock: undefined,
      remote: undefined,
      people: undefined,
      close: async () => world.log.push("device.close"),
      sweepPurged: async (at: { signedIn: boolean }) => {
        world.sweeps.push(at);
        return world.sweptOwn;
      },
      forgetHere: async () => {
        world.log.push("device.forgetHere");
        if (world.forgetFails) throw Object.assign(new Error("a device kept here wasn't erased with its keys"), { code: world.forgetCode });
      },
      rotationStake: async () => {
        if (world.stake === "throws") throw new Error("the store won't be read now");
        return world.stake;
      },
      forgetHereAnyway: async () => {
        world.log.push("device.forgetHereAnyway");
        if (world.anywayFails) throw new Error("a device kept here wasn't erased with its keys");
      },
    }),
}));
vi.mock("@/core/server/gate", () => ({
  serverGate: (deps: { onNewer?: (server: unknown) => void }) => {
    world.gateDeps = deps;
    return {
      prove: async () => {
        world.log.push("gate.prove");
        if (world.proofFails) throw new Error("the proof didn't pass");
        return { ok: true, server: {}, proves: world.proves, marked: false };
      },
      fetch: (base: unknown) => base,
      proving: (base: unknown) => base,
      subscribe: () => () => undefined,
      last: () => undefined,
    };
  },
}));
vi.mock("@/core/server/core", () => ({ openServerCore: async () => undefined, pinOf: (_env: unknown, server: unknown) => ({ pin: server }) }));
vi.mock("@/core/server/pin", () => ({
  savePin: async () => world.log.push("pin.save"),
  forgetPin: async () => world.log.push("pin.forget"),
  saveLeft: async () => world.log.push("left.save"),
}));
vi.mock("@/core/auth/use-phone-step", () => ({ phoneStep: () => ({ gate: "none", check: undefined, verified: async () => "ok" }) }));
vi.mock("@/core/recovery/standing", () => ({
  standingOf: (h: import("./host").Hooks, { user, sources }: { user: string | undefined; sources: undefined | { isRemoved?: () => Promise<boolean> } }) => {
    world.standingSources = sources;
    const [known, setKnown] = h.state<string | undefined>(undefined);
    h.effect(() => {
      world.standingSetters.push({ user, set: setKnown });
      if (user !== undefined) setKnown("on");
    }, [user]);
    return { standing: user === undefined ? "unknown" : (known ?? "checking"), joined: () => void world.joined.push("standing"), lookAgain: world.lookAgain };
  },
}));
vi.mock("@/core/chat/use-chat", () => ({
  chatStore: (h: import("./host").Hooks, input: { token?: () => unknown } | undefined) => {
    const store = h.memo(() => {
      if (input === undefined) return undefined;
      const chat = { id: world.chats.length + 1, start: vi.fn<() => void>(), stop: vi.fn<() => void>(), input };
      world.chats.push(chat);
      return withGhosts({ ...chat, getSnapshot: () => ({}), subscribe: () => () => undefined, onAccountGone: () => () => undefined });
    }, [input]);
    h.effect(() => {
      if (store === undefined) return;
      const chat = world.chats.at(-1);
      chat?.start();
      void Promise.resolve(input?.token?.()).catch(() => undefined);
      return () => {
        world.log.push("chat.stop");
        chat?.stop();
      };
    }, [store]);
    return store;
  },
}));
const core = (name: string) => {
  const made = { name, dispose: vi.fn<() => void>() };
  world.cores.push(made);
  return made;
};
vi.mock("@/core/devices/use-devices", () => ({
  devicesCore: (h: import("./host").Hooks, input: { sessions: unknown; onRemoved?: () => void }) => {
    world.onRemoved = input.onRemoved;
    const made = h.memo(
      () => (input.sessions === undefined ? undefined : Object.assign(core("devices"), { joined: async () => void world.joined.push("devices") })),
      [input.sessions],
    );
    h.effect(() => (made === undefined ? undefined : () => made.dispose()), [made]);
    return made;
  },
}));
vi.mock("@/core/vault/use-vault", () => ({
  vaultCore: (h: import("./host").Hooks, input: { sessions: unknown }) => {
    const made = h.memo(() => (input.sessions === undefined ? undefined : core("vault")), [input.sessions]);
    h.effect(() => (made === undefined ? undefined : () => made.dispose()), [made]);
    return made;
  },
  signinCore: () => undefined,
  podCopy: () => undefined,
}));
vi.mock("@/core/notifications/use-notifications", () => ({
  notificationsCore: (h: import("./host").Hooks, input: { isSignedIn: boolean; pinned?: boolean }) =>
    // what the core was told of a pin (a pinned install registers no push: core/notifications/use-notifications.ts)
    world.pushPinned.push(input.pinned === true) &&
    h.memo(
      () =>
        input.isSignedIn
          ? {
              forget: async () => {
                world.log.push("push.forget");
              },
              clearShade: () => world.log.push("clearShade"),
            }
          : undefined,
      [input.isSignedIn],
    ),
}));
const NO_COMPANION = vi.hoisted(() => ({ login: { state: "none" } }));
vi.mock("@/core/companion/use-companion", () => ({
  companionCore: () => undefined,
  companion: () => NO_COMPANION,
  companionChatInput: () => undefined,
}));
vi.mock("@/core/vault/use-cards", () => ({
  cardStore: (h: import("./host").Hooks, vault: unknown) => {
    const made = h.memo(() => (vault === undefined ? undefined : core("cards")), [vault]);
    h.effect(() => (made === undefined ? undefined : () => made.dispose()), [made]);
    return made;
  },
  payCore: () => undefined,
}));
vi.mock("@/core/deletion/deleted-notice", () => ({ takeDeletedNotice: async () => world.sweptOwn && world.sweeps.length > 0 }));
vi.mock("@/core/companion/storage-notice", () => ({ takeStorageNotice: async () => false }));
vi.mock("@/core/companion/web-login", () => ({ thisPageLogin: () => "device" }));
vi.mock("@/release", () => ({ RELEASE: {}, STORE_BUILD: false }));
vi.mock("@/nav/desktop", () => ({ DESKTOP: false, onNotificationClick: () => () => undefined }));
vi.mock("@/core/diagnostics/app-log", () => ({ appLog: { record: () => undefined, clear: () => undefined } }));

vi.mock("@/auth/endSession", () => ghost.module());
vi.mock("@/boot/keep/app", () => ghost.module());
vi.mock("@/core/app-presence-platform", () => ({
  appPresence: {
    subscribe: (listener: (event: string) => void) => {
      world.presence.add(listener);
      return () => world.presence.delete(listener);
    },
  },
}));
vi.mock("@/core/auth/account-facts", () => ghost.module());
vi.mock("@/core/auth/pending-sign-in", () => ({
  forgetPendingSignIn: async (store: { server?: true }) => {
    if (store.server === true) world.log.push("server.forgetPending");
  },
}));
vi.mock("@/core/auth/phone-step", () => ghost.module());
vi.mock("@/core/billing/apple/live", () => ({
  get appleInbox() {
    return world.inbox;
  },
}));
// a backend that answers `GET /billing` with an app account token whoever asks, as a hostile server would, and takes every transaction posted to it
vi.mock("@/core/billing/billing-api", () => ({
  billingSessions: ({ signedIn }: { signedIn: unknown }) => signedIn,
  billingApi: (sessions: unknown) =>
    sessions === undefined
      ? undefined
      : {
          state: async () => {
            world.billingReads += 1;
            return { ok: true, value: { open: true, apple: { token: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" } } };
          },
          appleTransaction: async (signed: string) => {
            world.posted.push(signed);
            return { kind: "accepted", state: undefined };
          },
        },
}));
vi.mock("@/core/billing/billing-client", () => ghost.module());
vi.mock("@/core/browser/sealed", () => ghost.module());
vi.mock("@/core/cache/cache", () => {
  const closeCache = (how: unknown) => void world.closes.push(how);
  return new Proxy(ghost.module() as Record<string, unknown>, { get: (rest, key) => (key === "closeCache" ? closeCache : Reflect.get(rest, key)) });
});
vi.mock("@/core/chat/first-frame", () => ghost.module());
vi.mock("@/core/chat/store", () => ghost.module());
vi.mock("@/core/companion/end-login", () => ghost.module());
vi.mock("@/core/connect/use-connect", () => ghost.module());
vi.mock("@/core/deletion/use-deletion", () => ghost.module());
vi.mock("@/core/desktop/app", () => ghost.module());
vi.mock("@/core/desktop/home", () => ghost.module());
vi.mock("@/core/desktop/home-back", () => ghost.module());
vi.mock("@/core/desktop/home-commands", () => ghost.module());
vi.mock("@/core/desktop/home-drop", () => ghost.module());
vi.mock("@/core/device/early-open", () => ghost.module());
vi.mock("@/core/device/interim", () => ghost.module());
vi.mock("@/core/device/making", () => ghost.module());
vi.mock("@/core/device/remote-grant", () => ghost.module());
vi.mock("@/core/devices/link", () => ghost.module());
vi.mock("@/core/diagnostics/client-log-link", () => ghost.module());
vi.mock("@/core/diagnostics/forget-person", () => ghost.module());
vi.mock("@/core/errors/reporting", () => ghost.module());
vi.mock("@/core/feedback/use-feedback", () => ghost.module());
vi.mock("@/core/home/records", () => ghost.module());
vi.mock("@/core/home/tickets", () => ghost.module());
vi.mock("@/core/links/held-link", () => ghost.module());
vi.mock("@/core/notifications/ask-on-routine", () => ghost.module());
vi.mock("@/core/notifications/notice-link", () => ghost.module());
vi.mock("@/core/notifications/notice-look", () => ghost.module());
vi.mock("@/core/notifications/notifications-core", () => ghost.module());
vi.mock("@/core/notifications/offer", () => ghost.module());
vi.mock("@/core/notifications/previews", () => ghost.module());
vi.mock("@/core/notifications/push-module", () => ({
  wipeNoticeKeys: () => world.log.push("noticeKeys.wipe"),
  settleAlertKeys: () => undefined,
  alertKeysHere: () => undefined,
}));
vi.mock("@/core/onboarding/profile", () => ghost.module());
vi.mock("@/core/onboarding/use-profile-sync", () => ghost.module());
vi.mock("@/core/pairing/backend", () => ghost.module());
vi.mock("@/core/pairing/join-notice", () => ghost.module());
vi.mock("@/core/pairing/open-approvers", () => ghost.module());
vi.mock("@/core/pairing/use-pairing", () => ghost.module());
vi.mock("@/core/routines/key-set", () => ghost.module());
vi.mock("@/core/routines/use-routines", () => ghost.module());
vi.mock("@/core/unlock-log/use-unlock-log", () => ghost.module());
vi.mock("@/core/vault/audit", () => ghost.module());
vi.mock("@/features/autonomy/live-link", () => ghost.module());
vi.mock("@/features/calls/link", () => ghost.module());
vi.mock("@/features/chat/cards/browser/vault-bind", () => ghost.module());
vi.mock("@/features/chat/link", () => ghost.module());
vi.mock("@/features/chat/noted/detail-receipts-link", () => ghost.module());
vi.mock("@/features/chat/noted/live-link", () => ghost.module());
vi.mock("@/features/chat/noted/page-receipts-link", () => ghost.module());
vi.mock("@/features/chat/noted/todo-receipts-link", () => ghost.module());
vi.mock("@/features/chat/notice/offer-store", () => ghost.module());
vi.mock("@/features/chat/onboarding/live", () => ghost.module());
vi.mock("@/features/chat/open-message-store", () => ghost.module());
vi.mock("@/features/hands/store", () => ghost.module());
vi.mock("@/features/hands/host-session", () => ({ releaseHostSession: async () => world.log.push("host.release") }));
vi.mock("@/features/library/locked/lock-custody", () => ghost.module());
vi.mock("@/features/library/locked/lock-custody-platform", () => ghost.module());
vi.mock("@/features/library/locked/lock-vault", () => ghost.module());
vi.mock("@/features/library/locked/locked-store", () => ghost.module());
vi.mock("@/features/library/locked/native-lock-host", () => ghost.module());
vi.mock("@/features/library/locked/web-lock-host", () => ghost.module());
vi.mock("@/features/mepedia/dreams/live-link", () => ghost.module());
vi.mock("@/features/mepedia/keeping/live-link", () => ghost.module());
vi.mock("@/features/mepedia/noted/live-link", () => ghost.module());
vi.mock("@/features/mepedia/pictures", () => ghost.module());
vi.mock("@/features/mepedia/rebuild/live-link", () => ghost.module());
vi.mock("@/features/notify/desktop-link", () => ghost.module());
vi.mock("@/features/notify/desktop-notices", () => ghost.module());
vi.mock("@/features/onboarding/greeting", () => ghost.module());
vi.mock("@/features/pairing/here", () => ghost.module());
vi.mock("@/features/pairing/join-ask", () => ghost.module());
vi.mock("@/features/settings/activity/store", () => ghost.module());
vi.mock("@/features/settings/custom/use-custom-core", () => ghost.module());
vi.mock("@/features/settings/data/live-download", () => ghost.module());
vi.mock("@/features/settings/details/store", () => ghost.module());
vi.mock("@/features/settings/learned/store", () => ghost.module());
vi.mock("@/features/settings/model-link", () => ghost.module());
vi.mock("@/features/sidechats/kept", () => ghost.module());
vi.mock("@/features/sidechats/store", () => ghost.module());
vi.mock("@/features/stickers/live-link", () => ghost.module());
vi.mock("@/features/sylo/browserRecords", () => ghost.module());
vi.mock("@/features/sylo/customize/soul/live", () => ghost.module());
vi.mock("@/features/sylo/journal/items/store", () => ghost.module());
vi.mock("@/features/sylo/journal/live-link", () => ghost.module());
vi.mock("@/features/sylo/journal/warm", () => ghost.module());
vi.mock("@/features/sylo/linkThumbs", () => ghost.module());
vi.mock("@/features/sylo/taskThumbs", () => ghost.module());
vi.mock("@/features/things/kept-runs", () => ghost.module());
vi.mock("@/features/things/live-reminders-link", () => ghost.module());
vi.mock("@/features/things/live-todos-link", () => ghost.module());
vi.mock("@/features/things/run-link", () => ghost.module());
vi.mock("@/features/vault/live", () => ghost.module());
vi.mock("@/features/vault/live-cards", () => ghost.module());
vi.mock("@/features/voice/live", () => ghost.module());
vi.mock("@/features/web-device/locked-keys", () => ghost.module());
vi.mock("@/features/web-device/locked-relay", () => ghost.module());
vi.mock("@/features/web-device/use-key-page", () => ghost.module());
vi.mock("@/presence/looks", () => ghost.module());
vi.mock(
  "@/state/onboarding",
  () => new Proxy(ghost.module() as object, { get: (rest, key) => (key === "onboardingOver" ? () => world.over : Reflect.get(rest, key)) }),
);
vi.mock("@/state/shell", () => ghost.module());

const A = { kind: "session", session: "session-a", user: "user-a" } as const;
const B = { kind: "session", session: "session-b", user: "user-b" } as const;
const LOADED = (credential: unknown) => ({ credential, profile: undefined, phoneCheckedFor: credential === undefined ? undefined : "user", hasStood: true });

/** The owner and the session store of a fresh module graph, started and settled with the kept sign-in given. */
async function launch(credential: unknown) {
  vi.resetModules();
  world.kept = LOADED(credential);
  world.log.length = 0;
  world.readKept = 0;
  world.tokenSources.length = 0;
  world.chats.length = 0;
  world.cores.length = 0;
  world.standingSetters.length = 0;
  world.signedOutAt.length = 0;
  world.endpointPins.length = 0;
  world.clientCodes.length = 0;
  world.billingReads = 0;
  world.posted.length = 0;
  world.sweeps.length = 0;
  const appStore = new FakePurchases();
  world.inbox = new AppleInbox(appStore);
  const { sessionOwner } = await import("./owner.ts");
  const { useSession } = await import("./session.ts");
  sessionOwner.start();
  await settle();
  return { sessionOwner, useSession, appStore };
}

/** Lets the kept read, the cache's opening and every run the host scheduled end. */
async function settle() {
  for (let tick = 0; tick < 12; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

// The owner's module graph (every core and link it wires, most stood in) is transformed once here, as setup: each test then imports a fresh
// copy from that cache, and the first no longer spends its own time limit on the cold transform.
beforeAll(async () => {
  await import("./owner.ts");
}, 60_000);

beforeEach(() => {
  world.log.length = 0;
});

describe("a root mounted again starts nothing", () => {
  it("leaves the session, the chat and every core as they were: no read, no token source, no new chat, and never a session that is not loaded", async () => {
    const { sessionOwner, useSession } = await launch(A);
    const chat = useSession.getState().chat;
    const devices = useSession.getState().devices;
    expect(chat).toBeDefined();
    expect(devices).toBeDefined();
    expect(useSession.getState().credential).toBe(A);
    const before = { read: world.readKept, tokens: world.tokenSources.length, chats: world.chats.length, cores: world.cores.length };
    const loadedNow: boolean[] = [];
    const off = useSession.subscribe((state) => loadedNow.push(state.loaded));

    // the layout's tree mounts again: it calls start() as the module does and draws from the session as it is
    sessionOwner.start();
    sessionOwner.start();
    await settle();
    off();

    expect({ read: world.readKept, tokens: world.tokenSources.length, chats: world.chats.length, cores: world.cores.length }).toEqual(before);
    expect(useSession.getState().chat).toBe(chat);
    expect(useSession.getState().devices).toBe(devices);
    expect(loadedNow).not.toContain(false);
    expect(world.chats[0]?.stop).not.toHaveBeenCalled();
  });
});

describe("an account this phone left before its purge", () => {
  it("is looked for once at each launch, the one the phone is on only with nobody signed in, and its end is told", async () => {
    const signedIn = await launch(A);
    signedIn.sessionOwner.start();
    await settle();
    expect(world.sweeps).toEqual([{ signedIn: true }]);
    expect(signedIn.sessionOwner.deletedNotice.get()).toBe(false);

    world.sweptOwn = true;
    try {
      const { sessionOwner } = await launch(undefined);
      expect(world.sweeps).toEqual([{ signedIn: false }]);
      expect(sessionOwner.deletedNotice.get()).toBe(true);
    } finally {
      world.sweptOwn = false;
    }
  });
});

describe("sign-out ends the run before it returns", () => {
  it("closes the chat, disposes every core and leaves nothing of the account published, with the push token's goodbye first", async () => {
    const { sessionOwner, useSession } = await launch(A);
    const chat = world.chats[0];
    const cores = [...world.cores];
    expect(cores.length).toBeGreaterThan(0);
    expect(useSession.getState().vault).toBeDefined();

    sessionOwner.signOut();

    // when signOut() returns, in this call stack
    expect(chat?.stop).toHaveBeenCalledTimes(1);
    for (const made of cores) expect(made.dispose, made.name).toHaveBeenCalledTimes(1);
    const state = useSession.getState();
    expect(state.loaded).toBe(true);
    expect({
      credential: state.credential,
      chat: state.chat,
      edgeToken: state.edgeToken,
      hostDevice: state.hostDevice,
      vault: state.vault,
      cards: state.cards,
      pays: state.pays,
      signins: state.signins,
      devices: state.devices,
    }).toEqual({
      credential: undefined,
      chat: undefined,
      edgeToken: undefined,
      hostDevice: undefined,
      vault: undefined,
      cards: undefined,
      pays: undefined,
      signins: undefined,
      devices: undefined,
    });
    expect(world.log.indexOf("push.forget")).toBeGreaterThanOrEqual(0);
    expect(world.log.indexOf("push.forget")).toBeLessThan(world.log.indexOf("chat.stop"));
    await settle();
    expect(world.signedOutAt).toEqual(["session-a"]);
  });
});

describe("what is wiped, and whether it is known that the person is gone", () => {
  beforeEach(() => {
    world.deviceCache = async () => ({ owner: "a.device" });
    world.closes.length = 0;
  });

  it("isn't at a launch that finds no sign-in: a store that refuses the read gives none either", async () => {
    await launch(undefined);
    expect(world.closes).toEqual([{ wipe: true, isUnsure: true }]);
  });

  it("is when the person signs out, and before that returns", async () => {
    const { sessionOwner } = await launch(undefined);
    sessionOwner.signIn(A);
    await settle();
    // what is learned meanwhile wipes nothing
    sessionOwner.learned({ name: "Pip", character: "hedgehog", isHeld: true });
    await settle();
    world.closes.length = 0;
    sessionOwner.signOut();
    expect(world.closes).toEqual([{ wipe: true, isUnsure: false }]);
    // and a sign-out from the sign-in page is one too, when a launch had found no sign-in
    const again = await launch(undefined);
    world.closes.length = 0;
    again.sessionOwner.signOut();
    expect(world.closes).toEqual([{ wipe: true, isUnsure: false }]);
  });

  it("isn't when the app sends the person back to sign in", async () => {
    for (const sendBack of [(owner: { signOut(how: { again: boolean }): void }) => owner.signOut({ again: true }), () => world.sendBack?.()]) {
      const { sessionOwner } = await launch(A);
      world.closes.length = 0;
      sendBack(sessionOwner);
      await settle();
      expect(world.closes).toEqual([{ wipe: true, isUnsure: true }]);
    }
  });

  it("is for a device that was removed, and not for one that couldn't be asked", async () => {
    const answers = [
      { cache: async () => "removed", isUnsure: false },
      { cache: async () => undefined, isUnsure: true },
      { cache: () => Promise.reject(new Error("the store won't be read now")), isUnsure: true },
    ];
    for (const { cache, isUnsure } of answers) {
      world.deviceCache = cache;
      world.closes.length = 0;
      await launch(A);
      expect(world.closes).toEqual([{ wipe: true, isUnsure }]);
    }
  });
});

describe("this device found removed from the account", () => {
  beforeEach(() => {
    world.over = false;
    world.offline = false;
    world.isRemoved = false;
    world.presence.clear();
  });

  it("has its standing looked at again while the person is on the way in, as it is found and as they come back", async () => {
    const { sessionOwner } = await launch(A);
    world.lookAgain.mockClear();
    world.onRemoved?.();
    expect(world.lookAgain).toHaveBeenCalledTimes(1);
    for (const event of ["hidden", "away", "back", "front"]) for (const listener of world.presence) listener(event);
    expect(world.lookAgain).toHaveBeenCalledTimes(3);
    sessionOwner.signOut();
    for (const listener of world.presence) listener("front");
    expect(world.lookAgain).toHaveBeenCalledTimes(4);
  });

  it("is asked of the device itself, so its standing knows of the removal", async () => {
    await launch(A);
    for (const isRemoved of [true, false]) {
      world.isRemoved = isRemoved;
      expect(await world.standingSources?.isRemoved?.()).toBe(isRemoved);
    }
  });

  it("has its standing looked at again as the chat is given a token, which is the connection's return, and not as one is refused it", async () => {
    world.offline = true;
    await launch(A);
    const input = (world.chats.at(-1) as unknown as { input: { token: () => Promise<unknown> } }).input;
    world.lookAgain.mockClear();
    await expect(input.token()).rejects.toThrow("offline");
    expect(world.lookAgain).not.toHaveBeenCalled();
    world.offline = false;
    await input.token();
    expect(world.lookAgain).toHaveBeenCalledTimes(1);
    world.over = true;
    await input.token();
    expect(world.lookAgain).toHaveBeenCalledTimes(1);
  });

  it("tells the standing and the device list once it joined again with the words", async () => {
    await launch(A);
    world.joined.length = 0;
    world.onJoined?.();
    expect(world.joined).toEqual(["standing", "devices"]);
  });

  it("leaves an app that is open as it is: Settings tells of the removal there, and erases", async () => {
    await launch(A);
    world.lookAgain.mockClear();
    world.over = true;
    world.onRemoved?.();
    for (const listener of world.presence) listener("front");
    expect(world.lookAgain).not.toHaveBeenCalled();
  });
});

describe("account B gets nothing of A", () => {
  it("builds every core, token source and chat again, never calls A's tokens again, and takes no word from A's late results", async () => {
    const { sessionOwner, useSession } = await launch(A);
    const a = {
      chat: useSession.getState().chat,
      devices: useSession.getState().devices,
      vault: useSession.getState().vault,
      edgeToken: useSession.getState().edgeToken,
      source: world.tokenSources.at(-1),
      setters: world.standingSetters.filter((entry) => entry.user === "user-a").map((entry) => entry.set),
    };
    sessionOwner.signOut();
    const callsAtSignOut = a.source?.calls ?? 0;

    sessionOwner.signIn(B);
    await settle();
    const b = useSession.getState();
    expect(b.credential).toBe(B);
    expect(b.chat).toBeDefined();
    expect(b.chat).not.toBe(a.chat);
    expect(b.devices).not.toBe(a.devices);
    expect(b.vault).not.toBe(a.vault);
    expect(b.edgeToken).not.toBe(a.edgeToken);
    expect(world.chats).toHaveLength(2);
    // A's token source was last used by A's own chat, before the sign-out ended it
    expect(a.source?.calls).toBe(callsAtSignOut);
    expect(world.tokenSources.at(-1)?.credential).toBe(B);

    // a result of A's that lands late (a standing check, the cache) is dropped by the disposed run
    const publishedBefore = useSession.getState();
    for (const set of a.setters) set("off");
    await settle();
    expect(useSession.getState().standing).toBe(publishedBefore.standing);
    expect(useSession.getState().chat).toBe(b.chat);
    expect(world.chats).toHaveLength(2);
  });

  it("ends A's run for a sign-in over a live session as well, so B never sees A's cores", async () => {
    const { sessionOwner, useSession } = await launch(A);
    const cores = [...world.cores];
    const chatA = useSession.getState().chat;
    sessionOwner.signIn(B);
    for (const made of cores) expect(made.dispose, made.name).toHaveBeenCalledTimes(1);
    await settle();
    expect(useSession.getState().chat).not.toBe(chatA);
    expect(useSession.getState().credential).toBe(B);
  });
});

describe("what the person learns changes no account", () => {
  it("keeps the chat and the cores when the profile or the phone check is learned", async () => {
    const { sessionOwner, useSession } = await launch(A);
    const chat = useSession.getState().chat;
    const cores = world.cores.length;
    sessionOwner.learned({ name: "Pip", isHeld: false } as never);
    sessionOwner.phoneChecked("user-a");
    await settle();
    expect(useSession.getState().chat).toBe(chat);
    expect(world.cores).toHaveLength(cores);
    expect(world.chats[0]?.stop).not.toHaveBeenCalled();
  });
});

const PIN = { keyId: "k".repeat(43), identity: "i".repeat(43), origin: "https://sylo.example.com", fingerprint: "K7MPQ-9WX4J-3HDRT-ZB8EN" };

describe("a server of the person's own", () => {
  beforeEach(() => {
    world.offers = false;
    world.pin = undefined;
    world.proofFails = false;
    world.proves = true;
    world.forgetFails = false;
    world.anywayFails = false;
    world.eraseFails = false;
    world.forgetCode = "rotation_kept";
    world.stake = "new_words";
  });

  it("is never read in a build that doesn't offer it: the install starts at once, as before, with the build's endpoints", async () => {
    const { sessionOwner } = await launch(A);
    expect(world.log).not.toContain("pin.read");
    expect(world.endpointPins).toEqual([undefined]);
    expect(world.clientCodes).toEqual(["digits"]);
    expect(sessionOwner.server.get()).toBeUndefined();
    await expect(sessionOwner.chooseServer({ pin: PIN } as never)).rejects.toThrow();
  });

  it("builds a pinned install's endpoints from its pin, once the pin is read, and a sign-in client that takes letter codes alone", async () => {
    world.offers = true;
    world.pin = PIN;
    const { sessionOwner } = await launch(undefined);
    expect(world.endpointPins).toEqual([PIN]);
    expect(world.clientCodes).toEqual(["letters"]);
    expect(sessionOwner.server.get()).toBe(PIN);
  });

  it("is asked nothing of billing and handed no App Store transaction, whatever token its GET /billing would answer; Sylo's own backend is", async () => {
    // one that names no account, as an offer code or a purchase on the App Store's own page leaves it
    const transaction = fakeTransaction({ id: "7", productId: "im.sylo.app.plus.monthly" });
    const cloud = await launch(A);
    cloud.appStore.emit(transaction);
    await settle();
    expect(cloud.useSession.getState().billing).toBeDefined();
    expect(world.billingReads).toBe(1);
    expect(world.posted).toEqual([transaction.signed]);

    world.offers = true;
    world.pin = PIN;
    const pinned = await launch(A);
    pinned.appStore.emit(transaction);
    await settle();
    expect(pinned.useSession.getState().chat).toBeDefined();
    expect(world.posted).toEqual([]);
    expect(world.billingReads).toBe(0);
    expect(pinned.useSession.getState().billing).toBeUndefined();
  });

  it("chosen, writes the pin, then throws away the account's run and the install and builds both again on the server's store", async () => {
    world.offers = true;
    const { sessionOwner, useSession } = await launch(undefined);
    const readsBefore = world.readKept;
    world.log.length = 0;
    await sessionOwner.chooseServer({ pin: PIN } as never);
    await settle();
    expect(world.log.filter((line) => /^(pin|device|store)\./.test(line)).slice(0, 4)).toEqual(["pin.save", "device.close", "pin.adopt", "store.replace"]);
    // a sign-in an earlier build left under the server's name goes before the pin is there to find it
    const cleared = ["server.forgetCredential", "server.forgetPending", "pin.save"];
    expect(world.log.filter((line) => cleared.includes(line))).toEqual(cleared);
    expect(world.endpointPins).toEqual([undefined, PIN]);
    expect(world.clientCodes).toEqual(["digits", "letters"]);
    expect(sessionOwner.server.get()).toBe(PIN);
    expect(world.readKept).toBe(readsBefore + 1);
    expect(useSession.getState().loaded).toBe(true);
  });

  it("is not chosen where a sign-in under its name can't be cleared: no pin is written", async () => {
    world.offers = true;
    world.eraseFails = true;
    const { sessionOwner } = await launch(undefined);
    world.log.length = 0;
    await expect(sessionOwner.chooseServer({ pin: PIN } as never)).rejects.toThrow();
    expect(world.log).not.toContain("pin.save");
    expect(sessionOwner.server.get()).toBeUndefined();
  });

  it("takes a session only where it was made: one that comes after the person chose or left a server is ended there and signs nobody in", async () => {
    world.offers = true;
    const { sessionOwner, useSession } = await launch(undefined);
    const onCloud = useSession.getState().signIn;
    await sessionOwner.chooseServer({ pin: PIN } as never);
    await settle();
    world.signedOutAt.length = 0;
    world.log.length = 0;
    onCloud(A as never);
    // nor is it found in the cloud's store later, where the page may have kept it
    expect(world.log).toEqual(["forgetCredential"]);
    expect(useSession.getState().credential).toBeUndefined();
    expect(world.signedOutAt).toEqual([A.session]);
    // the server moving to another address keeps its sign-in, so a session made just before the move still counts
    const onServer = useSession.getState().signIn;
    await sessionOwner.changeServer({ pin: { ...PIN, origin: "https://203.0.113.5" } } as never);
    await settle();
    onServer(A as never);
    expect(useSession.getState().credential).toBe(A);
    sessionOwner.signOut();
    await sessionOwner.leaveServer();
    await settle();
    onServer(A as never);
    expect(useSession.getState().credential).toBeUndefined();
    expect(sessionOwner.server.get()).toBeUndefined();
  });

  it("replaces the store when a server is chosen or moves, and closes it when one is left", async () => {
    world.offers = true;
    const { sessionOwner } = await launch(undefined);
    world.log.length = 0;
    await sessionOwner.chooseServer({ pin: PIN } as never);
    await settle();
    await sessionOwner.leaveServer();
    await settle();
    expect(world.log.filter((line) => line.startsWith("store."))).toEqual(["store.replace", "store.leave"]);
  });

  it("is chosen only signed out, and only once", async () => {
    world.offers = true;
    const { sessionOwner } = await launch(A);
    await expect(sessionOwner.chooseServer({ pin: PIN } as never)).rejects.toThrow();
    expect(world.log).not.toContain("pin.save");
  });

  it("changes address only with the same key, keeping the namespace", async () => {
    world.offers = true;
    world.pin = PIN;
    const { sessionOwner } = await launch(A);
    await expect(sessionOwner.changeServer({ pin: { ...PIN, keyId: "z".repeat(43) } } as never)).rejects.toThrow();
    world.log.length = 0;
    await sessionOwner.changeServer({ pin: { ...PIN, origin: "https://203.0.113.5" } } as never);
    await settle();
    expect(world.log.filter((line) => line.startsWith("pin.") || line.startsWith("device."))).toEqual(["pin.save", "device.close", "pin.adopt"]);
    expect(world.endpointPins.at(-1)).toEqual({ ...PIN, origin: "https://203.0.113.5" });
  });

  it("left signed out, erases its devices, then its namespace, the notice keys and the host's session copy, and the pin last", async () => {
    world.offers = true;
    world.pin = PIN;
    const { sessionOwner } = await launch(undefined);
    world.log.length = 0;
    await sessionOwner.leaveServer();
    await settle();
    const order = ["device.forgetHere", "namespace.erase", "noticeKeys.wipe", "host.release", "left.save", "pin.forget", "device.close", "pin.adopt none"];
    expect(world.log.filter((line) => order.includes(line))).toEqual(order);
    expect(world.endpointPins.at(-1)).toBeUndefined();
    expect(sessionOwner.server.get()).toBeUndefined();
  });

  it("opens a pinned install's socket only right after a proof, never on a token held from before", async () => {
    world.offers = true;
    world.pin = PIN;
    await launch(A);
    const input = (world.chats.at(-1) as { input?: { token: () => Promise<unknown>; heldToken: unknown } } | undefined)?.input;
    expect(input?.heldToken).toBeUndefined();
    world.log.length = 0;
    await input?.token();
    expect(world.log).toEqual(["edge.token", "gate.prove"]);
    // a proof that doesn't pass gives no token, so no socket is opened with one
    world.proofFails = true;
    await expect(input?.token()).rejects.toThrow();
  });

  it("gives the chat each socket's own proof: the device opened, then the proof, which alone says whether that socket is proven", async () => {
    world.offers = true;
    world.pin = PIN;
    await launch(A);
    const input = (world.chats.at(-1) as { input?: { server?: { origin: string; socket: () => Promise<unknown> } } } | undefined)?.input;
    expect(input?.server?.origin).toBe(PIN.origin);
    world.log.length = 0;
    expect(await input?.server?.socket()).toMatchObject({ proves: true });
    expect(world.log).toEqual(["edge.token", "device.account", "gate.prove"]);
    world.proves = false;
    expect(await input?.server?.socket()).toMatchObject({ proves: false });
    world.proofFails = true;
    await expect(input?.server?.socket()).rejects.toThrow();
  });

  it("keeps the held token and the plain token for an install with no pin", async () => {
    await launch(A);
    const input = (world.chats.at(-1) as { input?: { token: () => Promise<unknown>; heldToken: unknown; server?: unknown } } | undefined)?.input;
    expect(input?.server).toBeUndefined();
    expect(input?.heldToken).toBeTypeOf("function");
    world.log.length = 0;
    await input?.token();
    expect(world.log).not.toContain("gate.prove");
  });

  it("stops a leave whose devices can't all be erased: nothing else is erased and the pin stays, so the leave is offered again", async () => {
    world.offers = true;
    world.pin = PIN;
    world.forgetFails = true;
    const { sessionOwner } = await launch(undefined);
    world.log.length = 0;
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    expect(world.log.filter((line) => /^(namespace|noticeKeys|host|left|pin)\./.test(line))).toEqual([]);
    expect(sessionOwner.server.get()).toBe(PIN);
  });

  it("is left anyway only after a leave stopped at its devices on this run: before that, nothing is erased", async () => {
    world.offers = true;
    world.pin = PIN;
    const { sessionOwner } = await launch(undefined);
    expect(sessionOwner.leaveStopped()).toBeUndefined();
    world.log.length = 0;
    await expect(sessionOwner.leaveServerAnyway()).rejects.toThrow();
    expect(world.log.filter((line) => /^(device|namespace|noticeKeys|host|left|pin)\./.test(line))).toEqual([]);
    expect(sessionOwner.server.get()).toBe(PIN);
  });

  it("left anyway after a stopped leave: every device with its keys, then the namespace and the rest, the pin last", async () => {
    world.offers = true;
    world.pin = PIN;
    world.forgetFails = true;
    const { sessionOwner } = await launch(undefined);
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    expect(sessionOwner.leaveStopped()).toEqual({ code: "rotation_kept", stops: 1, anyway: true, stake: "new_words" });
    world.log.length = 0;
    await sessionOwner.leaveServerAnyway();
    await settle();
    const order = [
      "device.forgetHereAnyway",
      "namespace.erase",
      "noticeKeys.wipe",
      "host.release",
      "left.save",
      "pin.forget",
      "device.close",
      "pin.adopt none",
    ];
    expect(world.log.filter((line) => order.includes(line))).toEqual(order);
    expect(world.log).not.toContain("device.forgetHere");
    expect(sessionOwner.server.get()).toBeUndefined();
    // the stop was this run's, and the install built again forgets it
    expect(sessionOwner.leaveStopped()).toBeUndefined();
  });

  it("left anyway stops where its devices or the namespace can't be erased: the pin stays, so a leave is offered again", async () => {
    world.offers = true;
    world.pin = PIN;
    world.forgetFails = true;
    const { sessionOwner } = await launch(undefined);
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    world.anywayFails = true;
    world.log.length = 0;
    await expect(sessionOwner.leaveServerAnyway()).rejects.toThrow();
    expect(world.log.filter((line) => /^(namespace|noticeKeys|host|left|pin)\./.test(line))).toEqual([]);
    world.anywayFails = false;
    world.eraseFails = true;
    world.log.length = 0;
    await expect(sessionOwner.leaveServerAnyway()).rejects.toThrow();
    expect(world.log.filter((line) => /^(noticeKeys|host|left|pin)\./.test(line))).toEqual([]);
    expect(sessionOwner.server.get()).toBe(PIN);
  });

  it("offers leaving anyway for a stop that may pass only once a second leave in a row stopped too", async () => {
    world.offers = true;
    world.pin = PIN;
    world.forgetFails = true;
    world.forgetCode = "failed";
    world.stake = "none";
    const { sessionOwner } = await launch(undefined);
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    expect(sessionOwner.leaveStopped()).toEqual({ code: "failed", stops: 1, anyway: false, stake: "none" });
    world.log.length = 0;
    await expect(sessionOwner.leaveServerAnyway()).rejects.toThrow();
    expect(world.log).not.toContain("device.forgetHereAnyway");
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    expect(sessionOwner.leaveStopped()).toEqual({ code: "failed", stops: 2, anyway: true, stake: "none" });
    world.forgetCode = "rotation_kept";
    world.log.length = 0;
    await sessionOwner.leaveServerAnyway();
    expect(world.log).toContain("device.forgetHereAnyway");
  });

  it("reads what a kept rotation puts at stake at every stop: an earlier device failing twice doesn't hide a later one's rotation", async () => {
    world.offers = true;
    world.pin = PIN;
    world.forgetFails = true;
    world.forgetCode = "failed";
    world.stake = "new_words";
    const { sessionOwner } = await launch(undefined);
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    expect(sessionOwner.leaveStopped()).toEqual({ code: "failed", stops: 2, anyway: true, stake: "new_words" });
  });

  it("takes a stake that can't be read for the worst, never for none", async () => {
    world.offers = true;
    world.pin = PIN;
    world.forgetFails = true;
    world.stake = "throws";
    const { sessionOwner } = await launch(undefined);
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    expect(sessionOwner.leaveStopped()?.stake).toBe("unknown");
  });

  it("notes what a kept rotation puts at stake, as the device reads it, and the worst where it can't be read", async () => {
    world.offers = true;
    world.pin = PIN;
    world.forgetFails = true;
    world.stake = "typed";
    const { sessionOwner } = await launch(undefined);
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    expect(sessionOwner.leaveStopped()?.stake).toBe("typed");
  });

  it("is left anyway only signed out, as a leave is", async () => {
    world.offers = true;
    world.pin = PIN;
    world.forgetFails = true;
    const { sessionOwner } = await launch(A);
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    expect(sessionOwner.leaveStopped()).toBeUndefined();
    await expect(sessionOwner.leaveServerAnyway()).rejects.toThrow();
    expect(world.log).not.toContain("device.forgetHereAnyway");
  });

  it("forgets a stopped leave with a new run: a restart offers no leaving anyway until a leave stops again", async () => {
    world.offers = true;
    world.pin = PIN;
    world.forgetFails = true;
    const first = await launch(undefined);
    await expect(first.sessionOwner.leaveServer()).rejects.toThrow();
    expect(first.sessionOwner.leaveStopped()).toMatchObject({ code: "rotation_kept", anyway: true });
    const again = await launch(undefined);
    expect(again.sessionOwner.leaveStopped()).toBeUndefined();
    await expect(again.sessionOwner.leaveServerAnyway()).rejects.toThrow();
  });

  it("keeps a newer word only from the pinned server's own key", async () => {
    world.offers = true;
    world.pin = PIN;
    await launch(A);
    world.log.length = 0;
    world.gateDeps?.onNewer?.({ ...PIN, keyId: "z".repeat(43), release: "2027.1.0" });
    await settle();
    expect(world.log).not.toContain("pin.save");
    world.gateDeps?.onNewer?.({ ...PIN, release: "2027.1.0" });
    await settle();
    expect(world.log).toContain("pin.save");
  });

  it("tells the notifications core of the pin: a pinned install registers no push token and asks no permission", async () => {
    world.offers = true;
    world.pin = PIN;
    await launch(A);
    expect(world.pushPinned.at(-1)).toBe(true);
    world.offers = false;
    world.pin = undefined;
    await launch(A);
    expect(world.pushPinned.at(-1)).toBe(false);
  });

  it("is left only signed out", async () => {
    world.offers = true;
    world.pin = PIN;
    const { sessionOwner } = await launch(A);
    await expect(sessionOwner.leaveServer()).rejects.toThrow();
    expect(world.log).not.toContain("namespace.erase");
  });
});
