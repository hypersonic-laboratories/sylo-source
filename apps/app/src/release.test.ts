// Computer use is in a build only for the environments a Mac may be linked in: local, staging and production. Any other build has none.
// Approvals are in every build, on real approvals.
import { afterEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../test-support/file-path";

// device storage that outlives a module reset, as a phone's does between launches (the update that has no marker reads what the launch before kept)
const disk = vi.hoisted(() => new Map<string, string | boolean>());
vi.mock("react-native-mmkv", () => ({
  createMMKV: () => ({
    getString: (key: string) => (typeof disk.get(key) === "string" ? disk.get(key) : undefined),
    getBoolean: (key: string) => (typeof disk.get(key) === "boolean" ? disk.get(key) : undefined),
    set: (key: string, value: string | boolean) => disk.set(key, value),
  }),
}));

async function computerUse(env: string | undefined): Promise<boolean> {
  vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
  vi.resetModules();
  return (await import("./release")).RELEASE.computerUse;
}

afterEach(() => {
  vi.unstubAllEnvs();
  disk.clear();
});

describe("RELEASE.computerUse", () => {
  it("is on in local and staging builds", async () => {
    expect(await computerUse(undefined)).toBe(true);
    expect(await computerUse("")).toBe(true);
    expect(await computerUse("local")).toBe(true);
    expect(await computerUse("staging")).toBe(true);
  });

  it("is on in a production build, as in staging's", async () => {
    expect(await computerUse("production")).toBe(true);
  });

  it("is off in a build for any environment it doesn't know", async () => {
    expect(await computerUse("preview")).toBe(false);
    expect(await computerUse("Staging")).toBe(false);
    expect(await computerUse("staging ")).toBe(false);
    expect(await computerUse("Production")).toBe(false);
    expect(await computerUse("production ")).toBe(false);
  });
});

async function yourMac(env: string | undefined): Promise<boolean> {
  vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
  vi.resetModules();
  return (await import("./release")).RELEASE.yourMac;
}

describe("RELEASE.yourMac", () => {
  it("is on in local and staging builds", async () => {
    expect(await yourMac(undefined)).toBe(true);
    expect(await yourMac("local")).toBe(true);
    expect(await yourMac("staging")).toBe(true);
  });

  it("is on in a production build, as in staging's", async () => {
    expect(await yourMac("production")).toBe(true);
  });

  it("is off in a build for any environment it doesn't know", async () => {
    expect(await yourMac("preview")).toBe(false);
    expect(await yourMac("Staging")).toBe(false);
    expect(await yourMac("Production")).toBe(false);
  });
});

async function release() {
  vi.resetModules();
  return (await import("./release")).RELEASE;
}

describe("RELEASE and approvals", () => {
  it("has the approval card", async () => {
    const all = await release();
    expect(all.chat.approvals).toBe(true);
    // Customize is the one place for the name and the look; making your own face waits for the making
    expect(all.yourSylo.ownAvatar).toBe(false);
    expect(all.yourSylo.customize).toBe(true);
  });
});

describe("RELEASE.mepedia.keeping", () => {
  it("is on in every build: the page is the one place a setting your Sylo can't read is set again, and Mepedia and Import send people to it", async () => {
    for (const env of [undefined, "local", "staging", "production"]) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.resetModules();
      expect((await import("./release")).RELEASE.mepedia.keeping, env ?? "unset").toBe(true);
    }
  });
});

describe("RELEASE.yourSylo.stickers", () => {
  async function stickers(dev: boolean): Promise<boolean> {
    vi.stubGlobal("__DEV__", dev);
    vi.resetModules();
    try {
      return (await import("./release")).RELEASE.yourSylo.stickers;
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it("is on in every build now that the book is live: the section itself waits for the book to arrive (features/sylo/Segments)", async () => {
    expect(await stickers(false)).toBe(true);
    expect(await stickers(true)).toBe(true);
  });
});

describe("RELEASE.tabs", () => {
  it("has Chat, Feed, Ideas, Tasks and Mepedia in the bar, and keeps Today's code and Library out of it", async () => {
    const all = await release();
    expect(all.tabs).toMatchObject({ chat: true, feed: true, ideas: true, today: false, things: true, library: false, mepedia: true });
  });
});

describe("RELEASE.libraryRoute", () => {
  it("opens the Library's pages without a tab for it: the iOS bar holds five", async () => {
    const all = await release();
    expect(all.tabs.library).toBe(false);
    expect(all.libraryRoute).toBe(true);
  });
});

async function hub(env: string | undefined, store?: string): Promise<boolean> {
  vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
  vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
  vi.resetModules();
  return (await import("./release")).RELEASE.hub;
}

async function lockOut(env: string | undefined, store?: string): Promise<boolean> {
  vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
  vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
  vi.resetModules();
  return (await import("./release")).RELEASE.lockOut;
}

describe("RELEASE.lockOut", () => {
  it("is on in staging and local builds, where a rotation is tried before any real phone has run one", async () => {
    expect(await lockOut("staging")).toBe(true);
    expect(await lockOut("local")).toBe(true);
  });

  it("is off in production and in a build that names no environment, and a store build is no different", async () => {
    expect(await lockOut("production")).toBe(false);
    expect(await lockOut(undefined)).toBe(false);
    expect(await lockOut("staging", "1")).toBe(true);
    expect(await lockOut("local", "1")).toBe(true);
  });
});

describe("RELEASE.lockOutAtHome", () => {
  it("is on exactly where lockOut is: in staging and local builds, and off in production and a build that names no environment", async () => {
    for (const env of ["staging", "local", "production", undefined]) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", undefined);
      vi.resetModules();
      const { RELEASE } = await import("./release");
      expect(RELEASE.lockOutAtHome).toBe(RELEASE.lockOut);
      expect(RELEASE.lockOutAtHome).toBe(env === "staging" || env === "local");
    }
  });
});

describe("RELEASE.peers", () => {
  it("is on exactly where lockOut is: a rotation is what makes the keys it publishes safe to hand out", async () => {
    for (const env of ["staging", "local", "production", undefined]) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", undefined);
      vi.resetModules();
      const { RELEASE } = await import("./release");
      expect(RELEASE.peers).toBe(RELEASE.lockOut);
    }
  });

  it("is on in a staging build, a store build of it included", async () => {
    const peers = async (env: string, store?: string): Promise<boolean> => {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
      vi.resetModules();
      return (await import("./release")).RELEASE.peers;
    };
    expect(await peers("staging")).toBe(true);
    expect(await peers("staging", "1")).toBe(true);
  });
});

describe("RELEASE.talkKeys", () => {
  it("is on exactly where peers is, whose line a talk card needs, and never in production", async () => {
    for (const env of ["staging", "local", "production", undefined]) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", undefined);
      vi.resetModules();
      const { RELEASE } = await import("./release");
      expect(RELEASE.talkKeys).toBe(RELEASE.peers);
      expect(RELEASE.talkKeys).toBe(env === "staging" || env === "local");
    }
  });
});

describe("RELEASE.chats", () => {
  it("is on exactly where talkKeys is: staging and local builds, never production or a build that names no environment", async () => {
    for (const env of ["staging", "local", "production", undefined]) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", undefined);
      vi.resetModules();
      const { RELEASE } = await import("./release");
      expect(RELEASE.chats).toBe(RELEASE.talkKeys);
      expect(RELEASE.chats).toBe(env === "staging" || env === "local");
    }
  });

  it("is on in a staging store build, which is what the team's phones run", async () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", "1");
    vi.stubEnv("EXPO_PUBLIC_SYLO_BUILD_PROFILE", "testflight");
    vi.resetModules();
    expect((await import("./release")).RELEASE.chats).toBe(true);
  });

  it("is off in a build for store review, and in an update published for the review channel, both of which name that profile", async () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", "1");
    vi.stubEnv("EXPO_PUBLIC_SYLO_BUILD_PROFILE", "review");
    vi.resetModules();
    expect((await import("./release")).RELEASE.chats).toBe(false);
  });

  it("is off in an update that names no profile on an install whose own bundle was a review build's", async () => {
    disk.set("sylo.build-profile", JSON.stringify({ build: "41", profile: "review" }));
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
    vi.stubEnv("EXPO_PUBLIC_SYLO_BUILD_PROFILE", undefined);
    vi.resetModules();
    expect((await import("./release")).RELEASE.chats).toBe(false);
    disk.set("sylo.build-profile", JSON.stringify({ build: "41", profile: "testflight" }));
    vi.resetModules();
    expect((await import("./release")).RELEASE.chats).toBe(true);
  });

  it("is named in every update the ship script publishes for the review channel", async () => {
    // the app's tests have no Node types: the one call this makes, typed here (as samples-not-shipped.guard.test.ts does)
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const { readFileSync } = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
    const ship = readFileSync(filePathOf(new URL("../scripts/eas-ship.sh", import.meta.url)), "utf8");
    expect(ship).toMatch(/if \[\[ \$\{profile\} == review \]\]; then export EXPO_PUBLIC_SYLO_BUILD_PROFILE=review; fi/);
  });
});

describe("RELEASE.chatsDesktop", () => {
  const chatsDesktop = async (env: string | undefined, asked?: string, profile?: string): Promise<{ chats: boolean; chatsDesktop: boolean }> => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", undefined);
    vi.stubEnv("EXPO_PUBLIC_SYLO_CHATS_DESKTOP", asked);
    vi.stubEnv("EXPO_PUBLIC_SYLO_BUILD_PROFILE", profile);
    vi.resetModules();
    const { RELEASE } = await import("./release");
    return { chats: RELEASE.chats, chatsDesktop: RELEASE.chatsDesktop };
  };

  it("is on in a staging build, and off in production's, a preview's and one that names no environment, and in a local one that doesn't ask", async () => {
    expect(await chatsDesktop("staging")).toEqual({ chats: true, chatsDesktop: true });
    for (const env of ["local", "production", "preview", "", undefined]) {
      expect((await chatsDesktop(env)).chatsDesktop, String(env)).toBe(false);
    }
  });

  it("is on in a local build only where it asks, and never where chats are off, whatever a build asks", async () => {
    expect(await chatsDesktop("local", "on")).toEqual({ chats: true, chatsDesktop: true });
    expect(await chatsDesktop("staging", "on")).toEqual({ chats: true, chatsDesktop: true });
    for (const env of ["production", "preview", "", undefined]) {
      expect((await chatsDesktop(env, "on")).chatsDesktop, String(env)).toBe(false);
    }
    for (const asked of ["1", "true", "ON", ""]) {
      expect((await chatsDesktop("local", asked)).chatsDesktop, asked).toBe(false);
    }
    // a build for store review has no chats, so none here either, staging's environment though it takes
    expect(await chatsDesktop("local", "on", "review")).toEqual({ chats: false, chatsDesktop: false });
    expect(await chatsDesktop("staging", undefined, "review")).toEqual({ chats: false, chatsDesktop: false });
  });

  it("asks for both switches, whatever a build asks", async () => {
    const { chatsDesktopOn } = await import("./release");
    expect(chatsDesktopOn(true, "local", "on")).toBe(true);
    expect(chatsDesktopOn(false, "local", "on")).toBe(false);
    expect(chatsDesktopOn(true, "staging", undefined)).toBe(true);
    expect(chatsDesktopOn(false, "staging", undefined)).toBe(false);
    expect(chatsDesktopOn(true, "production", "on")).toBe(false);
    expect(chatsDesktopOn(true, "local", undefined)).toBe(false);
  });
});

describe("chatsDesktopHolds, the Mac's version beside RELEASE.chatsDesktop", () => {
  const mac = { mac: true, macos: 26, hardware: true, channel: true } as const;

  it("lets a Mac have chats in the window only from macOS 26, where the programs its host runs can't take a picture of the screen (rule 104 (vii))", async () => {
    const { chatsDesktopHolds, CHATS_DESKTOP_MIN_MACOS } = await import("./release");
    expect(CHATS_DESKTOP_MIN_MACOS).toBe(26);
    for (const macos of [26, 27, 30]) {
      expect(chatsDesktopHolds({ ...mac, macos }), String(macos)).toBe(true);
    }
    // macOS 14 and 15 are not measured, and neither is anything older (which the app doesn't run on), nor a version the app couldn't read (0)
    for (const macos of [15, 14, 13, 11, 10, 0]) {
      expect(chatsDesktopHolds({ ...mac, macos }), String(macos)).toBe(false);
    }
    // keys in software and a build of no channel change nothing here: those are the store's and the home's questions, not the screen's
    expect(chatsDesktopHolds({ ...mac, hardware: false, channel: false })).toBe(true);
    expect(chatsDesktopHolds({ ...mac, macos: 15, hardware: true })).toBe(false);
  });

  it("reads the 16 that macOS 26 tells a program built with an older SDK as 26, since no macOS 16 to 25 was released", async () => {
    const { chatsDesktopHolds } = await import("./release");
    expect(chatsDesktopHolds({ ...mac, macos: 16 })).toBe(true);
  });

  it("asks nothing of Windows' or Linux's version, whose hosts run no program, and never holds without the app's facts", async () => {
    const { chatsDesktopHolds } = await import("./release");
    const { readHostFacts } = await import("./core/desktop/home-facts");
    // as the app's facts read on a PC and on Linux
    expect(chatsDesktopHolds(readHostFacts({ mac: false, windows: 22_000, hardware: true, channel: true }))).toBe(true);
    expect(chatsDesktopHolds(readHostFacts({ mac: false, windows: 19_045, hardware: false, channel: false }))).toBe(true);
    expect(chatsDesktopHolds(readHostFacts({ mac: false }))).toBe(true);
    // no facts at all (no app, or an answer that doesn't read): never
    expect(chatsDesktopHolds(undefined)).toBe(false);
    expect(chatsDesktopHolds(readHostFacts({ mac: true, macos: "26" }))).toBe(false);
  });

  it("is the session's gate on the window's chats, beside the build's switch, which is off in production's build (so nothing asks the app there)", async () => {
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const { readFileSync } = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
    const owner = readFileSync(filePathOf(new URL("./session/owner.ts", import.meta.url)), "utf8");
    expect(owner).toContain("desktop: RELEASE.chatsDesktop && WINDOW_HOLDS_CHATS,");
    expect(owner).toMatch(
      /const WINDOW_HOLDS_CHATS: boolean = DESKTOP && RELEASE\.chatsDesktop && chatsDesktopHolds\(askHostFacts\(windowNative\(\)\?\.door\)\);/,
    );
    for (const env of ["production", "local", "preview", "", undefined]) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.stubEnv("EXPO_PUBLIC_SYLO_CHATS_DESKTOP", undefined);
      vi.stubEnv("EXPO_PUBLIC_SYLO_BUILD_PROFILE", undefined);
      vi.resetModules();
      const { RELEASE } = await import("./release");
      expect(RELEASE.chatsDesktop, String(env)).toBe(false);
    }
  });
});

describe("RELEASE.chatsWeb", () => {
  const chatsWeb = async (env: string | undefined, asked?: string, profile?: string): Promise<{ chats: boolean; chatsWeb: boolean }> => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", undefined);
    vi.stubEnv("EXPO_PUBLIC_SYLO_CHATS_WEB", asked);
    vi.stubEnv("EXPO_PUBLIC_SYLO_BUILD_PROFILE", profile);
    vi.resetModules();
    const { RELEASE } = await import("./release");
    return { chats: RELEASE.chats, chatsWeb: RELEASE.chatsWeb };
  };

  it("is on in a staging build, and off in production's, a preview's and one that names no environment, and in a local one that doesn't ask", async () => {
    expect(await chatsWeb("staging")).toEqual({ chats: true, chatsWeb: true });
    for (const env of ["local", "production", "preview", "", undefined]) {
      expect((await chatsWeb(env)).chatsWeb, String(env)).toBe(false);
    }
  });

  it("is on in a local build only where it asks, and never where chats are off: production can't turn it on", async () => {
    expect(await chatsWeb("local", "on")).toEqual({ chats: true, chatsWeb: true });
    for (const env of ["production", "preview", "", undefined]) {
      expect((await chatsWeb(env, "on")).chatsWeb, String(env)).toBe(false);
    }
    for (const asked of ["1", "true", "ON", "", "yes"]) {
      expect((await chatsWeb("local", asked)).chatsWeb, asked).toBe(false);
    }
    // the desktop's switch is another one
    vi.stubEnv("EXPO_PUBLIC_SYLO_CHATS_DESKTOP", "on");
    expect((await chatsWeb("local")).chatsWeb).toBe(false);
    vi.stubEnv("EXPO_PUBLIC_SYLO_CHATS_DESKTOP", undefined);
    // a build for store review has no chats, so none here either, staging's environment though it takes
    expect(await chatsWeb("local", "on", "review")).toEqual({ chats: false, chatsWeb: false });
    expect(await chatsWeb("staging", undefined, "review")).toEqual({ chats: false, chatsWeb: false });
  });

  it("asks for both switches, whatever a build asks", async () => {
    const { chatsWebOn } = await import("./release");
    expect(chatsWebOn(true, "local", "on")).toBe(true);
    expect(chatsWebOn(false, "local", "on")).toBe(false);
    expect(chatsWebOn(true, "staging", undefined)).toBe(true);
    expect(chatsWebOn(false, "staging", undefined)).toBe(false);
    expect(chatsWebOn(true, "production", "on")).toBe(false);
    expect(chatsWebOn(true, "local", undefined)).toBe(false);
  });
});

describe("RELEASE.hub", () => {
  it("is on in the builds that carry a Hub seed, internal staging and local included", async () => {
    expect(await hub("staging")).toBe(true);
    expect(await hub("local")).toBe(true);
  });

  it("is on in production, which carries its own seed, and off in a build that names no environment", async () => {
    expect(await hub("production")).toBe(true);
    expect(await hub(undefined)).toBe(false);
  });

  it("is the same in a store build, which the store profiles give staging's environment", async () => {
    expect(await hub("staging", "1")).toBe(true);
    expect(await hub("local", "1")).toBe(true);
    expect(await hub("production", "1")).toBe(true);
  });
});

async function inBuild(store: string | undefined) {
  vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
  vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
  vi.resetModules();
  return (await import("./release")).RELEASE;
}

// A store build differs from every other in two platform rules only: what Plan & Sparks sells and lists (`store`), and on Android no photo roll.
describe("RELEASE in a store build (EXPO_PUBLIC_SYLO_STORE=1)", () => {
  it("says it is a store build, with staging's web link, and nothing else changes", async () => {
    const r = await inBuild("1");
    expect(r.store).toEqual({ build: true, webLink: true });
    expect(r.hub).toBe(true);
    expect(r.calls).toBe("soon");
  });

  it("keeps everything else the staging build has", async () => {
    const store = await inBuild("1");
    const plain = await inBuild(undefined);
    const { store: _store, ...rest } = store;
    const { store: _s, ...plainRest } = plain;
    expect(rest).toEqual(plainRest);
  });

  it("is no store build where it is not for a store", async () => {
    expect((await inBuild(undefined)).store).toEqual({ build: false, webLink: true });
  });

  it("hides Messaging channels in every build", async () => {
    expect((await inBuild("1")).settings.messaging).toBe(false);
    expect((await inBuild(undefined)).settings.messaging).toBe(false);
  });
});

describe("RELEASE in an update to a store build", () => {
  it("stays a store build when the update carries no marker, after a launch of the build's own bundle that had it", async () => {
    const first = await inBuild("1");
    expect(first.store).toEqual({ build: true, webLink: true });
    // an over-the-air update: the same install, a bundle with no marker
    const update = await inBuild(undefined);
    expect(update.store).toEqual({ build: true, webLink: true });
  });

  it("does not turn a build that never had the marker into a store build", async () => {
    await inBuild(undefined);
    expect((await inBuild(undefined)).store).toEqual({ build: false, webLink: true });
  });
});

// What production's store builds show of billing, whatever the backend and the storefront answer: on Android no list of plans and nothing to buy, and on
// neither phone the creator-code row or a way to the web billing.
describe("Plan & Sparks in production's store builds", () => {
  const PLANS = ["free", "plus", "pro", "max"] as const;
  const SUBSCRIPTIONS = [
    null,
    { status: "active", periodEnd: 1, cancelAtPeriodEnd: false, source: "stripe", renewsAs: null, alsoLive: null },
    { status: "active", periodEnd: 1, cancelAtPeriodEnd: false, source: "apple", renewsAs: null, alsoLive: null },
    { status: "past_due", periodEnd: 1, cancelAtPeriodEnd: true, source: "stripe", renewsAs: null, alsoLive: "apple" },
  ] as const;
  const SOURCES = [
    { web: true, apple: true },
    { web: true, apple: false },
    { web: false, apple: true },
  ] as const;

  async function surfaces(os: "ios" | "android", env = "production") {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", "1");
    vi.resetModules();
    const { RELEASE } = await import("./release");
    const { planSurface } = await import("./core/billing/plan-surface");
    const offers = { plus_month: { amount: 1999, currency: "usd" }, pro_month: { amount: 9999, currency: "usd" } };
    const products = [
      { id: "im.sylo.app.plus.monthly", tier: "plus", name: "Plus", price: "$22.99", period: { unit: "month", count: 1 } },
      { id: "im.sylo.app.pro.monthly", tier: "pro", name: "Pro", price: "$114.99", period: { unit: "month", count: 1 } },
    ] as const;
    const billings = [
      { kind: "closed" as const },
      ...PLANS.flatMap((plan) =>
        SUBSCRIPTIONS.flatMap((subscription) =>
          SOURCES.map((sources) => ({
            kind: "open" as const,
            state: { open: true as const, plan, offers, subscription, code: { code: "JANE", applies: true }, sources, apple: null },
          })),
        ),
      ),
    ];
    return billings.flatMap((billing) =>
      (["nothing", "own", "taken", "unknown"] as const).flatMap((held) =>
        ["USA", "FRA", undefined].map((storefront) =>
          planSurface({
            os,
            store: RELEASE.store,
            billing,
            unread: false,
            tier: undefined,
            apple: { kind: "read", storefront, products: { kind: "loaded", products }, held },
          }),
        ),
      ),
    );
  }

  it("lists no plans and sells nothing on Android, and has no code row", async () => {
    const all = await surfaces("android");
    expect(all.length).toBeGreaterThan(90);
    expect(all.filter((surface) => surface.cards !== undefined || surface.code || surface.restore || surface.webRows)).toEqual([]);
    expect(all.filter((surface) => surface.yourPlan?.managePortal === true)).toEqual([]);
  });

  it("has no code row and no way to the web billing on the iPhone", async () => {
    const all = await surfaces("ios");
    expect(all.filter((surface) => surface.code || surface.webRows || surface.yourPlan?.managePortal === true)).toEqual([]);
    expect(all.some((surface) => surface.cards?.from === "apple")).toBe(true);
    expect(all.filter((surface) => surface.cards !== undefined && surface.cards.from !== "apple")).toEqual([]);
  });

  // the same answers in staging's store builds draw the way to the web billing, so the sweeps above have something to find
  it("is unlike staging's store builds, which have the iPhone's rows and Stripe's plans on Android", async () => {
    const iphone = await surfaces("ios", "staging");
    expect(iphone.some((surface) => surface.webRows)).toBe(true);
    expect(iphone.some((surface) => surface.yourPlan?.managePortal === true)).toBe(true);
    const android = await surfaces("android", "staging");
    expect(android.some((surface) => surface.cards?.list.some((card) => card.button === "get"))).toBe(true);
    expect(android.filter((surface) => surface.code || surface.restore || surface.webRows)).toEqual([]);
  });
});

describe("RELEASE.store.webLink", () => {
  async function webLink(env: string | undefined, store?: string): Promise<boolean> {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
    vi.resetModules();
    return (await import("./release")).RELEASE.store.webLink;
  }

  it("is on in staging's and local builds, store builds included", async () => {
    expect(await webLink("staging")).toBe(true);
    expect(await webLink("staging", "1")).toBe(true);
    expect(await webLink("local")).toBe(true);
    expect(await webLink("local", "1")).toBe(true);
  });

  it("is off in production's builds, store build or not, and in a build that names no environment or one it doesn't know", async () => {
    expect(await webLink("production")).toBe(false);
    expect(await webLink("production", "1")).toBe(false);
    expect(await webLink(undefined)).toBe(false);
    expect(await webLink(undefined, "1")).toBe(false);
    expect(await webLink("preview", "1")).toBe(false);
  });
});

// The gate never requires the web link's files in any environment but staging and local (the import graph and the fold are pinned in
// tools/src/web-link-gate.test.ts).
describe("the web link's files", () => {
  const BUILDS = [
    ["staging", "1"],
    ["staging", undefined],
    ["local", "1"],
    ["local", undefined],
    ["production", "1"],
    ["production", undefined],
    ["preview", "1"],
    [undefined, "1"],
    [undefined, undefined],
  ] as const;

  it("have a gate that is built in exactly the builds RELEASE.store.webLink names", async () => {
    for (const [env, store] of BUILDS) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
      vi.resetModules();
      const gate = await import("@/core/billing/web-link/gate");
      expect(gate.webLinkBuilt, `${env} ${store}`).toBe((await import("./release")).RELEASE.store.webLink);
    }
  });

  it("are never required by production's builds", async () => {
    for (const store of ["1", undefined]) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "production");
      vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
      vi.resetModules();
      expect((await import("@/core/billing/web-link/gate")).webLinkFeature()).toBeUndefined();
    }
  });
});

async function computerHomes(env: string | undefined): Promise<boolean> {
  vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
  vi.resetModules();
  return (await import("./release")).RELEASE.computerHomes;
}

describe("RELEASE.computerHomes", () => {
  it("offers a Sylo on a computer in local and staging builds, whatever the device", async () => {
    expect(await computerHomes(undefined)).toBe(true);
    expect(await computerHomes("")).toBe(true);
    expect(await computerHomes("local")).toBe(true);
    expect(await computerHomes("staging")).toBe(true);
  });

  it("offers one in a production build, as in staging's", async () => {
    expect(await computerHomes("production")).toBe(true);
  });

  it("offers none in a build for any environment it doesn't know", async () => {
    expect(await computerHomes("preview")).toBe(false);
    expect(await computerHomes("Staging")).toBe(false);
    expect(await computerHomes("Production")).toBe(false);
  });
});

// Every flag a linked computer turns on, whatever else the two builds differ in: production's build shows what staging's shows.
describe("what a linked computer adds to a build", () => {
  async function linked(env: string, store: boolean) {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store ? "1" : "");
    vi.resetModules();
    const { RELEASE } = await import("./release");
    return {
      remote: RELEASE.apps.remote,
      computerUse: RELEASE.computerUse,
      yourMac: RELEASE.yourMac,
      computerHomes: RELEASE.computerHomes,
      chromeExtension: RELEASE.chromeExtension,
      where: RELEASE.onboarding.where,
      wherePc: RELEASE.onboarding.wherePc,
      whereMac: RELEASE.onboarding.whereMac,
    };
  }
  const ALL_ON = { remote: true, computerUse: true, yourMac: true, computerHomes: true, chromeExtension: true, where: "on", wherePc: "on", whereMac: "on" };

  it("is all of it in staging's build, a store build or not", async () => {
    expect(await linked("staging", false)).toEqual(ALL_ON);
    expect(await linked("staging", true)).toEqual(ALL_ON);
  });

  // Production's build adds its own Web Store item, the public one, as staging's adds staging's.
  it("is all of it in production's build too, a store build or not, Sylo in Chrome included", async () => {
    expect(await linked("production", false)).toEqual(ALL_ON);
    expect(await linked("production", true)).toEqual(ALL_ON);
  });

  it("has Sylo in Chrome in a local build, which names no environment or `local`", async () => {
    expect((await linked("", false)).chromeExtension).toBe(true);
    expect((await linked("local", false)).chromeExtension).toBe(true);
  });

  it("is none of the environment's part in a build for an environment it doesn't know", async () => {
    const none = { ...ALL_ON, remote: false, computerUse: false, yourMac: false, computerHomes: false, chromeExtension: false };
    expect(await linked("preview", false)).toEqual(none);
    expect(await linked("preview", true)).toEqual(none);
  });
});

describe("computerHomeAvailable", () => {
  const mac = { mac: true, macos: 14, hardware: true, channel: true } as const;

  it("is on only in the desktop app on a Mac on macOS 14 or later, its keys in hardware, in a release channel's build", async () => {
    const { computerHomeAvailable } = await import("./release");
    expect(computerHomeAvailable(mac)).toBe(true);
    expect(computerHomeAvailable({ ...mac, macos: 26 })).toBe(true);
  });

  it("stays off everywhere else, so the choice stays Coming soon", async () => {
    const { computerHomeAvailable } = await import("./release");
    expect(computerHomeAvailable(undefined)).toBe(false);
    expect(computerHomeAvailable({ mac: false, macos: 0, hardware: false, channel: false })).toBe(false);
    expect(computerHomeAvailable({ ...mac, mac: false })).toBe(false);
    expect(computerHomeAvailable({ ...mac, macos: 13 })).toBe(false);
    expect(computerHomeAvailable({ ...mac, hardware: false })).toBe(false);
    expect(computerHomeAvailable({ ...mac, channel: false })).toBe(false);
  });

  it("takes a PC that says it can: a new enough Windows, its keys in hardware, in a build that can run it", async () => {
    const { computerHomeAvailable, COMPUTER_HOME_MIN_WINDOWS } = await import("./release");
    const pc = { mac: false, macos: 0, windows: COMPUTER_HOME_MIN_WINDOWS, hardware: true, channel: true } as const;
    expect(computerHomeAvailable(pc)).toBe(true);
    expect(computerHomeAvailable({ ...pc, windows: 26200 })).toBe(true);
    expect(computerHomeAvailable({ ...pc, windows: COMPUTER_HOME_MIN_WINDOWS - 1 })).toBe(false);
    expect(computerHomeAvailable({ ...pc, hardware: false })).toBe(false);
    expect(computerHomeAvailable({ ...pc, channel: false })).toBe(false);
    expect(computerHomeAvailable({ mac: false, macos: 0, hardware: true, channel: true })).toBe(false);
    expect(computerHomeAvailable({ ...pc, macos: 99, windows: 0 })).toBe(false);
  });

  it("is the Mac and the PC the setup's words name, at the versions they name", async () => {
    const { COMPUTER_HOME_MIN_MACOS, COMPUTER_HOME_MIN_WINDOWS } = await import("./release");
    const { HOLDS } = await import("./features/onboarding/where/words");
    expect(HOLDS.kind).toBe("Mac or PC");
    expect(HOLDS.needs).toContain(`macOS ${COMPUTER_HOME_MIN_MACOS} or later`);
    // Windows 11's first build is 22000: the words say the version a person knows, so a new floor changes them too
    expect(COMPUTER_HOME_MIN_WINDOWS).toBe(22_000);
    expect(HOLDS.needs).toContain("a PC with Windows 11 or later");
  });

  it("takes nothing from Linux's window, which says only that it is no Mac, nor from a build outside a release channel", async () => {
    const { computerHomeAvailable } = await import("./release");
    const { readHostFacts } = await import("./core/desktop/home-facts");
    expect(computerHomeAvailable(readHostFacts({ mac: false }))).toBe(false);
    expect(computerHomeAvailable(readHostFacts({ mac: false, windows: 26200, hardware: true, channel: false }))).toBe(false);
    expect(computerHomeAvailable(readHostFacts({ mac: false, windows: 19045, hardware: true, channel: true }))).toBe(false);
    expect(computerHomeAvailable(readHostFacts({ mac: false, windows: 26200, hardware: true, channel: true }))).toBe(true);
  });

  it("opens the computer's setup in this build, on a phone or in a browser, and in a PC's or a Mac's window", async () => {
    vi.resetModules();
    const { RELEASE } = await import("./release");
    expect(RELEASE.onboarding.where).toBe("on");
    expect(RELEASE.onboarding.wherePc).toBe("on");
    expect(RELEASE.onboarding.whereMac).toBe("on");
  });
});

describe("RELEASE.apps.music", () => {
  async function music(env: string | undefined): Promise<boolean> {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
    vi.resetModules();
    return (await import("./release")).RELEASE.apps.music;
  }

  it("is in local and staging builds", async () => {
    expect(await music(undefined)).toBe(true);
    expect(await music("local")).toBe(true);
    expect(await music("staging")).toBe(true);
  });

  it("is in the build for an owner's dev environment, which runs as staging", async () => {
    // devSettings (scripts/android-build.mjs) sets EXPO_PUBLIC_SYLO_ENV to staging for the owner's build
    expect(await music("staging")).toBe(true);
  });

  it("is in no production build and none for an environment it doesn't know", async () => {
    expect(await music("production")).toBe(false);
    expect(await music("preview")).toBe(false);
  });

  it("is in a store build as in any other", async () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", "1");
    expect(await music("staging")).toBe(true);
    expect(await music("local")).toBe(true);
  });
});

describe("RELEASE.settings.customConnectors", () => {
  const custom = async (env: string | undefined, store?: string): Promise<boolean> => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
    vi.resetModules();
    return (await import("./release")).RELEASE.settings.customConnectors;
  };

  it("is on in local and staging builds, where the lab mode that runs custom connectors is", async () => {
    expect(await custom(undefined)).toBe(true);
    expect(await custom("local")).toBe(true);
    expect(await custom("staging")).toBe(true);
  });

  it("is off in production and in an environment it doesn't know, and a store build is no different", async () => {
    expect(await custom("production")).toBe(false);
    expect(await custom("preview")).toBe(false);
    expect(await custom("staging", "1")).toBe(true);
    expect(await custom("local", "1")).toBe(true);
  });
});

describe("RELEASE.uncensored", () => {
  async function uncensored(env: string | undefined, store?: string): Promise<boolean> {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
    vi.resetModules();
    return (await import("./release")).RELEASE.uncensored;
  }
  it("is on in a local or staging build and off in every other environment", async () => {
    expect(await uncensored("local")).toBe(true);
    expect(await uncensored("staging")).toBe(true);
    expect(await uncensored("production")).toBe(false);
    expect(await uncensored("preview")).toBe(false);
    expect(await uncensored(undefined)).toBe(false);
  });

  it("is the same in a store build of the environment", async () => {
    expect(await uncensored("staging", "1")).toBe(true);
    expect(await uncensored("local", "1")).toBe(true);
  });
});

// The gate never requires Uncensored mode's files in any environment but staging and local (the import graph is pinned in tools/src/uncensored-gate.test.ts).
describe("Uncensored mode's files", () => {
  it("has a gate that requires the feature in exactly the builds RELEASE.uncensored names", async () => {
    for (const [env, store] of [
      ["local", undefined],
      ["staging", undefined],
      ["production", undefined],
      ["preview", undefined],
      [undefined, undefined],
      ["staging", "1"],
      ["local", "1"],
    ] as const) {
      vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
      vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
      vi.resetModules();
      const gate = await import("@/features/uncensored/gate");
      expect(gate.uncensoredBuilt, `${env} ${store}`).toBe((await import("./release")).RELEASE.uncensored);
    }
  });
});

describe("RELEASE.settings.catalogueConnect", () => {
  async function catalogueConnect(env: string | undefined): Promise<boolean> {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
    vi.resetModules();
    return (await import("./release")).RELEASE.settings.catalogueConnect;
  }

  it("is in local and staging builds", async () => {
    expect(await catalogueConnect(undefined)).toBe(true);
    expect(await catalogueConnect("local")).toBe(true);
    expect(await catalogueConnect("staging")).toBe(true);
  });

  it("is in no production build and none for an environment it doesn't know", async () => {
    expect(await catalogueConnect("production")).toBe(false);
    expect(await catalogueConnect("preview")).toBe(false);
  });

  it("is in a store build as in any other", async () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", "1");
    expect(await catalogueConnect("staging")).toBe(true);
  });
});
