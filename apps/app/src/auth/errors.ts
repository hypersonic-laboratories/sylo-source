/** Firebase's error codes (the same strings on web and native) as the failures the screens speak. */
import { ApiError } from "@/api";

import { AuthError, type AuthFailure } from "./types";

const BY_CODE: Record<string, AuthFailure> = {
  "auth/invalid-verification-code": "wrong_code",
  "auth/missing-verification-code": "wrong_code",
  "auth/code-expired": "expired",
  "auth/session-expired": "expired",
  "auth/missing-verification-id": "expired",
  "auth/invalid-verification-id": "expired",
  "auth/too-many-requests": "too_many",
  "auth/quota-exceeded": "too_many",
  "auth/invalid-phone-number": "invalid_number",
  "auth/missing-phone-number": "invalid_number",
  // SMS region policy turns a country off with this one
  "auth/operation-not-allowed": "region",
  "auth/network-request-failed": "network",
  "auth/captcha-check-failed": "unavailable",
  "auth/app-not-authorized": "unavailable",
  "auth/missing-client-identifier": "unavailable",
  "auth/web-storage-unsupported": "unavailable",
  "auth/internal-error": "unavailable",
};

/** Anything a driver or the API threw, as an AuthError. */
export function toAuthError(e: unknown): AuthError {
  if (e instanceof AuthError) return e;
  if (e instanceof ApiError) {
    // the API said no to a good Firebase token: that is Sylo's side, not a wrong code
    return new AuthError(e.code === "network" ? "network" : "unavailable", e.message);
  }
  const code = typeof e === "object" && e && "code" in e ? String((e as { code: unknown }).code) : "";
  const message = typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : "";
  if (BY_CODE[code]) return new AuthError(BY_CODE[code], message);
  // an SMS region that is switched off comes back as an invalid-app-credential on some projects, or says so in words
  if (/region|not allowed to send|sms unable to be sent/i.test(message)) return new AuthError("region", message);
  if (/network/i.test(message)) return new AuthError("network", message);
  return new AuthError("unknown", message);
}
