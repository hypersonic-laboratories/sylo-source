/**
 * Whether the app talks to a backend at all.
 *
 *   EXPO_PUBLIC_SYLO_MOCK=1    dev only: the prototype's sample data, no network, the 123456 code
 *
 * `MOCK` can never be true in a production build (`__DEV__` is false there), so no shipped app
 * accepts a made-up code or plays a canned conversation.
 */
/** Dev only: run on the prototype's sample data instead of the backend. */
export const MOCK: boolean = __DEV__ && process.env.EXPO_PUBLIC_SYLO_MOCK === "1";
