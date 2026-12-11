// Which steps each build walks and which onboarding screens it hides. The sample-data build walks the designed order on the prototype's
// screens (its hidden screens, a step's Continue to the next one in the list); a signed-in build walks the one signed-in path and shows
// nothing designed that isn't real yet.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HostFacts } from "../../core/desktop/home-facts";
import type { WhereRecord } from "./where/route";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, enc: "utf8"): string };
const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

/** Where the build runs: a phone (the default), a browser, or the desktop app's window with what its computer says of itself. */
type Device = { readonly kind: "phone" } | { readonly kind: "window"; readonly facts: HostFacts | undefined };

/** A Mac and a PC that can hold your Sylo, ones that can't, and the desktop app on Linux as it answers (no Mac, no Windows). */
const MAC: Device = { kind: "window", facts: { mac: true, macos: 15, hardware: true, channel: true } };
const OLD_MAC: Device = { kind: "window", facts: { mac: true, macos: 13, hardware: true, channel: true } };
const PC: Device = { kind: "window", facts: { mac: false, macos: 0, windows: 26200, hardware: true, channel: true } };
const OLD_PC: Device = { kind: "window", facts: { mac: false, macos: 0, windows: 19045, hardware: true, channel: true } };
const UNCHANNELLED_PC: Device = { kind: "window", facts: { mac: false, macos: 0, windows: 26200, hardware: true, channel: false } };
const LINUX: Device = { kind: "window", facts: { mac: false, macos: 0, hardware: false, channel: false } };
const PHONE: Device = { kind: "phone" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("../../nav/desktop");
  vi.doUnmock("../../core/desktop/home-facts.ts");
});

type Where = "off" | "soon" | "on";

/**
 * `where` sets all of release.ts's answers, a PC's and a Mac's windows' included, unless `wherePc` or `whereMac` gives one apart; none keeps the shipped ones.
 * `os` is the bundle's platform (`EXPO_OS`, which Expo's Babel preset writes in): none, as in Node, is a platform that doesn't ask the AI consent.
 */
async function build({
  mock,
  where,
  wherePc = where,
  whereMac = where,
  env,
  device = PHONE,
  kept = new Map<string, string>(),
  os,
}: {
  mock: boolean;
  where?: Where;
  wherePc?: Where;
  whereMac?: Where;
  env?: string;
  device?: Device;
  /** What the device keeps: the same map handed to a second build is the app opened again on that device. */
  kept?: Map<string, string>;
  os?: "ios" | "android" | "web";
}) {
  vi.resetModules();
  if (env !== undefined) vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", env);
  if (os !== undefined) vi.stubEnv("EXPO_OS", os);
  if (device.kind === "window") {
    vi.doMock("../../nav/desktop", async () => ({ ...(await import("../../nav/desktop")), DESKTOP: true }));
    vi.doMock("../../core/desktop/home-facts.ts", async () => ({ ...(await import("../../core/desktop/home-facts.ts")), askHostFacts: () => device.facts }));
  }
  vi.doMock("@/api/config", () => ({ MOCK: mock }));
  vi.doMock("@/release", async () => {
    const real = await import("../../release");
    const onboarding = {
      ...real.RELEASE.onboarding,
      ...(where === undefined ? {} : { where }),
      ...(wherePc === undefined ? {} : { wherePc }),
      ...(whereMac === undefined ? {} : { whereMac }),
    };
    return where === undefined && wherePc === undefined && whereMac === undefined ? real : { ...real, RELEASE: { ...real.RELEASE, onboarding } };
  });
  vi.doMock("@/session/session", () => import("../../session/session"));
  vi.doMock("@/state/onboarding", () => import("../../state/onboarding"));
  vi.doMock("@/features/onboarding/path", () => import("./path"));
  vi.doMock("../../state/storage", async () => {
    const { createJSONStorage } = await import("zustand/middleware");
    return {
      zustandStorage: createJSONStorage(() => ({
        getItem: (name: string) => kept.get(name) ?? null,
        setItem: (name: string, value: string) => void kept.set(name, value),
        removeItem: (name: string) => void kept.delete(name),
      })),
    };
  });
  const onboarding = await import("../../state/onboarding");
  const { HIDDEN_ONBOARDING_ROUTES, HIDDEN_WHERE_PAGES } = await import("./hidden");
  return { ...onboarding, hidden: [...HIDDEN_ONBOARDING_ROUTES].sort(), hiddenWhere: [...HIDDEN_WHERE_PAGES].sort() };
}

describe("the sample-data build", () => {
  it("walks the lean order (the number and its code first, the intro, where your Sylo lives, the egg, Make it yours), and hides the signed-in screens and the guide", async () => {
    const app = await build({ mock: true });
    // the computer's setup is on (release.ts), so the computer path's recovery words follow where your Sylo lives
    expect(app.ONBOARDING_STEPS).toEqual(["phone", "code", "arrival", "where", "computer-words", "egg", "name", "done"]);
    expect(app.hidden).toEqual([
      "autonomy",
      "connect",
      "connect-sheet",
      "consent",
      "guide",
      "join",
      "keys",
      "kit",
      "new-device",
      "recovery-words",
      "sign-in",
      "verify",
    ]);
    // a step's Continue is the next one in the list, whatever the session says (there is none)
    expect(app.useOnboarding.getState().advance("code")).toBe("arrival");
    expect(app.useOnboarding.getState().advance("arrival")).toBe("where");
    expect(app.useOnboarding.getState().advance("where")).toBe("egg");
    expect(app.useOnboarding.getState().advance("egg")).toBe("name");
    expect(app.useOnboarding.getState().onboarded).toBe(false);
    expect(app.useOnboarding.getState().advance("name")).toBe("done");
    expect(app.useOnboarding.getState().onboarded).toBe(true);
  });

  it("opens on the start (the number, signing in first) or Chat (there is no page of agreeing: the number's Continue is the agreement)", async () => {
    const app = await build({ mock: true });
    expect(app.START_ROUTE).toBe("/phone");
    expect(app.entryRoute({ onboarded: false, consentedAt: null })).toBe("/phone");
    expect(app.entryRoute({ onboarded: true, consentedAt: null })).toBe("/chat");
    expect(app.entryRoute({ onboarded: true, consentedAt: 1 })).toBe("/chat");
  });

  it("reopens where the walk got to: the egg once where your Sylo lives was gone on from, Make it yours once the egg was, Chat at the end", async () => {
    const kept = new Map<string, string>();
    const app = await build({ mock: true, where: "on", kept });
    app.useOnboarding.getState().advance("phone");
    app.useOnboarding.getState().advance("code");
    app.setWhere({ where: "cloud" });
    expect(app.leftWhere()).toBe("egg");
    const again = await build({ mock: true, where: "on", kept });
    expect(again.entryRoute(again.useOnboarding.getState())).toBe("/egg");
    again.useOnboarding.getState().advance("egg");
    const third = await build({ mock: true, where: "on", kept });
    expect(third.entryRoute(third.useOnboarding.getState())).toBe("/name");
    third.useOnboarding.getState().advance("name");
    const last = await build({ mock: true, where: "on", kept });
    expect(last.entryRoute(last.useOnboarding.getState())).toBe("/chat");
  });

  it("reopens the intro and where your Sylo lives on themselves, and signing in at the start (a code on its way takes it from there)", async () => {
    const kept = new Map<string, string>();
    const app = await build({ mock: true, kept });
    // a number half typed keeps the record (its country), and nothing was walked: the start
    app.useOnboarding.getState().set({ countryCode: "CA" });
    expect((await build({ mock: true, kept })).entryRoute({ onboarded: false, consentedAt: null })).toBe("/phone");
    app.useOnboarding.getState().advance("phone");
    expect((await build({ mock: true, kept })).entryRoute({ onboarded: false, consentedAt: 1 })).toBe("/phone");
    app.useOnboarding.getState().advance("code");
    expect((await build({ mock: true, kept })).entryRoute({ onboarded: false, consentedAt: 1 })).toBe("/arrival");
    app.useOnboarding.getState().advance("arrival");
    expect((await build({ mock: true, kept })).entryRoute({ onboarded: false, consentedAt: 1 })).toBe("/where");
  });

  it("goes on from a step to the next one's screen by its address, never by its name (the code's is /phone-code; /code is the Code app)", async () => {
    const app = await build({ mock: true });
    expect(app.STEP_ROUTE[app.useOnboarding.getState().advance("phone")]).toBe("/phone-code");
    expect(app.STEP_ROUTE.done).toBe("/chat");
    // the walk's screens that move on by the step `advance` returns: each goes to that step's address
    for (const file of [
      "../../screens/(onboarding)/phone.tsx",
      "../../screens/(onboarding)/phone-code.tsx",
      "../../screens/(onboarding)/kit.tsx",
      "../../screens/(onboarding)/connect.tsx",
      "../keys/PrototypeKeys.tsx",
    ]) {
      const source = read(file);
      expect(source, file).toContain("STEP_ROUTE[step]");
      expect(source, file).not.toMatch(/`\/\$\{step\}/);
    }
  });

  it("shows the computer as Coming soon while the flag says so: its setup pages are hidden, and a kept computer reopens the choice", async () => {
    const app = await build({ mock: true, where: "soon" });
    const { computer, COMPUTER_PAGES } = await import("./where/route");
    expect(app.WHERE_MODE).toBe("soon");
    expect(app.hiddenWhere).toEqual([...COMPUTER_PAGES].sort());
    app.setWhere({ ...computer(), setUpAt: 1 });
    expect(app.entryRoute({ onboarded: false, consentedAt: 1 })).toBe("/where");
  });

  it("with the computer's setup on, reopens it where it got to, so a killed app comes back to the wait", async () => {
    const app = await build({ mock: true, where: "on" });
    const { computer, THIS_COMPUTER_PAGES } = await import("./where/route");
    expect(app.WHERE_MODE).toBe("on");
    // a phone: another computer's pages only
    expect(app.hiddenWhere).toEqual([...THIS_COMPUTER_PAGES].sort());
    app.setWhere({ ...computer(), setUpAt: 1 });
    expect(app.entryRoute({ onboarded: false, consentedAt: 1 })).toBe("/where/waiting");
    app.setWhere({ where: "cloud" });
    expect(app.entryRoute({ onboarded: false, consentedAt: 1 })).toBe("/phone");
  });

  it("with the step off, walks straight from the code to the egg and hides the choice", async () => {
    const app = await build({ mock: true, where: "off" });
    expect(app.ONBOARDING_STEPS).toEqual(["phone", "code", "arrival", "egg", "name", "done"]);
    expect(app.hidden).toContain("where");
  });
});

describe("a signed-in build", () => {
  // Keys and Autonomy are real but off in the lean path (release.ts); their screens stay behind their flags
  const HIDES = [
    "phone",
    "phone-code",
    "country",
    "kit",
    "keys",
    "autonomy",
    "guide",
    "guide-connect",
    "guide-import",
    "connect",
    "connect-sheet",
    "consent",
    "recovery-words",
  ].sort();

  it("walks the signed-in path's live steps, and hides the prototype's screens and those of the steps not live yet", async () => {
    const app = await build({ mock: false });
    // the computer's setup is on here, so the computer path's recovery words are in the walk, after where your Sylo lives
    expect(app.ONBOARDING_STEPS).toEqual(["sign-in", "arrival", "recovery", "where", "computer-words", "egg", "name", "done"]);
    expect(app.START_ROUTE).toBe("/sign-in");
    expect(app.hidden).toEqual(HIDES);
  });

  it("asks where your Sylo lives with the computer's setup open: the choice is live, and a phone hides only This computer's pages", async () => {
    const app = await build({ mock: false });
    const { THIS_COMPUTER_PAGES } = await import("./where/route");
    expect(app.WHERE_MODE).toBe("on");
    expect(app.hidden).not.toContain("where");
    expect(app.hiddenWhere).toEqual([...THIS_COMPUTER_PAGES].sort());
  });

  it("keeps the computer Coming soon even with the flag on, in an environment that offers no computers (one the build doesn't know)", async () => {
    for (const device of [PHONE, MAC, PC, LINUX]) {
      const app = await build({ mock: false, where: "on", env: "preview", device });
      const { COMPUTER_PAGES } = await import("./where/route");
      expect(app.WHERE_MODE, JSON.stringify(device)).toBe("soon");
      expect(app.ONBOARDING_STEPS).toContain("where");
      expect(app.hiddenWhere).toEqual([...COMPUTER_PAGES].sort());
    }
  });

  it("walks and hides in production's build what staging's does, on every device", async () => {
    for (const device of [PHONE, MAC, OLD_MAC, PC, OLD_PC, UNCHANNELLED_PC, LINUX]) {
      const walks = [];
      for (const env of ["staging", "production"]) {
        const app = await build({ mock: false, env, device });
        walks.push({
          mode: app.WHERE_MODE,
          computer: app.WHERE_CONTEXT.computer,
          steps: app.ONBOARDING_STEPS,
          hidden: app.hidden,
          hiddenWhere: app.hiddenWhere,
        });
      }
      expect(walks[1], JSON.stringify(device)).toEqual(walks[0]);
      expect(walks[1]?.mode, JSON.stringify(device)).toBe("on");
      expect(walks[1]?.computer, JSON.stringify(device)).toBe(true);
    }
  });

  it("with the step off, asks nothing and hides the choice", async () => {
    const app = await build({ mock: false, where: "off" });
    expect(app.ONBOARDING_STEPS).toEqual(["sign-in", "arrival", "recovery", "egg", "name", "done"]);
    expect(app.hidden).toContain("where");
  });
});

describe("where the computer path is offered", () => {
  const DEVICES = { phone: PHONE, mac: MAC, "old mac": OLD_MAC, pc: PC, "old pc": OLD_PC, linux: LINUX } as const;

  it("changes nothing while the computer is Coming soon: every device, every environment, the choice only", async () => {
    for (const env of ["staging", "local", "production"]) {
      for (const [name, device] of Object.entries(DEVICES)) {
        const app = await build({ mock: false, where: "soon", env, device });
        const { COMPUTER_PAGES, computer } = await import("./where/route");
        expect(app.WHERE_MODE, `${env} ${name}`).toBe("soon");
        expect(app.WHERE_CONTEXT.computer).toBe(false);
        expect(app.hiddenWhere).toEqual([...COMPUTER_PAGES].sort());
        expect(app.ONBOARDING_STEPS).toContain("where");
        app.setWhere({ ...computer("this"), allowed: true });
        expect(app.onboardingFacts().where, `${env} ${name}`).toBe("/where");
        // the computer path's recovery words are neither walked nor opened, and nothing new waits for another computer
        expect(app.ONBOARDING_STEPS, `${env} ${name}`).toEqual(["sign-in", "arrival", "recovery", "where", "egg", "name", "done"]);
        expect(app.hidden, `${env} ${name}`).toContain("computer-words");
        const host = await import("./where/host");
        // a window that holds a Sylo itself (a Mac or PC that can) keeps its own computer, as on main; every other device keeps none
        if (!host.computerHome.holdsHere) expect(host.computerHome, `${env} ${name}`).toBe(host.noComputerHome);
        expect(await host.computerHome.movedIn("MacBook Air on macOS 27", 1), `${env} ${name}`).toEqual({ ok: false, code: "unavailable" });
      }
    }
  });

  it("walks a phone that set up another computer through its recovery words before the egg, and waits for that computer", async () => {
    const app = await build({ mock: false, where: "on", env: "staging", device: PHONE });
    expect(app.ONBOARDING_STEPS).toEqual(["sign-in", "arrival", "recovery", "where", "computer-words", "egg", "name", "done"]);
    expect(app.hidden).not.toContain("computer-words");
    expect(app.STEP_ROUTE["computer-words"]).toBe("/computer-words");
    const host = await import("./where/host");
    expect(host.computerHome).not.toBe(host.noComputerHome);
    expect(host.computerHome.holdsHere).toBe(false);
    // no chat yet, so nothing to read where the Sylo lives from: nothing claimed
    expect(await host.computerHome.movedIn("MacBook Air on macOS 27", 1)).toEqual({ ok: false, code: "unavailable" });
  });

  it("offers a phone (and a browser) another computer only, in an environment that has computers", async () => {
    const app = await build({ mock: false, where: "on", env: "staging", device: PHONE });
    const { THIS_COMPUTER_PAGES, computer } = await import("./where/route");
    expect(app.WHERE_MODE).toBe("on");
    expect(app.WHERE_CONTEXT).toEqual({ holdsHere: false, computer: true, permissions: false });
    expect(app.hiddenWhere).toEqual([...THIS_COMPUTER_PAGES].sort());
    app.setWhere(computer());
    expect(app.onboardingFacts().where).toBe("/where/setup");
  });

  it("offers a Linux window another computer only, straight to its setup with no question of which", async () => {
    const app = await build({ mock: false, where: "on", env: "staging", device: LINUX });
    const { THIS_COMPUTER_PAGES, computer } = await import("./where/route");
    expect(app.WHERE_MODE).toBe("on");
    expect(app.WHERE_CONTEXT).toEqual({ holdsHere: false, computer: true, permissions: false });
    expect(app.hiddenWhere).toEqual([...THIS_COMPUTER_PAGES].sort());
    expect(app.hiddenWhere).toContain("which");
    app.setWhere(computer());
    expect(app.onboardingFacts().where).toBe("/where/setup");
    app.setWhere(computer("this"));
    expect(app.onboardingFacts().where).toBe("/where/setup");
  });

  it("offers a Mac or a PC that can't hold your Sylo (too old, or a build outside a release channel) another computer only, as Linux", async () => {
    for (const device of [OLD_MAC, OLD_PC, UNCHANNELLED_PC]) {
      const app = await build({ mock: false, where: "on", env: "staging", device });
      const { THIS_COMPUTER_PAGES } = await import("./where/route");
      expect(app.WHERE_CONTEXT.holdsHere, JSON.stringify(device)).toBe(false);
      expect(app.hiddenWhere).toEqual([...THIS_COMPUTER_PAGES].sort());
    }
  });

  it("asks a PC that can hold your Sylo which computer, then This computer straight to Keep it on, with no permissions' pages", async () => {
    const app = await build({ mock: false, where: "on", env: "staging", device: PC });
    const { computer, PERMISSION_PAGES } = await import("./where/route");
    const { thisSystem } = await import("./where/host");
    expect(thisSystem).toBe("pc");
    expect(app.WHERE_CONTEXT).toEqual({ holdsHere: true, computer: true, permissions: false });
    expect(app.hiddenWhere).toEqual([...PERMISSION_PAGES].sort());
    app.setWhere(computer());
    expect(app.onboardingFacts().where).toBe("/where/which");
    app.setWhere(computer("this"));
    expect(app.onboardingFacts().where).toBe("/where/keep-on");
    app.setWhere({ ...computer("this"), keptOn: true });
    expect(app.onboardingFacts().where).toBe("/where/moving");
  });

  it("asks a Mac that can hold your Sylo which computer, with This computer and every page", async () => {
    const app = await build({ mock: false, where: "on", env: "staging", device: MAC });
    const { computer } = await import("./where/route");
    const { thisSystem } = await import("./where/host");
    expect(thisSystem).toBe("mac");
    expect(app.WHERE_MODE).toBe("on");
    expect(app.WHERE_CONTEXT).toEqual({ holdsHere: true, computer: true, permissions: true });
    expect(app.hiddenWhere).toEqual([]);
    app.setWhere(computer());
    expect(app.onboardingFacts().where).toBe("/where/which");
    app.setWhere(computer("this"));
    expect(app.onboardingFacts().where).toBe("/where/allow");
  });
});

describe("as release.ts ships it: the computer's setup open everywhere", () => {
  it("opens This computer in the desktop app on a PC that can hold your Sylo, on staging and locally", async () => {
    for (const env of ["staging", "local"]) {
      const app = await build({ mock: false, env, device: PC });
      const { PERMISSION_PAGES, computer } = await import("./where/route");
      expect(app.WHERE_MODE, env).toBe("on");
      expect(app.WHERE_CONTEXT).toEqual({ holdsHere: true, computer: true, permissions: false });
      expect(app.hiddenWhere).toEqual([...PERMISSION_PAGES].sort());
      app.setWhere(computer("this"));
      expect(app.onboardingFacts().where, env).toBe("/where/keep-on");
    }
  });

  it("offers a PC that can't hold your Sylo (too old, or a build outside a release channel) another computer only", async () => {
    for (const device of [OLD_PC, UNCHANNELLED_PC]) {
      const app = await build({ mock: false, env: "staging", device });
      const { THIS_COMPUTER_PAGES } = await import("./where/route");
      expect(app.WHERE_MODE, JSON.stringify(device)).toBe("on");
      expect(app.WHERE_CONTEXT.holdsHere).toBe(false);
      expect(app.hiddenWhere).toEqual([...THIS_COMPUTER_PAGES].sort());
    }
  });

  it("opens This computer in the desktop app on a Mac that can hold your Sylo, its permissions first, on staging and locally", async () => {
    for (const env of ["staging", "local"]) {
      const app = await build({ mock: false, env, device: MAC });
      const { computer } = await import("./where/route");
      expect(app.WHERE_MODE, env).toBe("on");
      expect(app.WHERE_CONTEXT).toEqual({ holdsHere: true, computer: true, permissions: true });
      expect(app.hiddenWhere).toEqual([]);
      app.setWhere(computer("this"));
      expect(app.onboardingFacts().where, env).toBe("/where/allow");
    }
  });

  it("offers a Mac that can't hold your Sylo (too old) another computer only", async () => {
    const app = await build({ mock: false, env: "staging", device: OLD_MAC });
    const { THIS_COMPUTER_PAGES } = await import("./where/route");
    expect(app.WHERE_MODE).toBe("on");
    expect(app.WHERE_CONTEXT.holdsHere).toBe(false);
    expect(app.hiddenWhere).toEqual([...THIS_COMPUTER_PAGES].sort());
  });

  // The phone first: a window's mocks stay until the test ends.
  it("takes each window's own answer: a Mac's apart from a PC's and from everywhere else's", async () => {
    expect((await build({ mock: false, env: "staging", device: PHONE, where: "soon", wherePc: "on", whereMac: "on" })).WHERE_MODE).toBe("soon");
    expect((await build({ mock: false, env: "staging", device: LINUX, where: "soon", wherePc: "on", whereMac: "on" })).WHERE_MODE).toBe("soon");
    expect((await build({ mock: false, env: "staging", device: MAC, where: "soon", wherePc: "soon", whereMac: "on" })).WHERE_MODE).toBe("on");
    expect((await build({ mock: false, env: "staging", device: MAC, where: "on", wherePc: "on", whereMac: "soon" })).WHERE_MODE).toBe("soon");
    expect((await build({ mock: false, env: "staging", device: PC, where: "soon", wherePc: "on", whereMac: "soon" })).WHERE_MODE).toBe("on");
  });

  it("opens the computer's setup on a phone or in a browser and on Linux too", async () => {
    for (const [name, device] of Object.entries({ phone: PHONE, linux: LINUX })) {
      const app = await build({ mock: false, env: "staging", device });
      const { THIS_COMPUTER_PAGES, computer } = await import("./where/route");
      expect(app.WHERE_MODE, name).toBe("on");
      expect(app.WHERE_CONTEXT.computer).toBe(true);
      expect(app.hiddenWhere).toEqual([...THIS_COMPUTER_PAGES].sort());
      app.setWhere({ ...computer(), setUpAt: 1 });
      expect(app.onboardingFacts().where, name).toBe("/where/waiting");
    }
  });

  it("opens the computer's setup on a PC or a Mac in production, as in staging", async () => {
    for (const device of [PC, MAC]) {
      const staging = await build({ mock: false, env: "staging", device });
      const app = await build({ mock: false, env: "production", device });
      const { COMPUTER_PAGES } = await import("./where/route");
      expect(app.WHERE_MODE, JSON.stringify(device)).toBe("on");
      expect(app.hiddenWhere, JSON.stringify(device)).toEqual(staging.hiddenWhere);
      expect(app.hiddenWhere, JSON.stringify(device)).not.toEqual([...COMPUTER_PAGES].sort());
    }
  });

  it("keeps it Coming soon on a PC or a Mac in an environment that offers no computer", async () => {
    for (const device of [PC, MAC]) {
      const app = await build({ mock: false, env: "preview", device });
      const { COMPUTER_PAGES } = await import("./where/route");
      expect(app.WHERE_MODE, JSON.stringify(device)).toBe("soon");
      expect(app.hiddenWhere).toEqual([...COMPUTER_PAGES].sort());
    }
  });
});

describe("a signed-in build's walk", () => {
  const PHASES = ["loading", "broken", "signed-out", "sign-in-again", "verify", "join", "meet", "ready"] as const;
  const BOOLS = [false, true];
  const STATES = PHASES.flatMap((phase) =>
    BOOLS.flatMap((eggDue) =>
      BOOLS.flatMap((guideDue) =>
        BOOLS.flatMap((wordsAnswered) =>
          BOOLS.flatMap((consented) =>
            BOOLS.flatMap((keysDue) =>
              BOOLS.flatMap((autonomyDue) =>
                BOOLS.map((introSeen) => ({ phase, eggDue, guideDue, wordsAnswered, consented, keysDue, autonomyDue, introSeen })),
              ),
            ),
          ),
        ),
      ),
    ),
  );

  // a landing on a hidden screen would redirect to where the app opens, which is that landing again: a loop with no way out
  it("never lands on a screen it hides, nor steps on to one", async () => {
    const app = await build({ mock: false });
    const { resumeRoute, nextStep } = await import("./path");
    const hidden = (route: string | null) =>
      route !== null &&
      (app.hidden.includes(route.split("/")[1] ?? "") || (route.startsWith("/where/") && app.hiddenWhere.includes(route.split("/")[2] ?? "")));
    for (const facts of STATES) {
      expect(hidden(resumeRoute(app.SIGNED_IN_PATH, facts)), JSON.stringify(facts)).toBe(false);
      for (const from of app.ONBOARDING_STEPS) {
        // the step's own route for these facts (the recovery step opens Join on a device that isn't on the account yet)
        const next = app.SIGNED_IN_PATH.find((p) => p.step === nextStep(app.SIGNED_IN_PATH, from, facts));
        expect(hidden(next?.route(facts) ?? null), `${from} ${JSON.stringify(facts)}`).toBe(false);
      }
    }
    // whatever this device kept of where your Sylo lives (a computer's setup from a build that had it included), the walk opens the choice
    const { computer } = await import("./where/route");
    const kept: WhereRecord[] = [{ where: "cloud" }, computer(), { ...computer(), setUpAt: 1 }, { ...computer("this"), allowed: true }];
    for (const record of [null, ...kept]) {
      app.useOnboarding.getState().set({ where: record });
      const where = app.onboardingFacts().where;
      for (const facts of STATES)
        expect(hidden(resumeRoute(app.SIGNED_IN_PATH, { ...facts, where })), `${JSON.stringify(record)} ${JSON.stringify(facts)}`).toBe(false);
    }
  });
});

describe("the AI consent, by platform", () => {
  it("is a step of the iPhone app's walk, after where your Sylo lives and before the egg, signed in and on sample data alike, and its page opens", async () => {
    const signed = await build({ mock: false, os: "ios" });
    expect(signed.ONBOARDING_STEPS).toEqual(["sign-in", "arrival", "recovery", "where", "computer-words", "consent", "egg", "name", "done"]);
    expect(signed.hidden).not.toContain("consent");
    const sample = await build({ mock: true, os: "ios" });
    expect(sample.ONBOARDING_STEPS).toEqual(["phone", "code", "arrival", "where", "computer-words", "consent", "egg", "name", "done"]);
    expect(sample.hidden).not.toContain("consent");
  });

  it("is no step on Android, in a browser or in the desktop app (a web bundle), and its page is hidden there", async () => {
    const builds = [
      { os: "android", device: PHONE },
      { os: "web", device: PHONE },
      { os: "web", device: MAC },
      { os: "web", device: PC },
    ] as const;
    for (const { os, device } of builds) {
      for (const mock of [false, true]) {
        const app = await build({ mock, os, device });
        expect(app.ONBOARDING_STEPS, `${os} ${JSON.stringify(device)}`).not.toContain("consent");
        expect(app.hidden, `${os} ${JSON.stringify(device)}`).toContain("consent");
      }
    }
  });
});
