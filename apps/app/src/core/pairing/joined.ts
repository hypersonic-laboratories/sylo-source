// Which device a computer the person approved is: the pairing's name for it turned into its device id, so "your Sylo lives on X now" is said
// only when this device's own verified chain names that device as the home (features/onboarding/where/computer.ts `homeMovedIn`), the one the
// person approved and no other.
//
// The id comes from the approval itself: the change statement this device signed with its presence key names the entry the offer brought,
// and the offer opened under the code the person typed or scanned (approver.ts, `added`). It is held in memory only, beside the name, for
// the app's life (`rememberApproved`); nothing about it is kept on the device, as the walk keeps only the name (where/route.ts).
//
// After a relaunch, with nothing held, the id is read from the device list: one of the devices this device's own verified chain lists, not
// this one, whose sealed record carries that name, added after the person set the computer up and, where the backend says, by this device.
// Never from the name alone: the id must be one the verified chain lists, and exactly one may answer. None, or two, and the walk asks for the
// computer's code again rather than guess. What the backend says (when it was added, by which device) only narrows the choice among the
// devices the chain lists; it never adds one.
//
//   rememberApproved({ label: "MacBook Air on macOS 27", device: "q1…" });
//   joinedDevice({ computer: "MacBook Air on macOS 27", approved: approvedComputer(), listed, me, since });   // { ok: true, device }
import { decodeBase64url } from "@sylo/protocol/base64url";
import { tidyLabel } from "./model-name.ts";

/** A computer this device approved in this app's life: the pairing's label for it, and the id (base64url) the approval added. */
export interface Approved {
  readonly label: string;
  readonly device: string;
}

/** A device as the list reads it (core/devices/devices-core.ts `ListedDevice`): its id from the verified chain, the rest beside it. */
export interface ListedComputer {
  /** The device's id, base64url: one the last head of this device's verified chain lists. */
  readonly id: string;
  /** Its sealed record's label, read as a person reads it (`tidyLabel`). */
  readonly label?: string;
  /** When its pairing was approved, by the backend's clock, and by which device (base64url). */
  readonly added?: number;
  readonly addedBy?: string;
  readonly isThis: boolean;
}

/** The device, or why it can't be told: `none` answers, or more than one (`ambiguous`). */
export type Joined = { readonly ok: true; readonly device: Uint8Array } | { readonly ok: false; readonly code: "none" | "ambiguous" };

/**
 * How long before the person said they set the computer up its approval may read as after it: the backend's clock and this device's need not
 * agree to the second. An approval always comes after "I did it" in the walk, so this widens nothing a person does.
 */
export const JOINED_CLOCK_SLACK_MS = 5 * 60_000;

/** Two labels as one: the same name once each is read as a person reads it. */
function sameName(left: string, right: string): boolean {
  return tidyLabel(left.trim()) === tidyLabel(right.trim());
}

/**
 * The device `computer` names: the approval held in memory when it carries that name, else the one device of `listed` (this device's verified
 * list) that isn't this one, carries that name, was added no earlier than `since` (when the person set the computer up, less the clock's
 * slack; null reads every time) and, where the list says by which device, by `me`.
 */
export function joinedDevice(input: {
  readonly computer: string;
  readonly approved: Approved | undefined;
  readonly listed: readonly ListedComputer[];
  /** This device's id, base64url. */
  readonly me: string | undefined;
  readonly since: number | null;
}): Joined {
  const { computer, approved, listed, me, since } = input;
  if (approved !== undefined && sameName(approved.label, computer)) {
    const device = decodeBase64url(approved.device);
    if (device !== undefined) {
      return { ok: true, device };
    }
  }
  const from = since === null ? Number.NEGATIVE_INFINITY : since - JOINED_CLOCK_SLACK_MS;
  const named = listed.filter(
    (each) =>
      !each.isThis &&
      each.label !== undefined &&
      sameName(each.label, computer) &&
      each.added !== undefined &&
      each.added >= from &&
      (me === undefined || each.addedBy === undefined || each.addedBy === me),
  );
  const [only, second] = named;
  if (only === undefined) {
    return { ok: false, code: "none" };
  }
  if (second !== undefined) {
    return { ok: false, code: "ambiguous" };
  }
  const device = decodeBase64url(only.id);
  return device === undefined ? { ok: false, code: "none" } : { ok: true, device };
}

let approved: Approved | undefined;

/** Holds the computer this device just approved, in memory, for the page that waits for your Sylo to move in on it. */
export function rememberApproved(computer: Approved): void {
  approved = computer;
}

/** The computer this device approved last in this app's life, if any. */
export function approvedComputer(): Approved | undefined {
  return approved;
}

/** Lets go of it: the person is approving a computer again, or left the computer's setup. */
export function forgetApproved(): void {
  approved = undefined;
}
