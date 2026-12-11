/**
 * The old phone sign-in, kept only so the screens that still import it compile while sign-in moves to the app's own flow (src/core/auth).
 * It no longer reaches any service: every call says the method is unavailable.
 */
import { AuthError, type PhoneDriver } from "./types";

export const phoneDriver: PhoneDriver = {
  async sendCode() {
    throw new AuthError("unavailable");
  },
  async confirmCode() {
    throw new AuthError("unavailable");
  },
  async signOut() {},
};
