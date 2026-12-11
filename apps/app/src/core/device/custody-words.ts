// What a tester reads about this device's keys, with no debugger: where they are, what an approval asks for, and, for a phone still on its
// old software keys, how the move into its secure hardware stands. All the words are here, for the screens to set as they like.
import { t } from "@lingui/core/macro";
import type { Custody } from "./app-device.ts";
import type { DevicePlatform } from "./enroll.ts";

export interface CustodyWords {
  readonly title: string;
  /** Where the keys are. */
  readonly keys: string;
  /** What an approval asks for. */
  readonly approvals: string;
  /** How the move into secure hardware stands, for a phone still on its old software keys. */
  readonly move?: string;
}

export function custodyWords(custody: Custody, platform: DevicePlatform): CustodyWords {
  const words = { title: t`This device`, keys: keysLine(custody, platform), approvals: approvalsLine(custody, platform) };
  if (!custody.movable) {
    return words;
  }
  const failure = custody.moveFailure;
  return {
    ...words,
    move:
      failure === undefined
        ? t`Its keys move into its secure hardware the next time the chat connects.`
        : t`Moving its keys into its secure hardware hasn't worked yet (${failure}). It tries again each time the chat connects.`,
  };
}

function keysLine(custody: Custody, platform: DevicePlatform): string {
  if (custody.keys.kind === "dev") {
    if (!isComputer(platform)) {
      return t`Keys: its old development keys, in software.`;
    }
    return platform === "web" ? t`Keys: development keys, in software, in this browser.` : t`Keys: development keys, in software, on this computer.`;
  }
  switch (custody.keys.level) {
    case "secure-enclave":
      return t`Keys: in the Secure Enclave.`;
    case "strongbox":
      return t`Keys: in this phone's StrongBox chip.`;
    case "tee":
      return t`Keys: in this phone's secure hardware (TEE).`;
    case "tpm":
      return t`Keys: in this computer's TPM.`;
    case "software":
      return isComputer(platform) ? t`Keys: in software, kept by your account on this computer.` : t`Keys: in software, as a simulator or emulator keeps them.`;
    case undefined:
      return t`Keys: in this phone's secure hardware.`;
  }
}

function approvalsLine(custody: Custody, platform: DevicePlatform): string {
  // A phone's software keys are a simulator's, which ask for nothing; a computer's ask for its password or Windows Hello all the same.
  if (custody.keys.kind === "platform" && custody.keys.level === "software" && !isComputer(platform)) {
    return t`Approvals: signed by a software key that asks for nothing.`;
  }
  switch (custody.approvals) {
    case "biometric":
      return platform === "ios" || platform === "macos" ? t`Approvals: ask for Face ID or Touch ID.` : t`Approvals: ask for your fingerprint or face.`;
    case "passcode":
      return t`Approvals: ask for this device's passcode.`;
    case "background":
    case "none":
      return custody.movable ? t`Approvals: wait until its keys are in its secure hardware.` : t`Approvals: signed with no check on this device.`;
  }
}

/** A computer: the desktop app on its system, or the web build in a browser tab. */
function isComputer(platform: DevicePlatform): boolean {
  return platform === "web" || platform === "windows" || platform === "macos" || platform === "linux";
}
