// This device's keys on the developer screen, from the device code's custody: where they are, which key an approval signs with, a phone
// still on its old development keys marked, and each try at moving them; the app's log keeps each change of custody and each try.
import { describe, expect, it } from "vitest";
import type { Custody } from "../device/app-device.ts";
import { type LastMove, seeCustody } from "../device/custody-state.ts";
import { appLog } from "./app-log.ts";
import { keysFacts } from "./keys-facts.ts";

const at = (ms: number) => `t${ms}`;
const HARDWARE: Custody = { keys: { kind: "platform", level: "secure-enclave" }, approvals: "biometric", movable: false };
const OLD_DEV: Custody = { keys: { kind: "dev" }, approvals: "none", movable: true, moveFailure: "backend_unreachable" };

function rows(custody: Custody, isPhone = true, lastMove?: LastMove) {
  const facts = keysFacts(lastMove === undefined ? { custody } : { custody, lastMove }, isPhone, at);
  return facts?.rows ?? [];
}

describe("keysFacts", () => {
  it("says a phone's keys are in its secure hardware, and that approvals ask for the biometric key", () => {
    expect(rows(HARDWARE)).toEqual([
      { label: "Keys", value: "hardware: the Secure Enclave" },
      { label: "Approvals sign with", value: "the biometric key (Face ID, Touch ID or a fingerprint)" },
    ]);
  });

  it("marks a phone still on its old development keys, and how its last move went", () => {
    const shown = rows(OLD_DEV, true, { at: 5, tries: 2, ok: false, failure: "backend_unreachable" });
    expect(shown.filter((row) => row.isWarning === true).map((row) => row.label)).toEqual(["Keys", "Approvals sign with", "Moved to this phone's keys"]);
    expect(shown.at(-1)).toEqual({ label: "Last move", value: "failed (backend_unreachable) t5, try 2 this launch" });
  });

  it("marks nothing for the web's development keys, where they belong", () => {
    expect(rows({ keys: { kind: "dev" }, approvals: "none", movable: false }, false).some((row) => row.isWarning === true)).toBe(false);
  });

  it("says nothing before the device opened", () => {
    expect(keysFacts(undefined, true, at)).toBeUndefined();
  });
});

describe("seeCustody", () => {
  it("logs each change of custody and each try at a move, once", () => {
    appLog.clear();
    seeCustody({ custody: OLD_DEV });
    seeCustody({ custody: OLD_DEV });
    seeCustody({ custody: OLD_DEV, lastMove: { at: 1, tries: 1, ok: false, failure: "backend_unreachable" } });
    seeCustody({ custody: HARDWARE, lastMove: { at: 2, tries: 2, ok: true } });
    seeCustody({ custody: HARDWARE, lastMove: { at: 2, tries: 2, ok: true } });
    expect(
      appLog
        .getSnapshot()
        .toReversed()
        .map((entry) => [entry.event, entry.fields]),
    ).toEqual([
      ["keys.custody", { keys: "dev", level: "dev", approvals: "none", movable: true }],
      ["keys.move", { tries: 1, outcome: "backend_unreachable" }],
      ["keys.custody", { keys: "platform", level: "secure-enclave", approvals: "biometric", movable: false }],
      ["keys.move", { tries: 2, outcome: "moved" }],
    ]);
  });
});
