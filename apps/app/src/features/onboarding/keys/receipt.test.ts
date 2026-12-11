// What the Keys step says is true of the keys, on each platform's custody as src/core reports it (core/device/app-device.ts `Custody`): the
// device key where it truly lives, the key an approval asks with under its true name, and nothing that doesn't exist (no Passkey, no claim
// that nobody can ever read anything).
import { describe, expect, it } from "vitest";

import type { Custody } from "../../../core/device/app-device";
import { type KeysPlace, keysTruth, keyWhere, presenceRow, seconds } from "./receipt";
import { forgeStatus, headingFor } from "./words";

const IPHONE: KeysPlace = { os: "ios", family: "iPhone", desktop: false, biometry: "Face ID" };
const ANDROID: KeysPlace = { os: "android", family: "phone", desktop: false, biometry: null };
const BROWSER: KeysPlace = { os: "web", family: "browser", desktop: false, biometry: null };
const DESKTOP: KeysPlace = { os: "web", family: "browser", desktop: true, biometry: null };

const platform = (level: "secure-enclave" | "strongbox" | "tee" | "software" | undefined, approvals: Custody["approvals"]): Custody => ({
  keys: { kind: "platform", level },
  approvals,
  movable: false,
});
const DEV: Custody = { keys: { kind: "dev" }, approvals: "none", movable: false };

describe("where the device key lives", () => {
  it.each([
    ["an iPhone's Secure Enclave", platform("secure-enclave", "biometric"), IPHONE, "In this iPhone's Secure Enclave."],
    ["an iPad's", platform("secure-enclave", "biometric"), { ...IPHONE, family: "iPad" }, "In this iPad's Secure Enclave."],
    ["Android's StrongBox", platform("strongbox", "biometric"), ANDROID, "In this phone's StrongBox chip."],
    ["Android's TEE", platform("tee", "passcode"), ANDROID, "In this phone's secure hardware."],
    // a device kept before its level was recorded: the platform's key store, but nothing said it is the hardware, so no claim that it is
    ["a device kept before the level was", platform(undefined, "passcode"), ANDROID, "In this phone's key store."],
    ["an iPhone's kept before the level was", platform(undefined, "biometric"), IPHONE, "In this iPhone's key store."],
    ["a simulator's", platform("software", "passcode"), IPHONE, "In software, as a simulator or emulator keeps them."],
    ["the web's", DEV, BROWSER, "In this browser's storage, in software."],
    ["the desktop window's", DEV, DESKTOP, "In this app's storage on this computer, in software."],
    ["a phone build without the key module", DEV, IPHONE, "In software on this iPhone."],
    ["a device not read", undefined, IPHONE, "On this iPhone."],
  ] as const)("%s", (_, custody, place, where) => {
    expect(keyWhere(custody, place)).toBe(where);
  });
});

describe("what an approval asks with", () => {
  it("names the biometric truly: Face ID or Touch ID as iOS says, both where it didn't, a fingerprint or face on Android", () => {
    expect(presenceRow(platform("secure-enclave", "biometric"), IPHONE).title).toBe("Face ID");
    expect(presenceRow(platform("secure-enclave", "biometric"), { ...IPHONE, biometry: "Touch ID" }).title).toBe("Touch ID");
    // useBiometryName's neutral phrase before it answers is never taken for a name
    expect(presenceRow(platform("secure-enclave", "biometric"), { ...IPHONE, biometry: "your device" }).title).toBe("Face ID or Touch ID");
    expect(presenceRow(platform("strongbox", "biometric"), ANDROID).title).toBe("Fingerprint or face");
    // expo-local-authentication says "Face ID" for a face on Android too: it is never shown there
    expect(presenceRow(platform("strongbox", "biometric"), { ...ANDROID, biometry: "Face ID" }).title).toBe("Fingerprint or face");
  });

  it("names the passcode or screen lock where no biometric asks", () => {
    expect(presenceRow(platform("secure-enclave", "passcode"), IPHONE)).toMatchObject({ title: "Passcode", receipt: "Approvals: this device's passcode." });
    expect(presenceRow(platform("tee", "passcode"), ANDROID)).toMatchObject({ title: "Screen lock", receipt: "Approvals: your PIN, pattern or password." });
  });

  it("says plainly that nothing is asked where nothing is: a browser, the desktop window, a simulator's software key", () => {
    expect(presenceRow(DEV, BROWSER)).toMatchObject({ title: "No extra check", line: "This browser signs approvals without asking." });
    expect(presenceRow(DEV, DESKTOP)).toMatchObject({ title: "No extra check", line: "This computer signs approvals without asking." });
    expect(presenceRow(platform("software", "passcode"), IPHONE)).toMatchObject({ receipt: "Approvals: signed with no check." });
    // a phone's old dev device, still to move into its hardware
    expect(presenceRow({ ...DEV, movable: true }, IPHONE).line).toBe("Wait until its keys are in its secure hardware.");
  });
});

describe("no claim stronger than the device reports", () => {
  it("names no hardware where the device reported none", () => {
    for (const place of [IPHONE, ANDROID, BROWSER, DESKTOP]) {
      for (const custody of [platform(undefined, "biometric"), platform("software", "passcode"), DEV, undefined]) {
        expect(keyWhere(custody, place)).not.toMatch(/Secure Enclave|StrongBox|secure hardware|chip/);
      }
    }
  });

  it("says nothing is asked before an approval only where nothing is, and that something is only where the device said what", () => {
    // a device not read: nothing known of what an approval asks for, on the web (where nothing asks) or a phone alike
    for (const place of [IPHONE, ANDROID, BROWSER, DESKTOP]) {
      const row = presenceRow(undefined, place);
      expect([row.line, row.receipt].join(" ")).not.toMatch(/\basked\b|asks|Face ID|Touch ID|fingerprint|passcode/i);
    }
  });
});

describe("the receipt and the explainer", () => {
  it("heads the receipt by where it was made, and names the Kit as next on a first device and as what added a second", () => {
    expect(keysTruth(platform("secure-enclave", "biometric"), "start", IPHONE)).toMatchObject({
      made: "Made on this iPhone",
      kit: { line: "Next: 24 words, in case you lose this iPhone." },
    });
    expect(keysTruth(DEV, "start", BROWSER)).toMatchObject({ made: "Made in this browser", kit: { line: "Next: 24 words, in case you lose this device." } });
    expect(keysTruth(DEV, "start", DESKTOP).made).toBe("Made on this computer");
    expect(keysTruth(platform("strongbox", "biometric"), "join", ANDROID).kit.line).toBe("Your 24 words added this phone to your account.");
  });

  it("never says the words added a device your other device added", () => {
    const truth = { kind: "made", how: "pair", custody: platform("strongbox", "biometric"), fresh: true } as const;
    const t = keysTruth(truth.custody, "pair", ANDROID);
    const said = [t.kit.title, t.kit.line, ...["explain", "forge", "done"].flatMap((phase) => Object.values(headingFor(phase as "done", truth, t.lost)))];
    expect(said.join(" ")).not.toMatch(/words|Emergency Kit/i);
    expect(t.kit.line).toBe("Added this phone to your account.");
    expect(headingFor("done", truth, t.lost).lede).toBe("Your other device added this one to your account.");
    expect(headingFor("forge", truth, t.lost).lede).toBe("Made on this device as it joined your account.");
  });

  it("never names a passkey, the pod, or a promise the architecture documents as its limit, on any platform or beat", () => {
    const custodies = [platform("secure-enclave", "biometric"), platform("strongbox", "passcode"), platform("software", "passcode"), DEV, undefined];
    const words: string[] = [];
    for (const custody of custodies) {
      for (const place of [IPHONE, ANDROID, BROWSER, DESKTOP]) {
        for (const how of ["start", "join", "pair"] as const) {
          const t = keysTruth(custody, how, place);
          words.push(t.made, t.key.title, t.key.line, t.key.where, t.presence.title, t.presence.line, t.presence.receipt, t.kit.title, t.kit.line);
          const truth = { kind: "made", how, custody, fresh: true } as const;
          for (const phase of ["explain", "forge", "done"] as const) words.push(...Object.values(headingFor(phase, truth, t.lost)));
        }
      }
    }
    for (const truth of [{ kind: "making" }, { kind: "failed", line: null, canRetry: true }, { kind: "failed", line: "x", canRetry: true }] as const) {
      words.push(...Object.values(headingFor("forge", truth, "iPhone")), forgeStatus(truth, false) ?? "", forgeStatus(truth, true) ?? "");
    }
    for (const line of words) {
      expect(line).not.toMatch(/passkey|\bpod\b|including us|not even us|nobody/i);
    }
    // no paragraph under the first heading: the three rows say it, and nothing is promised about us
    expect(headingFor("explain", { kind: "making" }, "iPhone").lede).toBe("");
  });

  it("never says the keys are being made where the report says they aren't", () => {
    expect(forgeStatus({ kind: "failed", line: null, canRetry: true }, false)).toBeNull();
    expect(forgeStatus({ kind: "failed", line: null, canRetry: true }, true)).toBeNull();
    expect(forgeStatus({ kind: "failed", line: "x", canRetry: false }, true)).toBe("x");
    expect(headingFor("forge", { kind: "failed", line: null, canRetry: true }, "iPhone").title).toBe("Your keys aren’t ready.");
  });

  it("says how long in tenths of a second, whole seconds past ten, and never zero", () => {
    expect(seconds(340)).toBe("0.3 s");
    expect(seconds(1240)).toBe("1.2 s");
    expect(seconds(12_400)).toBe("12 s");
    // a browser's software keys take a few milliseconds: never "0.0 s"
    expect(seconds(12)).toBe("under 0.1 s");
    expect(seconds(-5)).toBe("under 0.1 s");
  });
});
