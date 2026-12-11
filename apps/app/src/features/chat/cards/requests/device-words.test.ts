// A Vault card names the device the person holds: "this phone" only on a phone, "this browser" on the web, "this computer" in the desktop app.
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("expo-local-authentication", () => ({
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
}));
vi.mock("react", () => ({ useEffect: () => undefined, useState: (value: unknown) => [value, () => undefined] }));

import type { SigninCard } from "../../../../core/vault/signin-core";
import type { Here } from "../../../../ui/useBiometryName";
import { biometryOf, hereOf, onHere, setsUp, withheldText } from "../../../../ui/useBiometryName";
import { noLinksLine, payNoCheck, payWithheldLine, refusedLine, signInNoCheck } from "./device-words";
import { liveFacts } from "./signin-facts";

const NO_BIO = biometryOf("android", [], 0);

/** Every line a card shows for a device that cannot make its check, for one device. */
function linesFor(here: Here): string[] {
  const os = here === "phone" ? "android" : "web";
  return [
    withheldText("no_check", NO_BIO, os, here),
    withheldText("passcode", NO_BIO, os, here),
    signInNoCheck(here),
    payNoCheck(here),
    payWithheldLine("no_check", "Sylo", NO_BIO, here),
    noLinksLine("example.com", here),
    refusedLine(here),
  ];
}

describe("which device a card speaks of", () => {
  it("is the phone on iOS and Android, the browser on the web, the Mac or other computer in the desktop window", () => {
    expect(hereOf("ios", false, undefined)).toBe("phone");
    expect(hereOf("android", false, undefined)).toBe("phone");
    expect(hereOf("web", false, undefined)).toBe("browser");
    expect(hereOf("web", true, "macos")).toBe("mac");
    expect(hereOf("web", true, "windows")).toBe("computer");
    expect(hereOf("web", true, "linux")).toBe("computer");
    expect([onHere("phone"), onHere("browser"), onHere("computer"), onHere("mac")]).toEqual([
      "on this phone",
      "in this browser",
      "on this computer",
      "on this computer",
    ]);
    expect([setsUp("phone"), setsUp("mac"), setsUp("computer"), setsUp("browser")]).toEqual([true, true, false, false]);
  });

  it("never says phone, fingerprint, face or Hello, and asks to set nothing up, on a line for a browser tab, Windows or Linux", () => {
    for (const here of ["browser", "computer"] as const) {
      for (const line of linesFor(here)) {
        expect(line).not.toMatch(/phone|fingerprint|face unlock|Face ID|Touch ID|Hello|set up/i);
      }
    }
    expect(withheldText("no_check", NO_BIO, "web", "browser")).toBe("Saved logins can’t be used in this browser. Sign in yourself here.");
    expect(withheldText("no_check", NO_BIO, "web", "computer")).toBe("Saved logins can’t be used on this computer. Sign in yourself here.");
    expect(signInNoCheck("browser")).toBe("Saved logins can’t be used in this browser. Sign in yourself.");
    expect(payWithheldLine("no_check", "Sylo", NO_BIO, "browser")).toContain("can’t be done in this browser");
    expect(payWithheldLine("no_check", "Sylo", NO_BIO, "computer")).toContain("can’t be done on this computer");
  });

  it("asks a Mac for Touch ID, on this computer, and never says phone or Face ID", () => {
    for (const line of linesFor("mac")) {
      expect(line).not.toMatch(/phone|Face ID/i);
    }
    expect(withheldText("no_check", NO_BIO, "web", "mac")).toBe("Saved logins need Touch ID set up on this computer.");
    expect(signInNoCheck("mac")).toBe("Set up Touch ID on this computer to use a saved login.");
    expect(payNoCheck("mac")).toBe("Set up Touch ID on this computer to pay with a card.");
    expect(payWithheldLine("no_check", "Sylo", NO_BIO, "mac")).toContain("needs Touch ID set up on this computer");
  });

  it("keeps a phone's lines as they were", () => {
    expect(withheldText("no_check", NO_BIO, "android", "phone")).toBe("Saved logins need a fingerprint or face unlock set up on this phone.");
    expect(withheldText("no_check", biometryOf("ios", [1], 0), "ios", "phone")).toBe("Saved logins need Face ID or Touch ID set up on this phone.");
    expect(signInNoCheck("phone")).toMatch(/^Set up .* on this phone to use a saved login\.$/);
    expect(payNoCheck("phone")).toBe("Set up Face ID or a fingerprint on this phone to pay with a card.");
    expect(payWithheldLine("no_check", "Sylo", NO_BIO, "phone")).toBe(
      "Paying with a card from your Vault needs a fingerprint or face unlock set up on this phone. You can take control and pay yourself.",
    );
    expect(noLinksLine("example.com", "phone")).toBe("This phone doesn’t open sign-in links for example.com. Sign in yourself.");
    expect(refusedLine("phone")).toBe("This phone couldn’t check where this sign-in goes, so it won’t type anything. Sign in yourself.");
    expect(payWithheldLine("stopped", "Sylo", NO_BIO, "phone")).toContain("Paying is stopped");
  });
});

describe("the cards that show them", () => {
  it("a real sign-in card with no check to make says this browser on the web build, not this phone", () => {
    const facts = liveFacts({ problem: "no_check", offers: {} } as unknown as SigninCard);
    expect(facts.problem).toBe("Saved logins can’t be used in this browser. Sign in yourself.");
  });
});
