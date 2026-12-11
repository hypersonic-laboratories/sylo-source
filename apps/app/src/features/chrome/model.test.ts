// Sylo in your Chrome: what the app can tell (Chrome on this Mac, the extension paired and online) and what it asks the person to do.
// Nothing here reads the person's Chrome: an extension that is added but not paired is the person's word, never a guess.
import { describe, expect, it } from "vitest";

import {
  browserRowOf,
  CHROME_SETUP_PATH,
  type ChromeFacts,
  chromeIsHere,
  connectedName,
  elsewhereOf,
  installOf,
  PAIRING_LINK_PATH,
  routeForCode,
  STORE_URL,
  stageOf,
  storeUrlFor,
} from "./model.ts";
import { allWords, CHROME } from "./words.ts";

/** This computer's id: its app is linked, so a Chrome is "here" only when its host says the same one. */
const ME = "m-here";
const none: ChromeFacts = { chromeInstalled: true, hosts: [], links: [], said: false, machine: ME };
/** A Chrome of the account; by default on this computer (its host says this computer's id). */
const chrome = (state: "ready" | "offline" | "locked" | "paused", label: string | null = "Work laptop", machine: string | null = ME) =>
  ({ platform: "chrome", state, ...(label === null ? {} : { label }), ...(machine === null ? {} : { machine }) }) as ChromeFacts["hosts"][number];
/** A Chrome on another computer, and one that says no computer at all (an older extension). */
const elsewhere = (state: "ready" | "offline" = "ready", label: string | null = "MacBook Air") => chrome(state, label, "m-other");
const unknown = (state: "ready" | "offline" = "ready", label: string | null = "MacBook Air") => chrome(state, label, null);
const mac = { platform: "macos", state: "ready", label: "Studio Mac" } as ChromeFacts["hosts"][number];

describe("stageOf", () => {
  it("offers to add the extension where Chrome is here, and asks for Chrome first where it is not", () => {
    expect(stageOf(none)).toBe("add");
    expect(stageOf({ ...none, chromeInstalled: false })).toBe("no-chrome");
  });

  it("does not claim Chrome is missing where the window cannot tell", () => {
    expect(stageOf({ ...none, chromeInstalled: undefined })).toBe("add");
  });

  it("waits for the code once the person says they added it", () => {
    expect(stageOf({ ...none, said: true })).toBe("waiting");
    // Chrome missing is still said before they claim to have added anything, and their word wins after
    expect(stageOf({ ...none, chromeInstalled: false, said: true })).toBe("waiting");
  });

  it("goes on to wait for the ask once the Mac finds the extension in Chrome, without the person's word", () => {
    expect(stageOf({ ...none, found: true })).toBe("waiting");
    expect(stageOf({ ...none, found: false })).toBe("add");
    // found says Chrome is here: it never reads as missing, and a Chrome of the account that is online still wins
    expect(stageOf({ ...none, chromeInstalled: false, found: true })).toBe("waiting");
    expect(stageOf({ ...none, found: true, hosts: [chrome("ready")], links: [{ label: "Work laptop" }] })).toBe("connected");
    // ... but only this computer's own: another computer's Chrome never ends the wait here
    expect(stageOf({ ...none, found: true, hosts: [elsewhere()] })).toBe("waiting");
  });

  it("is connected when a Chrome of the account is online, and away when it is linked but Chrome is closed", () => {
    expect(stageOf({ ...none, hosts: [chrome("ready")], links: [{ label: "Work laptop" }] })).toBe("connected");
    expect(stageOf({ ...none, hosts: [chrome("paused")] })).toBe("connected");
    expect(stageOf({ ...none, hosts: [chrome("offline")], links: [{ label: "Work laptop" }] })).toBe("away");
    // a link of Devices that says this computer, with its host not listed, is this computer's Chrome with Chrome closed
    expect(stageOf({ ...none, links: [{ label: "Work laptop", machine: ME }] })).toBe("away");
    expect(stageOf({ ...none, hosts: [{ ...chrome("offline", null), hostId: "g1" }], links: [{ label: "Work laptop", id: "g1" }] })).toBe("away");
  });

  it("is not connected here by a Chrome on another computer, online or away, whatever else is true", () => {
    expect(stageOf({ ...none, hosts: [elsewhere("ready")], links: [{ label: "MacBook Air", machine: "m-other" }] })).toBe("add");
    expect(stageOf({ ...none, hosts: [elsewhere("offline")], links: [{ label: "MacBook Air", machine: "m-other" }] })).toBe("add");
    expect(stageOf({ ...none, chromeInstalled: false, hosts: [elsewhere("ready")] })).toBe("no-chrome");
    expect(stageOf({ ...none, hosts: [elsewhere("ready")], said: true })).toBe("waiting");
    // another computer's Chrome beside this computer's own: this computer's decides
    expect(stageOf({ ...none, hosts: [elsewhere("ready"), chrome("offline")] })).toBe("away");
    expect(stageOf({ ...none, hosts: [elsewhere("offline"), chrome("ready")] })).toBe("connected");
  });

  it("never takes a Chrome that says no computer for this one (an older extension), and links with no computer either", () => {
    expect(stageOf({ ...none, hosts: [unknown("ready")], links: [{ label: "MacBook Air" }] })).toBe("add");
    expect(stageOf({ ...none, hosts: [unknown("offline")], links: [{ label: "MacBook Air" }] })).toBe("add");
    expect(stageOf({ ...none, links: [{ label: "Work laptop" }] })).toBe("add");
  });

  it("is not connected while this computer's own id is not known: never a guess", () => {
    const unlinked = { chromeInstalled: true, said: false, links: [{ label: "Work laptop" }] } satisfies Omit<ChromeFacts, "hosts">;
    expect(stageOf({ ...unlinked, hosts: [chrome("ready")] })).toBe("add");
    expect(stageOf({ ...unlinked, hosts: [elsewhere()] })).toBe("add");
    expect(stageOf({ ...unlinked, hosts: [unknown()] })).toBe("add");
    expect(stageOf({ ...unlinked, hosts: [chrome("ready")], chromeInstalled: false })).toBe("no-chrome");
  });

  it("is connected here once the Chrome added here pairs: its host then says this computer, with no special case for adding it as well", () => {
    const before = { ...none, hosts: [elsewhere()], said: true };
    expect(stageOf(before)).toBe("waiting");
    expect(stageOf({ ...before, hosts: [elsewhere(), chrome("ready", "Studio")] })).toBe("connected");
  });

  it("is not moved by the Mac's own link, which is not a Chrome", () => {
    expect(stageOf({ ...none, hosts: [mac] })).toBe("add");
  });

  it("is connected whatever was said or whether Chrome is found: this computer's Chrome in the account is the truth", () => {
    expect(stageOf({ chromeInstalled: false, hosts: [chrome("ready")], links: [], said: false, machine: ME })).toBe("connected");
  });
});

describe("elsewhereOf", () => {
  it("names the computer an online Chrome of the account runs on when none is on this one", () => {
    expect(elsewhereOf({ ...none, hosts: [elsewhere("ready", "MacBook Air")] })).toEqual({ name: "MacBook Air" });
    // a Chrome that says no computer may be this one, but this computer has none connected: it is said where it is
    expect(elsewhereOf({ ...none, hosts: [unknown("ready", "MacBook Air")] })).toEqual({ name: "MacBook Air" });
  });

  it("takes the name Devices holds for the link (the person's rename) before the host's own", () => {
    const host = { ...elsewhere("ready", "Bison"), hostId: "g1" };
    expect(elsewhereOf({ ...none, hosts: [host], links: [{ label: "Studio", id: "g1" }] })).toEqual({ name: "Studio" });
  });

  it("has no name to give when the label only says the system, or none", () => {
    expect(elsewhereOf({ ...none, hosts: [elsewhere("ready", "Mac")] })).toEqual({ name: undefined });
    expect(elsewhereOf({ ...none, hosts: [elsewhere("ready", null)] })).toEqual({ name: undefined });
  });

  it("is nothing when this computer has its own Chrome, when the other is closed, or when there is none", () => {
    expect(elsewhereOf({ ...none, hosts: [elsewhere(), chrome("ready")] })).toBeUndefined();
    expect(elsewhereOf({ ...none, hosts: [elsewhere(), chrome("offline")] })).toBeUndefined();
    expect(elsewhereOf({ ...none, hosts: [elsewhere("offline")] })).toBeUndefined();
    expect(elsewhereOf(none)).toBeUndefined();
    expect(elsewhereOf({ ...none, hosts: [mac] })).toBeUndefined();
  });

  it("is nothing while this computer's own id is not known: whether a Chrome is elsewhere cannot be said", () => {
    expect(elsewhereOf({ links: [], hosts: [elsewhere()] })).toBeUndefined();
  });
});

describe("connectedName", () => {
  it("names the Chrome by the computer the person named at pairing, from the host or from Devices", () => {
    expect(connectedName({ hosts: [chrome("ready", "Work laptop")], links: [] })).toBe("Chrome on Work laptop");
    expect(connectedName({ hosts: [chrome("offline", null)], links: [{ label: "Studio" }] })).toBe("Chrome on Studio");
    expect(connectedName({ hosts: [], links: [] })).toBe("Your Chrome");
    // the person's rename (Devices' record for the link whose grant id is the host's) wins over the grant's label on the host
    const host = { ...chrome("ready", "Bison"), hostId: "grant-1" };
    expect(connectedName({ hosts: [host], links: [{ label: "Studio", id: "grant-1" }] })).toBe("Chrome on Studio");
    // a link of another grant is not this host's, whatever its label says
    expect(connectedName({ hosts: [host], links: [{ label: "Studio", id: "grant-2" }] })).toBe("Chrome on Bison");
  });

  it("names this computer's Chrome, never another computer's", () => {
    expect(connectedName({ ...none, hosts: [elsewhere("ready", "MacBook Air"), chrome("ready", "Studio")] })).toBe("Chrome on Studio");
    expect(connectedName({ ...none, hosts: [elsewhere("ready", "MacBook Air")] })).toBe("Your Chrome");
  });
});

describe("chromeIsHere", () => {
  const on = (machine?: string, state: "ready" | "offline" = "ready") =>
    ({ platform: "chrome", state, label: "Work laptop", ...(machine === undefined ? {} : { machine }) }) as ChromeFacts["hosts"][number];
  it("is true only for a Chrome whose host says this computer's id, online or away", () => {
    expect(chromeIsHere({ hosts: [on("m1")], machine: "m1" })).toBe(true);
    expect(chromeIsHere({ hosts: [on("m1", "offline")], machine: "m1" })).toBe(true);
    // another computer's Chrome, with an id of its own
    expect(chromeIsHere({ hosts: [on("m2")], machine: "m1" })).toBe(false);
    // not known: a host with no id, or this computer's app not linked yet, is never taken for this computer
    expect(chromeIsHere({ hosts: [on()], machine: "m1" })).toBe(false);
    expect(chromeIsHere({ hosts: [on("m1")] })).toBe(false);
    expect(chromeIsHere({ hosts: [mac], machine: "m1" })).toBe(false);
  });
});

describe("installOf", () => {
  it("says which applies: the store page where there is one, else adding it by hand", () => {
    expect(installOf("https://chromewebstore.google.com/detail/sylo/abc")).toEqual({ kind: "store", url: "https://chromewebstore.google.com/detail/sylo/abc" });
    // a build with no store page falls back to adding it by hand
    expect(installOf(null)).toEqual({ kind: "unpacked" });
  });

  it("sends the person to the Sylo item in the Chrome Web Store", () => {
    expect(STORE_URL).toBe("https://chromewebstore.google.com/detail/ibjjkpklpgadghnpbgffdbbhclipigfl");
    expect(installOf()).toEqual({ kind: "store", url: STORE_URL });
  });

  it("names staging's own item for a local and a staging build", () => {
    for (const environment of ["staging", "local", "", undefined]) {
      expect(storeUrlFor(environment), String(environment)).toBe("https://chromewebstore.google.com/detail/ibjjkpklpgadghnpbgffdbbhclipigfl");
    }
  });

  it("names the public item's page for a production build, never staging's, and none for a name no environment has", () => {
    expect(storeUrlFor("production")).toBe("https://chromewebstore.google.com/detail/jlbpfmfleabadilfbkchjbcnpmpmikco");
    expect(storeUrlFor("preview")).toBeNull();
  });
});

describe("the words", () => {
  const words = allWords();

  it("never name what the extension does underneath", () => {
    for (const line of words) expect(line, line).not.toMatch(/\b(cdp|debugger|debugging|devtools|protocol|automation|puppeteer)\b/i);
  });

  it("are short: two lines at most", () => {
    for (const line of words) expect(line.length, line).toBeLessThanOrEqual(110);
  });

  it("invite in three lines, one idea each: the signed-in sites, the sites that block the cloud browser, the wait at payments and sign-ins", () => {
    expect(CHROME.why.signedIn("your Sylo")).toContain("sites you're already signed in to");
    expect(CHROME.why.blocked).toContain("block the cloud browser");
    expect(CHROME.why.blocked).toContain("Your own Chrome gets through");
    expect(CHROME.why.waits).toContain("payments and sign-ins");
    expect(CHROME.recommended).toBe("Recommended");
  });

  it("never name the being as an agent, assistant or bot, and use no em dash", () => {
    for (const line of words) expect(line, line).not.toMatch(/\b(agent|assistant|bot)\b|—/i);
  });

  it("never ask for a scan on this computer: a code Chrome shows is typed", () => {
    expect(CHROME.code.line).toContain("type the code");
    expect(CHROME.code.line).toContain("Don't scan it on this computer");
    expect(words.join(" ")).not.toMatch(/\bscan (this|the) (qr|code)\b/i);
  });

  it("promise no ask and no wait where the computer can't start the ask by itself: the code leads", () => {
    expect(CHROME.waiting.code.lede).toContain("type the code");
    expect(CHROME.store.afterCode).toContain("type the code");
    expect(`${CHROME.waiting.code.lede} ${CHROME.store.afterCode} ${CHROME.waiting.steps.click} ${CHROME.waiting.steps.type}`).not.toMatch(
      /no code|asks|by itself|this mac/i,
    );
    // the ask's own lines are only where it can happen, and never promise a number of seconds
    expect(CHROME.waiting.steps.openSub).not.toMatch(/second/i);
    expect(words.join(" ")).not.toMatch(/this mac/i);
  });

  it("say where it is connected, quietly, in the other computer's own name", () => {
    expect(CHROME.elsewhere("MacBook Air")).toBe("Connected on MacBook Air");
    expect(CHROME.elsewhere(undefined)).toBe("Connected on another computer");
  });

  it("tell the person to turn Sylo on when it is added but off", () => {
    expect(CHROME.store.off).toContain("turned off");
    expect(CHROME.store.off).toContain("chrome://extensions");
  });

  it("say the skip, and that it can be done later", () => {
    expect(CHROME.later).toBe("You can add it later in Settings");
    expect(words).toContain(CHROME.skip);
  });

  it("say how it is added by hand, in order", () => {
    expect(CHROME.unpacked.steps).toHaveLength(3);
    expect(CHROME.unpacked.steps[0]).toContain("chrome://extensions");
  });

  it("point at the folder the app keeps when it has one, in the same three steps", () => {
    expect(CHROME.unpacked.stepsHere).toHaveLength(3);
    expect(CHROME.unpacked.stepsHere[0]).toBe(CHROME.unpacked.steps[0]);
    expect(CHROME.unpacked.stepsHere[2]).toContain("folder below");
  });
});

describe("the permission list's Browser access row", () => {
  it("is done once the extension is paired, even with Chrome closed", () => {
    expect(browserRowOf("connected")).toBe("done");
    expect(browserRowOf("away")).toBe("done");
  });

  it("offers Connect once it is added, and Add before that", () => {
    expect(browserRowOf("waiting")).toBe("connect");
    expect(browserRowOf("add")).toBe("add");
    expect(browserRowOf("no-chrome")).toBe("add");
  });

  it("is never done for a Chrome on another computer: this computer is then still to set up", () => {
    const facts = { ...none, hosts: [elsewhere()] };
    expect(browserRowOf(stageOf(facts))).toBe("add");
    expect(browserRowOf(stageOf({ ...facts, hosts: [unknown()] }))).toBe("add");
    expect(browserRowOf(stageOf({ ...facts, hosts: [chrome("ready")] }))).toBe("done");
  });
});

describe("where the extension's code is shown", () => {
  it("is the pairing link's route once the app is open", () => {
    expect(routeForCode(true, "done", undefined, true)).toBe(PAIRING_LINK_PATH);
  });

  it("is setup's Chrome page while the walk is at the computer's pages, which the router's gate leaves open", () => {
    expect(routeForCode(false, "where", "waiting", true)).toBe(CHROME_SETUP_PATH);
    expect(routeForCode(false, "where", "add", true)).toBe(CHROME_SETUP_PATH);
    expect(CHROME_SETUP_PATH.startsWith("/where/")).toBe(true);
  });

  it("is nowhere yet before the walk reaches the computer's pages: the code waits and the person is not moved", () => {
    for (const step of ["arrival", "sign-in", "keys", "kit", "name", "egg", "guide", "consent"]) {
      expect(routeForCode(false, step, "waiting", true)).toBeNull();
    }
  });

  it("is nowhere when the Chrome page cannot take it: this computer's own Chrome already connected, a stage not known, or a build with no page", () => {
    expect(routeForCode(false, "where", "connected", true)).toBeNull();
    expect(routeForCode(false, "where", "away", true)).toBeNull();
    expect(routeForCode(false, "where", undefined, true)).toBeNull();
    expect(routeForCode(false, "where", "waiting", false)).toBeNull();
  });
});
