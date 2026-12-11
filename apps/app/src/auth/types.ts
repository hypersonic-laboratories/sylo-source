/** The two halves of Firebase phone sign-in behind one shape: the JS SDK on the web, React Native Firebase on a phone. */
export type PhoneDriver = {
  /** Asks Google to text a code to this E.164 number. Resolves when the text is on its way. */
  sendCode(e164: string): Promise<void>;
  /** Checks the code Google texted; resolves with a fresh Firebase ID token. */
  confirmCode(code: string): Promise<string>;
  /** Ends the Firebase user on this device (logout, delete). */
  signOut(): Promise<void>;
};

/** What went wrong with a phone step, in the words the screens have a slot for. */
export type AuthFailure = "wrong_code" | "expired" | "too_many" | "invalid_number" | "region" | "network" | "unavailable" | "unknown";

export class AuthError extends Error {
  readonly failure: AuthFailure;
  constructor(failure: AuthFailure, message?: string) {
    super(message ?? failure);
    this.failure = failure;
    this.name = "AuthError";
  }
}
