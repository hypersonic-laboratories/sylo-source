// The session owner (./owner.ts) as the app runs it, with everything it builds mocked to a stand-in that records what happened to it: what a root
// layout that mounts again does to the session (nothing), and what ending an account does before the next one exists. The hooks, the host and the owner's
// own logic are real; each core and link is a stand-in, as the cores' own tests hold what they do.
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  log: [] as string[],
  kept: undefined as unknown,
  readKept: 0,
  tokenSources: [] as { credential: unknown; calls: number }[],
  chats: [] as { id: number; stop: ReturnType<typeof vi.fn<() => void>>; start: ReturnType<typeof vi.fn<() => void>> }[],
  cores: [] as { name: string; dispose: ReturnType<typeof vi.fn<() => void>> }[],
  standingSetters: [] as { user: string | undefined; set: (known: string) => void }[],
  signedOutAt: [] as string[],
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
  endpointsFor: () => ({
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
      edgeToken: () => (source.calls += 1),
      renewAhead: () => (source.calls += 1),
    };
    world.tokenSources.push(source);
    return source;
  },
  edgeTokens: (_credential: unknown, sessions: { edgeToken: () => unknown } | undefined) =>
    sessions === undefined ? undefined : async () => sessions.edgeToken(),
  heldEdgeToken: (_credential: unknown, sessions: unknown) => (sessions === undefined ? undefined : () => undefined),
  saveCredential: async () => undefined,
  forgetCredential: async () => {
    world.log.push("forgetCredential");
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
    signOut(session: string) {
      world.signedOutAt.push(session);
    }
  },
}));
vi.mock("@/core/auth/sign-in-again", () => ({ enrollOrSignInAgain: () => () => undefined }));
vi.mock("@/core/device/this-device", () => ({
  thisDevice: () =>
    withGhosts({ identity: async () => undefined, cache: async () => undefined, sealedView: undefined, lock: undefined, remote: undefined, people: undefined }),
}));
vi.mock("@/core/auth/use-phone-step", () => ({ phoneStep: () => ({ gate: "none", check: undefined, verified: async () => "ok" }) }));
vi.mock("@/core/recovery/standing", () => ({
  standingOf: (h: import("./host").Hooks, { user }: { user: string | undefined }) => {
    const [known, setKnown] = h.state<string | undefined>(undefined);
    h.effect(() => {
      world.standingSetters.push({ user, set: setKnown });
      if (user !== undefined) setKnown("on");
    }, [user]);
    return { standing: user === undefined ? "unknown" : (known ?? "checking"), joined: () => undefined };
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
      void input?.token?.();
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
  devicesCore: (h: import("./host").Hooks, input: { sessions: unknown }) => {
    const made = h.memo(() => (input.sessions === undefined ? undefined : core("devices")), [input.sessions]);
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
  notificationsCore: (h: import("./host").Hooks, input: { isSignedIn: boolean }) =>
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
vi.mock("@/core/deletion/deleted-notice", () => ({ takeDeletedNotice: async () => false }));
vi.mock("@/core/companion/storage-notice", () => ({ takeStorageNotice: async () => false }));
vi.mock("@/core/companion/web-login", () => ({ thisPageLogin: () => "device" }));
vi.mock("@/release", () => ({ RELEASE: {}, STORE_BUILD: false }));
vi.mock("@/nav/desktop", () => ({ DESKTOP: false, onNotificationClick: () => () => undefined }));
vi.mock("@/core/diagnostics/app-log", () => ({ appLog: { record: () => undefined, clear: () => undefined } }));

vi.mock("@/auth/endSession", () => ghost.module());
vi.mock("@/boot/keep/app", () => ghost.module());
vi.mock("@/core/app-presence-platform", () => ghost.module());
vi.mock("@/core/auth/account-facts", () => ghost.module());
vi.mock("@/core/auth/pending-sign-in", () => ghost.module());
vi.mock("@/core/auth/phone-step", () => ghost.module());
vi.mock("@/core/billing/billing-api", () => ghost.module());
vi.mock("@/core/billing/billing-client", () => ghost.module());
vi.mock("@/core/browser/sealed", () => ghost.module());
vi.mock("@/core/cache/cache", () => ghost.module());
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
vi.mock("@/core/notifications/push-module", () => ghost.module());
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
vi.mock("@/state/onboarding", () => ghost.module());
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
  const { sessionOwner } = await import("./owner.ts");
  const { useSession } = await import("./session.ts");
  sessionOwner.start();
  await settle();
  return { sessionOwner, useSession };
}

/** Lets the kept read, the cache's opening and every run the host scheduled end. */
async function settle() {
  for (let tick = 0; tick < 12; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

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
