/**
 * Where the backend is, and whether the app talks to it at all.
 *
 *   EXPO_PUBLIC_SYLO_API_URL   the API base (default https://app-api.sylo.im)
 *   EXPO_PUBLIC_SYLO_MOCK=1    dev only: the prototype's sample data, no network, the 123456 code
 *
 * `MOCK` can never be true in a production build (`__DEV__` is false there), so no shipped app
 * accepts a made-up code or plays a canned conversation.
 */
const DEFAULT_BASE = "https://app-api.sylo.im";

/** The API base, without a trailing slash. */
export const API_BASE = (process.env.EXPO_PUBLIC_SYLO_API_URL || DEFAULT_BASE).replace(/\/+$/, "");

/** Dev only: run on the prototype's sample data instead of the backend. */
export const MOCK: boolean = __DEV__ && process.env.EXPO_PUBLIC_SYLO_MOCK === "1";
