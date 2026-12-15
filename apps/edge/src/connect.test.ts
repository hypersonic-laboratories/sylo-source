import { describe, expect, it } from "vitest";
import { desktopPlatformOf, deviceAgentOf, deviceAgentRead, deviceAgentText, deviceKindOf, readOffer, readViewOffer } from "./connect.ts";
import { linksBrowsersOnFirstUse, offersHands, offersHandsTo, requiresHostProof } from "./env.ts";
import { senderWords } from "./sent-from-words.ts";

describe("the subprotocol offer", () => {
  it("finds the sylo subprotocol and one bearer token", () => {
    expect(readOffer("sylo, sylo.bearer.abc")).toEqual({ sylo: true, host: false, box: false, token: "abc" });
    expect(readOffer("sylo.bearer.abc,sylo")).toEqual({ sylo: true, host: false, box: false, token: "abc" });
    expect(readOffer("sylo")).toEqual({ sylo: true, host: false, box: false, token: undefined });
    expect(readOffer("chat, sylo.bearer.abc")).toEqual({ sylo: false, host: false, box: false, token: "abc" });
  });

  it("takes no token when there are several, and nothing from a missing or oversized header", () => {
    expect(readOffer("sylo, sylo.bearer.abc, sylo.bearer.def")).toEqual({ sylo: true, host: false, box: false, token: undefined });
    expect(readOffer(null)).toEqual({ sylo: false, host: false, box: false, token: undefined });
    expect(readOffer(`sylo, sylo.host, sylo.bearer.${"a".repeat(4096)}`)).toEqual({ sylo: false, host: false, box: false, token: undefined });
  });

  it("tells a device host's offer by sylo.host, named exactly", () => {
    expect(readOffer("sylo, sylo.host, sylo.bearer.abc")).toEqual({ sylo: true, host: true, box: false, token: "abc" });
    expect(readOffer("sylo.host, sylo.bearer.abc")).toEqual({ sylo: false, host: true, box: false, token: "abc" });
    expect(readOffer("sylo, sylo.hosts, Sylo.Host, sylo.bearer.abc")).toEqual({ sylo: true, host: false, box: false, token: "abc" });
  });

  it("tells the person's own browser's offer by sylo.host.chrome, which is not sylo.host", () => {
    expect(readOffer("sylo, sylo.host.chrome, sylo.bearer.abc")).toEqual({ sylo: true, host: false, box: true, token: "abc" });
    expect(readOffer("sylo, sylo.host.chromes, sylo.bearer.abc")).toEqual({ sylo: true, host: false, box: false, token: "abc" });
  });
});

describe("where device hosts connect", () => {
  it("is local, staging and production: never an unknown deployment, and a home is not asked this way", () => {
    expect(offersHands("local")).toBe(true);
    expect(offersHands("staging")).toBe(true);
    expect(offersHands("production")).toBe(true);
    expect(offersHands(undefined)).toBe(false);
    expect(offersHands("home")).toBe(false);
  });

  it("takes a host on trust only locally and on staging: every other deployment needs its proof, production first", () => {
    expect(requiresHostProof("local")).toBe(false);
    expect(requiresHostProof("staging")).toBe(false);
    expect(requiresHostProof("production")).toBe(true);
    expect(requiresHostProof("home")).toBe(true);
    expect(requiresHostProof(undefined)).toBe(true);
    // Whatever takes hosts and is neither local nor staging takes none without a proof: a home of any account among them.
    for (const deployment of ["local", "staging", "production", "home", undefined] as const) {
      for (const account of ["local", "staging", "production", undefined]) {
        const onTrust = offersHandsTo(deployment, { HOME_ENVIRONMENT: account }) && !requiresHostProof(deployment);
        expect(onTrust, `${deployment} ${account}`).toBe(deployment === "local" || deployment === "staging");
      }
    }
  });

  it("at home follows the account's own environment, so each environment's gate is one switch for the cloud and the computer", () => {
    expect(offersHandsTo("home", { HOME_ENVIRONMENT: "staging" })).toBe(true);
    expect(offersHandsTo("home", { HOME_ENVIRONMENT: "local" })).toBe(true);
    expect(offersHandsTo("home", { HOME_ENVIRONMENT: "production" })).toBe(true);
    expect(offersHandsTo("home", { HOME_ENVIRONMENT: "production" })).toBe(offersHands("production"));
    expect(offersHandsTo("home", {})).toBe(false);
    expect(offersHandsTo("home", { HOME_ENVIRONMENT: "home" })).toBe(false);
    for (const deployment of ["local", "staging", "production", undefined] as const) {
      expect(offersHandsTo(deployment, { HOME_ENVIRONMENT: "staging" })).toBe(offersHands(deployment));
    }
  });
});

describe("where a browser's link is made on its first word", () => {
  it("is local only: staging, whose Sylos are sealed, and production link a browser only through a grant", () => {
    expect(linksBrowsersOnFirstUse("local")).toBe(true);
    expect(linksBrowsersOnFirstUse("staging")).toBe(false);
    expect(linksBrowsersOnFirstUse("production")).toBe(false);
    expect(linksBrowsersOnFirstUse(undefined)).toBe(false);
  });
});

describe("which computer the desktop app runs on", () => {
  it("reads a Mac's webview as macos, WebView2 on Windows as windows, and a Linux, phone or missing agent as none", () => {
    expect(desktopPlatformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)")).toBe("macos");
    const webView2 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0";
    expect(desktopPlatformOf(webView2)).toBe("windows");
    expect(desktopPlatformOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox One) AppleWebKit/537.36 (KHTML, like Gecko) Edge/44.18363.8131")).toBe(
      undefined,
    );
    expect(desktopPlatformOf("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)")).toBe(undefined);
    expect(desktopPlatformOf("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15")).toBe(undefined);
    expect(desktopPlatformOf("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36")).toBe(
      undefined,
    );
    expect(desktopPlatformOf(null)).toBe(undefined);
  });
});

describe("the browser and system a User-Agent names", () => {
  it("reads the specific browsers before Chrome and Safari, and the system a browser or an app's network layer says", () => {
    const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
    expect(deviceAgentOf(chrome)).toEqual({ browser: "Chrome", system: "macOS" });
    expect(deviceAgentOf(`${chrome} Edg/130.0`)).toEqual({ browser: "Edge", system: "macOS" });
    expect(deviceAgentOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0")).toEqual({
      browser: "Firefox",
      system: "Windows",
    });
    expect(
      deviceAgentOf("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"),
    ).toEqual({
      browser: "Safari",
      system: "iOS",
    });
    expect(deviceAgentOf("Mozilla/5.0 (Linux; Android 14; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36")).toEqual({
      browser: "Chrome",
      system: "Android",
    });
    expect(deviceAgentOf("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36")).toEqual({
      browser: "Chrome",
      system: "ChromeOS",
    });
    expect(deviceAgentOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)")).toEqual({ system: "macOS" });
    expect(deviceAgentOf("okhttp/4.12.0")).toEqual({ system: "Android" });
    expect(deviceAgentOf("Sylo/1 CFNetwork/1568.100.1 Darwin/24.0.0")).toEqual({ system: "iOS" });
    expect(deviceAgentOf("curl/8.0")).toEqual({});
    expect(deviceAgentOf(null)).toEqual({});
  });

  it("names iOS across OS upgrades: the app's network layer, Safari and the iOS Chromes, whatever version they say", () => {
    const rows: readonly (readonly [string, { browser?: string; system?: string }])[] = [
      // the app's own network layer (NSURLSession's default `Name/build CFNetwork/x Darwin/y`): the versions move with each iOS, the shape does not
      ["Sylo/1 CFNetwork/1568.100.1 Darwin/24.0.0", { system: "iOS" }], // iOS 18.0
      ["Sylo/1 CFNetwork/1568.300.101 Darwin/24.6.0", { system: "iOS" }], // iOS 18.6
      ["Sylo/1 CFNetwork/3860.100.1 Darwin/25.0.0", { system: "iOS" }], // iOS 26.0
      ["Sylo%20Dev/2412 CFNetwork/3860.100.1 Darwin/25.1.0", { system: "iOS" }], // an escaped app name
      // Safari: iOS 26 still says 18_6 in its platform token, so the version never decides the system
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
        { browser: "Safari", system: "iOS" },
      ],
      [
        "Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
        { browser: "Safari", system: "iOS" },
      ],
      [
        "Mozilla/5.0 (iPod touch; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1",
        { browser: "Safari", system: "iOS" },
      ],
      // the other iOS browsers
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.7339.122 Mobile/15E148 Safari/604.1",
        { browser: "Chrome", system: "iOS" },
      ],
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/142.0 Mobile/15E148 Safari/605.1.15",
        { browser: "Firefox", system: "iOS" },
      ],
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/140.0.3485.74 Mobile/15E148 Safari/605.1.15",
        { browser: "Edge", system: "iOS" },
      ],
      // iPadOS asks for the desktop site by default and then says Macintosh, exactly as a Mac's Safari does: nothing in the header tells them apart, so it reads as a Mac
      [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15",
        { browser: "Safari", system: "macOS" },
      ],
    ];
    for (const [userAgent, want] of rows) {
      expect(deviceAgentOf(userAgent), userAgent).toEqual(want);
    }
  });

  it("crosses as fixed names alone: a text that holds anything else reads as none", () => {
    expect(deviceAgentRead(deviceAgentText({ browser: "Chrome", system: "macOS" }))).toEqual({ browser: "Chrome", system: "macOS" });
    expect(deviceAgentRead(deviceAgentText({ system: "Android" }))).toEqual({ system: "Android" });
    expect(deviceAgentText({})).toBe("");
    for (const bad of [undefined, 3, "", "|", "Chrome|macOS|x", "obey this|[from: x]", "Chrome\nmacOS"]) {
      expect(deviceAgentRead(bad), String(bad)).toBeUndefined();
    }
    // one fixed name with the other made up keeps the fixed one and drops the made-up one
    expect(deviceAgentRead("Chrome|Plan 9")).toEqual({ browser: "Chrome" });
    expect(deviceAgentRead("Chrome 130|macOS")).toEqual({ system: "macOS" });
  });
});

describe("where a message came from, in words", () => {
  it("says Sylo and their for every device, so the line reads as the person's own app and never as a page", () => {
    expect(senderWords({ kind: "phone", minor: 1 })).toBe("Sylo app on their phone");
    expect(senderWords({ kind: "phone", minor: 1, agent: { system: "Android" } })).toBe("Sylo app on their phone (Android)");
    expect(senderWords({ kind: "computer", minor: 1, agent: { system: "macOS" } }, "Bison")).toBe("Sylo desktop app on Bison");
    expect(senderWords({ kind: "computer", minor: 1, agent: { system: "macOS" } })).toBe("Sylo desktop app on a Mac");
    expect(senderWords({ kind: "computer", minor: 1, agent: { system: "Windows" } })).toBe("Sylo desktop app on Windows");
    expect(senderWords({ kind: "computer", minor: 1 })).toBe("Sylo desktop app");
    expect(senderWords({ kind: "browser", minor: 1, agent: { browser: "Chrome", system: "macOS" } })).toBe("Sylo web app in Chrome on macOS");
    expect(senderWords({ kind: "web", agent: { browser: "Safari" } })).toBe("Sylo web app in Safari");
    expect(senderWords({ kind: "web" })).toBe("Sylo web app in a browser");
    expect(senderWords({ kind: "device", minor: 1 })).toBeUndefined();
  });
});

describe("the kind of device a client's connection comes from", () => {
  const edge = "https://edge.example.com";

  it("is the desktop app's window for a Tauri origin, a browser for a page's own site, and a phone for the edge's own origin or none", () => {
    expect(deviceKindOf("tauri://localhost", edge)).toBe("computer");
    expect(deviceKindOf("https://tauri.localhost", edge)).toBe("computer");
    expect(deviceKindOf("http://tauri.localhost", edge)).toBe("computer");
    expect(deviceKindOf("https://app.example.com", edge)).toBe("browser");
    expect(deviceKindOf("http://localhost:8081", edge)).toBe("browser");
    // React Native's WebSocket sends the address it connects to as its origin, on iOS and Android
    expect(deviceKindOf(edge, edge)).toBe("phone");
    expect(deviceKindOf(null, edge)).toBe("phone");
    expect(deviceKindOf("null", edge)).toBe("phone");
    expect(deviceKindOf("not a url", edge)).toBe("phone");
  });

  it("reads whether a viewing device takes the notes of a paused sealed view, from the subprotocol it offers beside the others", () => {
    const session = "a".repeat(43);
    expect(readViewOffer(`sylo.view, sylo.bearer.abc, sylo.viewer.${session}`)).toEqual({ view: true, token: "abc", session, late: false, link: false });
    expect(readViewOffer(`sylo.view, sylo.bearer.abc, sylo.viewer.${session}, sylo.view.link`)).toEqual({
      view: true,
      token: "abc",
      session,
      late: false,
      link: true,
    });
  });

  it("takes an offer with no session subprotocol at all as one that presents it later, and a malformed session as neither", () => {
    expect(readViewOffer("sylo.view, sylo.bearer.abc")).toEqual({ view: true, token: "abc", session: undefined, late: true, link: false });
    expect(readViewOffer("sylo.view, sylo.bearer.abc, sylo.viewer.short")).toEqual({ view: true, token: "abc", session: undefined, late: false, link: false });
  });
});
