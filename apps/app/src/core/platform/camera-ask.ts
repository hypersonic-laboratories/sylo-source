/**
 * Where a scanner stands with the camera (Add a device's scanner, Add an authenticator code's): asked for when the scanner opens, never before.
 * A refusal the system will still ask past is asked past once on each opening: Android's first "Don't allow" leaves the camera askable, and
 * a scanner that only read it said "asking" for ever (or "turn it on in Settings", where one more ask would do). iOS asks only once, so there a
 * refusal is the end of it, as before; so is Android's second, and a question put away without an answer in the same opening.
 */

/** The camera's permission as expo-camera reads it (the fields read here); null while it is being read. */
export type CameraPermission = { readonly granted: boolean; readonly status: string; readonly canAskAgain: boolean } | null;

/** This opening's ask: not yet made, waiting for the person's answer, or answered. */
export type CameraAsks = "none" | "pending" | "done";

/** `ask`: ask now. `asking`: read or asked, no answer yet. `allowed`: the camera is on. `off`: refused, turned on only in Settings. */
export type CameraStep = "ask" | "asking" | "allowed" | "off";

export function cameraStep(permission: CameraPermission, asks: CameraAsks): CameraStep {
  if (permission === null) {
    return "asking";
  }
  if (permission.granted) {
    return "allowed";
  }
  if (asks === "pending") {
    return "asking";
  }
  if (asks === "none" && permission.canAskAgain) {
    return "ask";
  }
  return "off";
}
