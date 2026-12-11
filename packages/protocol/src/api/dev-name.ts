// A dev user's name, apart from the sign-in schemas (./auth.ts, which re-exports it) so a page that only checks a name need not load zod: the web's paint stage
// (apps/app/src/boot/paint) reads a kept login before anything else is downloaded.

/** A dev user's name: what `DEV_SIGN_IN_KEYS` lists, and the terminal client's `--user`. */
export const DEV_NAME = /^[A-Za-z0-9_-]{1,64}$/;
