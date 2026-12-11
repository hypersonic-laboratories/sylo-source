import { describe, expect, it } from "vitest";
import type { BiometricCheck, PresenceClass } from "./keys.ts";
import { type CheckKeys, checkPerson } from "./person-check.ts";

function phone(presence: PresenceClass, answers: { biometric?: BiometricCheck; credential?: BiometricCheck | "absent" }): CheckKeys & { asked: string[] } {
  const asked: string[] = [];
  const keys: CheckKeys & { asked: string[] } = {
    asked,
    family: () => "platform",
    presence: () => presence,
    checkBiometric: async () => {
      asked.push("biometric");
      return answers.biometric ?? "unavailable";
    },
  };
  if (answers.credential !== "absent" && answers.credential !== undefined) {
    const said = answers.credential;
    keys.checkCredential = async () => {
      asked.push("credential");
      return said;
    };
  }
  return keys;
}

describe("the person's check before a secret is shown", () => {
  it("uses the biometric key, and nothing else, when it opens", async () => {
    const keys = phone("biometric", { biometric: "passed", credential: "passed" });
    expect(await checkPerson(keys, "Show", undefined)).toEqual({ ok: true });
    expect(keys.asked).toEqual(["biometric"]);
  });

  it("asks the phone's own check through the passcode key when the fingerprint came after the device was made", async () => {
    const keys = phone("passcode", { credential: "passed" });
    expect(await checkPerson(keys, "Show", undefined)).toEqual({ ok: true });
    expect(keys.asked).toEqual(["credential"]);
  });

  it("asks it too when the biometric key stopped opening, but not when the person cancelled the first check", async () => {
    const stopped = phone("biometric", { biometric: "unavailable", credential: "passed" });
    expect(await checkPerson(stopped, "Show", undefined)).toEqual({ ok: true });
    expect(stopped.asked).toEqual(["biometric", "credential"]);
    const cancelled = phone("biometric", { biometric: "cancelled", credential: "passed" });
    expect(await checkPerson(cancelled, "Show", undefined)).toEqual({ ok: false, code: "cancelled" });
    expect(cancelled.asked).toEqual(["biometric"]);
  });

  it("passkey_shows_through_credential: a check of the class passkey is the passcode key's, asked once, and never the biometric one", async () => {
    const keys = phone("passkey", { biometric: "passed", credential: "passed" });
    expect(await checkPerson(keys, "Show", undefined)).toEqual({ ok: true });
    expect(keys.asked).toEqual(["credential"]);
    expect(await checkPerson(phone("passkey", { credential: "absent" }), "Show", undefined)).toEqual({ ok: false, code: "passcode" });
  });

  it("shows nothing when the passcode key asks nobody, or this build has no credential check, or the person cancels it", async () => {
    expect(await checkPerson(phone("passcode", { credential: "unavailable" }), "Show", undefined)).toEqual({ ok: false, code: "passcode" });
    expect(await checkPerson(phone("passcode", { credential: "absent" }), "Show", undefined)).toEqual({ ok: false, code: "passcode" });
    expect(await checkPerson(phone("passcode", { credential: "cancelled" }), "Show", undefined)).toEqual({ ok: false, code: "cancelled" });
    expect(await checkPerson(phone("biometric", { biometric: "unavailable", credential: "absent" }), "Show", undefined)).toEqual({
      ok: false,
      code: "no_check",
    });
  });

  it("stops at a credential sheet that was shown and failed, rather than reading it as no check", async () => {
    expect(await checkPerson(phone("passcode", { credential: "failed" }), "Show", undefined)).toEqual({ ok: false, code: "failed" });
    const keys = phone("biometric", { biometric: "unavailable", credential: "failed" });
    expect(await checkPerson(keys, "Show", undefined)).toEqual({ ok: false, code: "failed" });
    expect(keys.asked).toEqual(["biometric", "credential"]);
  });

  it("stops at a biometric sheet that was shown and failed, without asking the passcode key a second time", async () => {
    const keys = phone("biometric", { biometric: "failed", credential: "passed" });
    expect(await checkPerson(keys, "Show", undefined)).toEqual({ ok: false, code: "failed" });
    expect(keys.asked).toEqual(["biometric"]);
  });
});
