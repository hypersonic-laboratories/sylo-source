// The name and look sync on a phone: a `require` at first use, not an `import()`, so a development build fetches no bundle of its own for it
// (core/device/crypto-binding.native.ts says why that can reload the app). Still loaded only once the onboarding store changes, as the auth
// side imports the API client, which imports the stores.
export type ProfileSync = Pick<typeof import("../auth/profile"), "syncProfile">;

export const loadProfileSync = async (): Promise<ProfileSync> => require("../auth/profile") as ProfileSync;

/** The report of a failed send (core/errors/profile-report.ts), loaded when one fails; a `require` for the same reason. */
export type ProfileReport = Pick<typeof import("../core/errors/profile-report"), "reportProfileFailure">;

export const loadProfileReport = async (): Promise<ProfileReport> => require("../core/errors/profile-report") as ProfileReport;
