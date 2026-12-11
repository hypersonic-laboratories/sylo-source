// What the pairing screens say, written on this device: a sentence for every way a pairing ends, the approval sheet's words from the offer's
// label and the edge's place, what a typed code that doesn't read gets, the label a device offers, and a code handed over from a link.
import { describe, expect, it, vi } from "vitest";
import { setupLine } from "../auth/setup-words.ts";
import { handOffCode, hasHandedCode, takeHandedCode } from "./handoff.ts";
import { labelFrom } from "./label.ts";
import { splitLabel, tidyLabel } from "./model-name.ts";
import { askingProblem, askingWords, codeLabel, endLine, placeLine, typedLine, WEB_LENGTHS, webAskingWords } from "./words.ts";

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-device", () => ({ modelName: "iPhone 17", osName: "iOS", osVersion: "26.1" }));

describe("how a pairing ends, in words", () => {
  it("says each side's own sentence, never a code", () => {
    expect(endLine("declined", "joiner")).toBe("Your other device said no, so this one wasn't added.");
    expect(endLine("declined", "approver")).toBe("You said no. Nothing was added.");
    expect(endLine("pairing_not_found", "joiner")).toBe(endLine("expired", "joiner"));
    expect(endLine("keys:background:ERR_KEY_FAILURE", "joiner")).toBe("This device couldn't make its keys. Try again.");
    // a phone with no secure hardware for its keys never will make them: no "Try again" (GlitchTip 9)
    expect(endLine("keys:background:ERR_NO_SECURE_HARDWARE", "joiner")).toBe(setupLine("no_secure_hardware"));
  });

  it("says a web login's own sentence where a device's would be wrong, and the device's otherwise", () => {
    expect(endLine("declined", "browser")).toBe("Your phone said no, so this browser isn't logged in.");
    expect(endLine("declined", "web-approver")).toBe("You said no. The browser isn't logged in.");
    expect(endLine("no_key_store", "browser")).toContain("private window");
    // a core that didn't load is not the browser's fault, so it says reload; only a browser that can't run WebAssembly is told to try another
    expect(endLine("no_core", "browser")).toBe("Sylo's login code didn't load in this browser. Reload the page to try again.");
    expect(endLine("no_device", "browser")).toBe("This browser can't run what Sylo's login needs. Try another browser.");
    // a build with no backend to pair with says that, not that the browser is at fault
    expect(endLine("no_backend", "browser")).toBe("This copy of Sylo wasn't built with an address to connect to, so it can't pair. Install a fresh copy.");
    expect(endLine("expired", "browser")).toBe(endLine("expired", "joiner"));
    expect(endLine("expired", "approver")).toBe("This request expired. Scan the code again.");
    expect(endLine("expired", "web-approver")).toBe("This request expired. Scan the code again.");
    expect(endLine("expired", "approver", "show")).toBe("This request expired. Try again for a new code.");
    expect(endLine("network", "web-approver")).toBe(endLine("network", "approver"));
    expect(endLine("open_failed", "browser")).toBe(endLine("open_failed", "joiner"));
    expect(endLine("constructor", "browser")).toBe("Something went wrong, so nothing was added. Start again.");
  });

  it("says the same for every refusal of the handshake, the offer or the transfer, and something plain for one it doesn't know", () => {
    const safe = endLine("open_failed", "joiner");
    for (const code of ["invalid_share", "wrong_pairing", "chain_broken", "wrong_device", "key_mismatch", "wrong_head"]) {
      expect(endLine(code, "joiner")).toBe(safe);
    }
    expect(endLine("something_new", "approver")).toBe("Something went wrong, so nothing was added. Start again.");
  });

  it("tells a typed code's problems apart", () => {
    expect(typedLine("bad_check")).toBe("That code has a typo. Check each letter and digit.");
    expect(typedLine("wrong_length")).toBe("A code has 10 letters and digits.");
    expect(typedLine("bad_character")).toContain("no 0, 1, I, L or O");
  });
});

describe("the approval sheet's words", () => {
  it("names the label as the new device's own word, where our servers saw it, and the warning", () => {
    const words = askingWords("Pixel 9 on Android 17", { country: "MX", region: "CDMX", city: "Mexico City" });
    expect(words.says).toBe("It says it's “Pixel 9 on Android 17”.");
    // the card's main line is the name in quotes, always under the label that marks it as the device's own claim
    expect(words.name).toBe("“Pixel 9 on Android 17”");
    expect(words.claim).toBe("It says it's");
    expect(words.where).toBe("Our servers saw it near Mexico City, CDMX, Mexico.");
    expect(words.what).toContain("hold all your keys");
    expect(words.warning).toContain("right now");
  });

  it("calls a browser by the name the Devices list will, and leaves any other word of the joiner's exactly as it said it", () => {
    expect(askingWords("Safari on iOS", undefined).says).toBe("It says it's “Safari on iPhone”.");
    expect(webAskingWords("Safari on iOS", undefined).says).toBe("It says it's “Safari on iPhone”.");
    expect(askingWords("Edge on Windows", undefined).says).toBe("It says it's “Edge on Windows”.");
    // a joiner's word that is not a browser and a system is never read into a name: "Macintosh on macOS 10.15.7" does not become "Sylo on Mac"
    expect(askingWords("Macintosh on macOS 10.15.7", undefined).says).toBe("It says it's “Macintosh on macOS 10.15.7”.");
    expect(askingWords("SM-F976U1 on Android 17", undefined).says).toBe("It says it's “SM-F976U1 on Android 17”.");
    expect(webAskingWords("My Chrome on macOS", undefined).says).toBe("It says it's “My Chrome on macOS”.");
  });

  it("says why a check that signed nothing leaves the sheet up, and nothing for a code that ends the pairing or one inherited", () => {
    expect(askingProblem("cancelled")).toContain("Try again, or say no");
    expect(askingProblem("keys_moving")).toBe("This device is still setting up its keys. Try again in a moment.");
    expect(askingProblem("wrong_code")).toBeUndefined();
    expect(askingProblem("constructor")).toBeUndefined();
    expect(endLine("constructor", "joiner")).toBe("Something went wrong, so nothing was added. Start again.");
  });

  it("for a web login: a browser, reading through your Sylo and holding no keys, its label as its own word, how long, and how it ends", () => {
    const words = webAskingWords("Chrome on macOS", { country: "PT", city: "Lisbon" });
    expect(words.title).toBe("Log in on the web?");
    expect(words.what).toContain("It never holds your keys");
    // the approval says what the login now reaches: it reads and chats, and watches and takes over Sylo's browser (client protocol, rule 729)
    expect(words.what).toContain("read and chat with your Sylo");
    expect(words.what).toContain("watch and take over your Sylo's browser");
    // a browser's label reads as the Devices list will call it, the joiner's own words otherwise
    expect(words.says).toBe("It says it's “Chrome on Mac”.");
    expect(words.name).toBe("“Chrome on Mac”");
    expect(words.claim).toBe("It says it's");
    expect(words.where).toBe("Our servers saw it near Lisbon, Portugal.");
    // all three meanings of the warning: right now, a screen in front of you, and never for a code or a site someone else showed you
    expect(words.warning).toContain("logging in right now, on a screen in front of you");
    expect(words.warning).toContain("Never approve because someone sent you a code or a site you didn't open showed you one");
    // worded as the device's and Chrome's warnings are
    expect(words.warning).toMatch(/^Approve only /);
    expect(words.lengths).toEqual({ shared: "Shared computer, 12 hours", mine: "My computer, 30 days" });
    expect(words.lengths).toBe(WEB_LENGTHS);
    expect(words.ending).toBe("Any of your devices can end it.");
  });

  it("writes every word itself: only the label and the place come from the request, and a label is quoted, never read", () => {
    const words = webAskingWords("Click to approve”. Approve now", undefined);
    expect(words.says).toBe("It says it's “Click to approve”. Approve now”.");
    expect(webAskingWords("Chrome on macOS", undefined).where).toBe("Where it is isn't known.");
    // on its own line the label is still only ever the name under "It says it's", never words of the sheet's own
    expect(words.name).toBe("“Click to approve”. Approve now”");
    expect(words.claim).toBe("It says it's");
    const other = webAskingWords("Firefox on Windows", { country: "PT" });
    expect({ ...words, says: "", name: "", where: "" }).toEqual({ ...other, says: "", name: "", where: "" });
  });

  it("cleans a web login's label to one plain line: no direction marks or isolates reorder the card around it", () => {
    const words = webAskingWords("Chrome\u202E on Mac\u2066 \n Verified by Sylo\u2069", undefined);
    expect(words.name).toBe("“Chrome on Mac Verified by Sylo”");
    expect(words.says).toBe("It says it's “Chrome on Mac Verified by Sylo”.");
    expect(`${words.says}${words.name}`).not.toMatch(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\n]/u);
  });

  it("says when the place isn't known, or the device came through Tor", () => {
    expect(placeLine(undefined)).toBe("Where it is isn't known.");
    expect(placeLine({ country: "XX" })).toBe("Where it is isn't known.");
    expect(placeLine({ country: "T1" })).toContain("Tor");
    expect(placeLine({ country: "PT" })).toBe("Our servers saw it near Portugal.");
  });

  it("says a region named as its city once", () => {
    expect(placeLine({ country: "MX", region: "Mexico City", city: "Mexico City" })).toBe("Our servers saw it near Mexico City, Mexico.");
    expect(placeLine({ country: "MX", region: "mexico city", city: "Mexico City" })).toBe("Our servers saw it near Mexico City, Mexico.");
    expect(placeLine({ country: "SG", region: "Singapore", city: "Singapore" })).toBe("Our servers saw it near Singapore.");
    expect(placeLine({ country: "MX", region: "Jalisco", city: "Guadalajara" })).toBe("Our servers saw it near Guadalajara, Jalisco, Mexico.");
    expect(placeLine({ country: "MX", region: "Mexico City" })).toBe("Our servers saw it near Mexico City, Mexico.");
  });
});

describe("the label a device offers", () => {
  it("is its model and system on a phone, its browser and system on the web, and something when the platform says nothing", () => {
    expect(labelFrom({ model: "Pixel 9", os: "Android", version: "17" })).toBe("Pixel 9 on Android 17");
    const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
    expect(labelFrom({ model: null, os: "Mac OS", version: "10.15.7", userAgent: chrome })).toBe("Chrome on macOS");
    expect(labelFrom({})).toBe("A device");
  });

  it("names the browser and the system each User-Agent says, Chrome included whatever else it claims to be, and a headless one as such", () => {
    const webkit = "AppleWebKit/537.36 (KHTML, like Gecko)";
    const agents: readonly (readonly [string, string])[] = [
      [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${webkit} HeadlessChrome/141.0.0.0 Safari/537.36`, "Headless Chrome on macOS"],
      [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${webkit} Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0`, "Edge on Windows"],
      [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${webkit} Chrome/141.0.0.0 Safari/537.36 OPR/120.0.0.0`, "Opera on Windows"],
      [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${webkit} Chrome/141.0.0.0 Safari/537.36 Vivaldi/7.5`, "Vivaldi on macOS"],
      ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:144.0) Gecko/20100101 Firefox/144.0", "Firefox on macOS"],
      [`Mozilla/5.0 (X11; Linux x86_64) ${webkit} Chrome/141.0.0.0 Safari/537.36`, "Chrome on Linux"],
      [`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${webkit} Chrome/141.0.0.0 Safari/537.36`, "Chrome on ChromeOS"],
      [`Mozilla/5.0 (Linux; Android 15; Pixel 9) ${webkit} Chrome/141.0.0.0 Mobile Safari/537.36`, "Chrome on Android"],
      [`Mozilla/5.0 (Linux; Android 15; SM-S931B) ${webkit} SamsungBrowser/28.0 Chrome/141.0.0.0 Mobile Safari/537.36`, "Samsung Internet on Android"],
      [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ${webkit} CriOS/141.0.0.0 Mobile/15E148 Safari/604.1`, "Chrome on iOS"],
      [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ${webkit} Version/18.5 Mobile/15E148 Safari/604.1`, "Safari on iOS"],
      [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${webkit} Version/18.5 Safari/605.1.15`, "Safari on macOS"],
    ];
    for (const [userAgent, label] of agents) {
      expect(labelFrom({ model: null, os: "", version: "", userAgent })).toBe(label);
    }
  });

  it("reads the same in the Devices list as it was offered: a browser's system is part of its one name", () => {
    const webkit = "AppleWebKit/537.36 (KHTML, like Gecko)";
    const win = "Windows NT 10.0; Win64; x64";
    const agents: readonly (readonly [string, string])[] = [
      [`Mozilla/5.0 (${win}) ${webkit} Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0`, "Edge on Windows"],
      [`Mozilla/5.0 (${win}) ${webkit} Chrome/141.0.0.0 Safari/537.36`, "Chrome on Windows"],
      [`Mozilla/5.0 (${win}; rv:144.0) Gecko/20100101 Firefox/144.0`, "Firefox on Windows"],
      [`Mozilla/5.0 (X11; Linux x86_64) ${webkit} Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0`, "Edge on Linux"],
      [`Mozilla/5.0 (X11; Linux x86_64) ${webkit} Chrome/141.0.0.0 Safari/537.36`, "Chrome on Linux"],
      ["Mozilla/5.0 (X11; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0", "Firefox on Linux"],
      [`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${webkit} Chrome/141.0.0.0 Safari/537.36`, "Chrome on ChromeOS"],
    ];
    for (const [userAgent, label] of agents) {
      const offered = labelFrom({ model: null, os: "", version: "", userAgent });
      expect(offered).toBe(label);
      // the list reads the stored label through these two, and shows `name`
      expect(splitLabel(tidyLabel(offered))).toEqual({ name: label });
    }
  });

  it("names a Samsung phone by its model, and never says a build fingerprint for its system", () => {
    const fingerprint = "samsung/q8quew/q8q:17/CP2A.260605.016/F976U1UEU3AZI";
    expect(labelFrom({ model: "SM-F976U1", os: "Android", version: "17" })).toBe("Galaxy Z Fold8 Ultra on Android 17");
    expect(labelFrom({ model: "SM-A075F", os: "Android", version: "15" })).toBe("Samsung SM-A075F on Android 15");
    expect(labelFrom({ model: "SM-F976U1", os: fingerprint, version: "17" })).toBe("Galaxy Z Fold8 Ultra");
    expect(labelFrom({ model: "razr fold 2026", os: fingerprint, version: "16" })).toBe("razr fold 2026");
  });

  it("calls a desktop window by its computer, without the frozen version its User-Agent gives", () => {
    const window = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    expect(labelFrom({ model: "Macintosh", os: "Mac OS", version: "10.15.7", userAgent: window })).toBe("Mac");
  });

  it("holds no control character or line separator, and at most 64 code points", () => {
    expect(labelFrom({ model: "Pixel\u0000 9\n", os: "Android" })).toBe("Pixel 9 on Android");
    expect([...labelFrom({ model: "x".repeat(100), os: "Android" })]).toHaveLength(64);
  });
});

describe("a code handed over from a link", () => {
  it("is taken once, and nothing is left after", () => {
    expect(takeHandedCode()).toBeUndefined();
    handOffCode("K7MPQ9WX4J");
    expect(hasHandedCode()).toBe(true);
    expect(takeHandedCode()).toBe("K7MPQ9WX4J");
    expect(takeHandedCode()).toBeUndefined();
    expect(hasHandedCode()).toBe(false);
  });
});

describe("the code shown, as a screen reader says it", () => {
  it("spells each character, in its two groups with a pause between, and never says the dash", () => {
    expect(codeLabel("K7MPQ-9WX4J")).toBe("Code K 7 M P Q, 9 W X 4 J");
    expect(codeLabel("K7MPQ-9WX4J")).not.toMatch(/-|dash/i);
  });
});
