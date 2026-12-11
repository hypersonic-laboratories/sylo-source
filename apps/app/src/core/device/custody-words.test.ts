import { describe, expect, it } from "vitest";
import { custodyWords } from "./custody-words.ts";

describe("custodyWords", () => {
  it("says an iPhone's keys are in the Secure Enclave and its approvals ask for Face ID", () => {
    expect(custodyWords({ keys: { kind: "platform", level: "secure-enclave" }, approvals: "biometric", movable: false }, "ios")).toEqual({
      title: "This device",
      keys: "Keys: in the Secure Enclave.",
      approvals: "Approvals: ask for Face ID or Touch ID.",
    });
  });

  it("names an Android phone's chip, and the passcode where biometrics aren't set up", () => {
    const strongbox = custodyWords({ keys: { kind: "platform", level: "strongbox" }, approvals: "biometric", movable: false }, "android");
    expect([strongbox.keys, strongbox.approvals]).toEqual(["Keys: in this phone's StrongBox chip.", "Approvals: ask for your fingerprint or face."]);
    const tee = custodyWords({ keys: { kind: "platform", level: "tee" }, approvals: "passcode", movable: false }, "android");
    expect([tee.keys, tee.approvals]).toEqual(["Keys: in this phone's secure hardware (TEE).", "Approvals: ask for this device's passcode."]);
  });

  it("says a simulator's software keys ask for nothing, whatever key an approval uses", () => {
    const words = custodyWords({ keys: { kind: "platform", level: "software" }, approvals: "passcode", movable: false }, "ios");
    expect(words.approvals).toBe("Approvals: signed by a software key that asks for nothing.");
  });

  it("says a phone still on its old software keys waits to move them, with why the last try failed", () => {
    const waiting = custodyWords({ keys: { kind: "dev" }, approvals: "none", movable: true }, "ios");
    expect(waiting).toEqual({
      title: "This device",
      keys: "Keys: its old development keys, in software.",
      approvals: "Approvals: wait until its keys are in its secure hardware.",
      move: "Its keys move into its secure hardware the next time the chat connects.",
    });
    const failed = custodyWords({ keys: { kind: "dev" }, approvals: "none", movable: true, moveFailure: "post:unavailable" }, "ios");
    expect(failed.move).toBe("Moving its keys into its secure hardware hasn't worked yet (post:unavailable). It tries again each time the chat connects.");
  });

  it("says a browser's keys are development keys whose approvals ask for nothing, with no move to make", () => {
    expect(custodyWords({ keys: { kind: "dev" }, approvals: "none", movable: false }, "web")).toEqual({
      title: "This device",
      keys: "Keys: development keys, in software, in this browser.",
      approvals: "Approvals: signed with no check on this device.",
    });
  });

  it("says the desktop app's keys are in its computer, with the checks the computer asks for", () => {
    const tpm = custodyWords({ keys: { kind: "platform", level: "tpm" }, approvals: "passcode", movable: false }, "windows");
    expect([tpm.keys, tpm.approvals]).toEqual(["Keys: in this computer's TPM.", "Approvals: ask for this device's passcode."]);
    // a PC without a TPM keeps them in software, and Windows Hello still asks: they are not a simulator's
    const soft = custodyWords({ keys: { kind: "platform", level: "software" }, approvals: "passcode", movable: false }, "windows");
    expect([soft.keys, soft.approvals]).toEqual(["Keys: in software, kept by your account on this computer.", "Approvals: ask for this device's passcode."]);
    const linux = custodyWords({ keys: { kind: "platform", level: "software" }, approvals: "passcode", movable: false }, "linux");
    expect([linux.keys, linux.approvals]).toEqual(["Keys: in software, kept by your account on this computer.", "Approvals: ask for this device's passcode."]);
    const mac = custodyWords({ keys: { kind: "platform", level: "secure-enclave" }, approvals: "biometric", movable: false }, "macos");
    expect(mac.approvals).toBe("Approvals: ask for Face ID or Touch ID.");
    expect(custodyWords({ keys: { kind: "dev" }, approvals: "passcode", movable: false }, "macos").keys).toBe(
      "Keys: development keys, in software, on this computer.",
    );
  });
});
