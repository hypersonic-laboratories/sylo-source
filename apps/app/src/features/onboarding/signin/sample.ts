/**
 * Sign-in's dev states, on the sample-data build only: a stand-in for the backend that emails nothing and takes 123456 (BCDF-GHJK on a server
 * of the person's own), and the screen's states seeded. Never reachable in a build with a backend (screens/(onboarding)/sign-in.tsx uses
 * these only when MOCK).
 */
import { readLetterCode } from "@sylo/protocol/api/auth";
import type { SignedIn, SignInResult } from "../../../core/auth/sign-in-client";
import { RESEND_S, type SignInDeps, type SignInView } from "./flow";

/** The one code the stand-in takes, and the one its server of the person's own takes. */
export const SAMPLE_CODE = "123456";
export const SAMPLE_LETTER_CODE = "BCDFGHJK";
export const SAMPLE_EMAIL = "juno@example.com";
const SAMPLE_SIGNED_IN: SignedIn = { session: "sample", user: "sample", backendToken: "", edgeToken: "", expires: 0 };

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Emails nothing; any address gets a code after a moment, and only 123456 is right. */
export const sampleClient: NonNullable<SignInDeps["client"]> = {
  codes: "digits",
  startEmail: async (): Promise<SignInResult<string>> => {
    await wait(900);
    return { ok: true, value: "sample-challenge" };
  },
  verifyEmail: async (_challenge: string, code: string): Promise<SignInResult<SignedIn>> => {
    await wait(450);
    return code.trim() === SAMPLE_CODE ? { ok: true, value: SAMPLE_SIGNED_IN } : { ok: false, problem: "wrong_code" };
  },
};

/** The stand-in as a server of the person's own: letter codes, and only BCDF-GHJK is right. */
export const samplePinnedClient: NonNullable<SignInDeps["client"]> = {
  ...sampleClient,
  codes: "letters",
  verifyEmail: async (_challenge: string, code: string): Promise<SignInResult<SignedIn>> => {
    await wait(450);
    return readLetterCode(code) === SAMPLE_LETTER_CODE ? { ok: true, value: SAMPLE_SIGNED_IN } : { ok: false, problem: "wrong_code" };
  },
};

export type SignInDevState =
  | "email"
  | "typing"
  | "invalid"
  | "sending"
  | "failed"
  | "again"
  | "dev-token"
  | "no-backend"
  | "code"
  | "filled"
  | "wrong"
  | "right"
  | "resend"
  | "resending"
  | "network"
  | "pinned"
  | "pinned-code"
  | "pinned-filled"
  | "pinned-digit";

const CODE: Partial<SignInView> = { step: "code", sentTo: SAMPLE_EMAIL, email: SAMPLE_EMAIL, left: RESEND_S };

/** Each state's seed: what the flow's view starts as. */
export const SIGN_IN_SEEDS: Record<SignInDevState, Partial<SignInView>> = {
  email: {},
  typing: { email: "juno@exa" },
  invalid: { email: "juno@example", line: { text: "Enter your email address, like name@example.com.", tone: "danger" } },
  sending: { email: SAMPLE_EMAIL, sending: true },
  failed: { email: SAMPLE_EMAIL, line: { text: "The email couldn't be sent just now. Try again in a moment.", tone: "danger" } },
  again: {},
  "dev-token": { showsDevToken: true },
  "no-backend": {},
  code: CODE,
  filled: { ...CODE, code: "123" },
  wrong: { ...CODE, code: "111111", status: "wrong", line: { text: "That code isn't right. Check the latest email and try again.", tone: "danger" } },
  right: { ...CODE, code: SAMPLE_CODE, status: "right", line: { text: "Code confirmed.", tone: "success" } },
  resend: { ...CODE, left: 0 },
  resending: { ...CODE, left: 0, resending: true },
  network: { ...CODE, line: { text: "Can't reach Sylo right now. Check your connection and try again.", tone: "danger" } },
  // an install pinned to a person's server (its label under the heading), and its code step for a server that writes the code in its log:
  // empty, half typed, and after a digit was typed or pasted
  pinned: {},
  "pinned-code": CODE,
  "pinned-filled": { ...CODE, code: "BCDFG" },
  "pinned-digit": {
    ...CODE,
    line: { text: "A code with numbers is from Sylo’s own service, and your server never needs it. Your server’s codes are 8 letters.", tone: "danger" },
  },
};

/** The dev states drawn on a server of the person's own. */
export function isPinnedSignInDevState(state: SignInDevState): boolean {
  return state.startsWith("pinned");
}

export function isSignInDevState(state: string | undefined): state is SignInDevState {
  return state !== undefined && Object.hasOwn(SIGN_IN_SEEDS, state);
}
