/**
 * Stand-in for expo-local-authentication in the web build (metro.config.js aliases to it on the web alone).
 *
 * The module has no web build, and the web checks the person another way (features/vault/passkey.ts: a WebAuthn assertion); the
 * code that asks the phone's own check is still imported, so the import must resolve. This one reports "nothing is available": no hardware,
 * nothing enrolled, every prompt declined. The phones' bundles get the real module.
 */
export const AuthenticationType = { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 } as const;
export const SecurityLevel = { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 } as const;

export async function hasHardwareAsync(): Promise<boolean> {
  return false;
}
export async function isEnrolledAsync(): Promise<boolean> {
  return false;
}
export async function getEnrolledLevelAsync(): Promise<number> {
  return SecurityLevel.NONE;
}
export async function supportedAuthenticationTypesAsync(): Promise<number[]> {
  return [];
}
export async function authenticateAsync(_options?: unknown): Promise<{ success: false; error: string }> {
  return { success: false, error: "not_available" };
}
export async function cancelAuthenticate(): Promise<void> {}
