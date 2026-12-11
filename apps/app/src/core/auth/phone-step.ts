// When the phone check shows: after email sign-in, where the build's environment has a Firebase project and the platform can run the check (the
// web, through reCAPTCHA; phones would need Firebase's native SDK, and the desktop app's window, a web build at tauri://localhost, is no domain
// a reCAPTCHA site key can name; the backend lets an account through without a verified number), until
// the backend has a verified number for the user. It is for signing up alone: a user who already has an account (signed in to it, or joined it
// by pairing) never meets it (use-phone-step.ts `askPhone`). The backend's answer is remembered on the device for that user, so it's asked about once.
import type { FirebaseSettings } from "../config/firebase.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import type { Credential } from "./credentials.ts";
import type { SignInResult } from "./sign-in-client.ts";

const CHECKED_KEY = "sylo.phone-checked";

/** What the backend said about a user's phone: still being asked, verified, never verified, or no answer (the step then waits for next time). */
export type PhoneStatus = "asking" | "checked" | "needed" | "unknown";

export interface PhoneAsked {
  readonly user: string;
  readonly status: PhoneStatus;
}

/** What the app does about the phone check now: nothing, ask the backend, wait for its answer, or show the step. */
export type PhoneGate = "none" | "ask" | "wait" | "step";

export function phoneGate(input: {
  readonly credential: Credential | undefined;
  /** The user the backend last said had a verified number, as remembered on this device. */
  readonly checkedFor: string | undefined;
  readonly firebase: FirebaseSettings | undefined;
  readonly platform: string;
  readonly asked: PhoneAsked | undefined;
}): PhoneGate {
  const { credential, asked } = input;
  if (credential?.kind !== "session" || input.firebase === undefined || input.platform !== "web" || input.checkedFor === credential.user) {
    return "none";
  }
  if (asked?.user !== credential.user) {
    return "ask";
  }
  switch (asked.status) {
    case "asking":
      return "wait";
    case "needed":
      return "step";
    case "checked":
    case "unknown":
      return "none";
  }
}

/** The backend's answer to whether the user has verified a phone, as a status. */
export function statusOf(answer: SignInResult<number | null>): Exclude<PhoneStatus, "asking"> {
  if (!answer.ok) {
    return "unknown";
  }
  return answer.value === null ? "needed" : "checked";
}

/** What became of the ID token handed to the backend, as the step tells the person. */
export type PhoneHandoff = "taken" | "refused" | "unavailable" | "network" | "unexpected";

export function handoffOf(answer: SignInResult<number>): PhoneHandoff {
  if (answer.ok) {
    return "taken";
  }
  switch (answer.problem) {
    case "phone_refused":
      return "refused";
    case "phone_unavailable":
      return "unavailable";
    case "network":
      return "network";
    default:
      return "unexpected";
  }
}

export async function loadPhoneChecked(store: DeviceStore): Promise<string | undefined> {
  return store.get(CHECKED_KEY);
}

export async function savePhoneChecked(store: DeviceStore, user: string): Promise<void> {
  await store.set(CHECKED_KEY, user);
}

export async function forgetPhoneChecked(store: DeviceStore): Promise<void> {
  await store.delete(CHECKED_KEY);
}
