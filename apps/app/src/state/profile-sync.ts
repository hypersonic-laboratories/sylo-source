// The name and look sync (auth/profile.ts), loaded when the onboarding store first changes rather than imported: the auth side imports the API
// client, which imports the stores, this one among them. Node and the tests take this file; a phone build takes profile-sync.native.ts, which
// keeps it in the app's own bundle (core/device/crypto-binding.native.ts says why an `import()` can reload a development build).
export type ProfileSync = Pick<typeof import("../auth/profile"), "syncProfile">;

/** The report of a failed send (core/errors/profile-report.ts), loaded when one fails: the tracker's SDK is not for every module that reads this store to carry. */
export type ProfileReport = Pick<typeof import("../core/errors/profile-report"), "reportProfileFailure">;

export const loadProfileReport = (): Promise<ProfileReport> => import("../core/errors/profile-report");

export const loadProfileSync = (): Promise<ProfileSync> => import("../auth/profile");
