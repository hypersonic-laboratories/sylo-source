// The name of the check the phone asks for comes from what is enrolled, not from the sensors it has, and is the platform's own word.
import { describe, expect, it, vi } from "vitest";

const device = vi.hoisted(() => ({ types: [] as number[], level: 0, os: "android" }));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return device.os;
    },
  },
}));
vi.mock("expo-local-authentication", () => ({
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  supportedAuthenticationTypesAsync: async () => device.types,
  getEnrolledLevelAsync: async () => device.level,
}));
vi.mock("react", () => ({ useEffect: () => undefined, useState: (value: unknown) => [value, () => undefined] }));

import { biometryAsk, biometryOf, macBiometryOf, readBiometry, sentenceStart, withheldText } from "./useBiometryName.ts";

const FINGER = 1;
const FACE = 2;

describe("the biometric the phone asks for", () => {
  it("names nothing but the passcode on an Android phone with a face sensor and no face or fingerprint set up: no Face ID, and not enrolled", async () => {
    device.os = "android";
    device.types = [FACE];
    device.level = 1;
    await expect(readBiometry("android")).resolves.toEqual({ name: "your passcode", enrolled: false });
    device.level = 0;
    await expect(readBiometry("android")).resolves.toEqual({ name: "your passcode", enrolled: false });
  });

  it("uses Android's own words for what is set up, and never Face ID", () => {
    expect(biometryOf("android", [FACE], 3)).toEqual({ name: "face unlock", enrolled: true });
    expect(biometryOf("android", [FINGER], 3)).toEqual({ name: "your fingerprint", enrolled: true });
    expect(biometryOf("android", [FINGER, FACE], 3)).toEqual({ name: "your fingerprint or face", enrolled: true });
    // a weak-class face unlock is set up but is not one Sylo's keys take on Android, so it is not counted
    expect(biometryOf("android", [FACE], 2)).toEqual({ name: "your passcode", enrolled: false });
    expect(withheldText("no_check", biometryOf("android", [FACE], 2), "android")).not.toContain("was set up after Sylo");
  });

  it("uses Face ID and Touch ID on an iPhone, once one is set up", () => {
    expect(biometryOf("ios", [FACE], 2)).toEqual({ name: "Face ID", enrolled: true });
    expect(biometryOf("ios", [FINGER], 2)).toEqual({ name: "Touch ID", enrolled: true });
    expect(biometryOf("ios", [FACE], 1)).toEqual({ name: "your passcode", enrolled: false });
  });

  it("a phone with no sensor has none, whatever the level says", () => {
    expect(biometryOf("android", [], 3)).toEqual({ name: "your passcode", enrolled: false });
  });

  it("says what to set up in the platform's words, and starts a sentence with a capital", () => {
    expect(biometryAsk("ios")).toBe("Face ID or Touch ID");
    expect(biometryAsk("android")).toBe("a fingerprint or face unlock");
    expect(biometryAsk("android")).not.toMatch(/Face ID/);
    expect(sentenceStart("your fingerprint")).toBe("Your fingerprint");
  });
});

describe("the withheld line on the sign-in card", () => {
  it("on Android with a face sensor and nothing set up names no Face ID and makes no claim that anything was set up after Sylo", () => {
    const bio = biometryOf("android", [FACE], 1);
    for (const withheld of ["passcode", "no_check"] as const) {
      const line = withheldText(withheld, bio, "android");
      expect(line).toBe("Saved logins need a fingerprint or face unlock set up on this phone.");
      expect(line).not.toMatch(/Face ID|was set up after/);
    }
  });

  it("says a fingerprint or face set up after Sylo's keys were made, in the platform's own name for it", () => {
    expect(withheldText("no_check", biometryOf("android", [FINGER], 3), "android")).toBe(
      "Your fingerprint was set up after Sylo was on this phone, so saved logins can’t use it yet. Sign in yourself for now.",
    );
    expect(withheldText("passcode", biometryOf("ios", [FACE], 2), "ios")).toContain("Face ID was set up after Sylo");
  });

  it("asks an iPhone for Face ID or Touch ID, and says an unreadable Vault as it is", () => {
    expect(withheldText("no_check", biometryOf("ios", [FACE], 0), "ios")).toBe("Saved logins need Face ID or Touch ID set up on this phone.");
    expect(withheldText("unavailable", biometryOf("ios", [FACE], 2), "ios")).toBe("Your Vault can’t be opened right now.");
  });
});

describe("the words on a Mac's desktop window", () => {
  it("names Touch ID when the Mac's keys take it, and its password when they do not", () => {
    expect(macBiometryOf("available")).toEqual({ name: "Touch ID", enrolled: true });
    expect(macBiometryOf("not-enrolled")).toEqual({ name: "your Mac’s password", enrolled: false });
    expect(macBiometryOf("unavailable")).toEqual({ name: "your Mac’s password", enrolled: false });
  });

  it("never says phone, whatever the Mac's keys say and whatever the card withholds", () => {
    for (const bio of [macBiometryOf("available"), macBiometryOf("not-enrolled"), macBiometryOf("unavailable")]) {
      for (const withheld of ["passcode", "no_check", "unavailable", "offline"] as const) {
        expect(withheldText(withheld, bio, "web", "mac"), `${bio.name} ${withheld}`).not.toMatch(/phone/iu);
      }
    }
    expect(withheldText("no_check", macBiometryOf("unavailable"), "web", "mac")).toBe("Saved logins need Touch ID set up on this computer.");
    expect(withheldText("passcode", macBiometryOf("available"), "web", "mac")).toBe(
      "Touch ID was set up after Sylo was on this computer, so saved logins can’t use it yet. Sign in yourself for now.",
    );
  });

  it("says a browser tab, Windows and Linux can't use saved logins, never phone", () => {
    for (const here of ["browser", "computer"] as const) {
      expect(withheldText("no_check", { name: "your passkey", enrolled: false }, "web", here)).not.toMatch(/phone/iu);
    }
  });
});
