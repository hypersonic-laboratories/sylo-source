// This device's keys as the developer screen says them, from the device code's own custody (core/device/custody-state.ts): where they are,
// hardware or software, which key an approval signs with, and whether a phone still on its old software keys has moved, and how its last try
// went this launch.
import type { CustodyState } from "../device/custody-state.ts";

export interface KeysRow {
  readonly label: string;
  readonly value: string;
  readonly isWarning?: boolean;
}

export interface KeysFacts {
  readonly rows: readonly KeysRow[];
}

const LEVELS = {
  "secure-enclave": "hardware: the Secure Enclave",
  strongbox: "hardware: StrongBox",
  tee: "hardware: the TEE",
  tpm: "hardware: the TPM",
  software: "software, as a simulator or an emulator keeps them, or a computer without secure hardware",
} as const;

const APPROVALS = {
  biometric: "the biometric key (Face ID, Touch ID or a fingerprint)",
  passcode: "the passcode key",
  background: "the background key, which asks nothing",
  none: "a development key, which asks nothing",
} as const;

function keysLine(keys: CustodyState["custody"]["keys"]): string {
  if (keys.kind === "dev") {
    return "software: development keys the crypto core holds";
  }
  return keys.level === undefined ? "hardware (made before the app kept which)" : LEVELS[keys.level];
}

/** The rows for `state`, or undefined before the device opened, or where the crypto core can't run. `isPhone`: iOS or Android. */
export function keysFacts(state: CustodyState | undefined, isPhone: boolean, dateTime: (at: number) => string): KeysFacts | undefined {
  if (state === undefined) {
    return undefined;
  }
  const { custody, lastMove } = state;
  const keys = custody.keys;
  const isSoftware = keys.kind === "dev" || keys.level === "software";
  const rows: KeysRow[] = [
    {
      label: "Keys",
      value: keysLine(keys),
      ...(isPhone && isSoftware ? { isWarning: true } : {}),
    },
    {
      label: "Approvals sign with",
      value: APPROVALS[custody.approvals],
      ...(isPhone && (custody.approvals === "none" || custody.approvals === "background") ? { isWarning: true } : {}),
    },
  ];
  if (custody.movable) {
    rows.push({ label: "Moved to this phone's keys", value: "not yet: still on its old development keys", isWarning: true });
  }
  if (lastMove !== undefined) {
    const outcome = lastMove.ok ? "moved" : `failed (${lastMove.failure})`;
    rows.push({ label: "Last move", value: `${outcome} ${dateTime(lastMove.at)}, try ${lastMove.tries} this launch` });
  } else if (custody.movable && custody.moveFailure !== undefined) {
    rows.push({ label: "Last move", value: `failed (${custody.moveFailure})` });
  }
  return { rows };
}
