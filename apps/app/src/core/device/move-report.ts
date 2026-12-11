// A phone whose keys didn't move into its secure hardware goes to our error tracker, so a move that keeps failing shows there rather than as
// approvals that never ask for Face ID. The event carries the failure's code alone.
import { reportError } from "../errors/reporting.ts";

/** A failed move, as an error with no message whose `code` is the move's failure code, which the event's `error_code` tag carries. */
export class DeviceMoveError extends Error {
  readonly code: string;

  constructor(code: string) {
    super();
    this.name = "DeviceMoveError";
    this.code = code;
  }
}

/** Sends a content-free event for a failed move: where it was caught and the failure's code. */
export function reportMoveFailure(failure: string): void {
  reportError(new DeviceMoveError(failure), "device.move");
}

/** A failed open: this device couldn't be made or opened again, as an error with no message whose `code` says why. */
export class DeviceOpenError extends Error {
  readonly code: string;

  constructor(code: string) {
    super();
    this.name = "DeviceOpenError";
    this.code = code;
  }
}

/** Sends a content-free event for a failed open: where it was caught and the failure's code. */
export function reportOpenFailure(failure: string): void {
  reportError(new DeviceOpenError(failure), "device.open");
}

/** A failure to add the scopes the account's bundle lacks (account-scopes.ts), as an error with no message whose `code` says which step failed. */
export class DeviceScopesError extends Error {
  readonly code: string;

  constructor(code: string) {
    super();
    this.name = "DeviceScopesError";
    this.code = code;
  }
}

/** Sends a content-free event for a failed addition of scopes: where it was caught and the failure's code. */
export function reportScopesFailure(failure: string): void {
  reportError(new DeviceScopesError(failure), "device.scopes");
}

/** A kept device that didn't open, set aside for a new one rather than written over, as an error with no message whose `code` says why. */
export class DeviceSetAsideError extends Error {
  readonly code: string;

  constructor(code: string) {
    super();
    this.name = "DeviceSetAsideError";
    this.code = code;
  }
}

/** Sends a content-free event for a device set aside: why it didn't open (`gone:vault`, `gone:key:biometric`, `unread`). */
export function reportSetAside(reason: string): void {
  reportError(new DeviceSetAsideError(reason), "device.aside");
}
