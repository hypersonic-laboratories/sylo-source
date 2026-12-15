// The first segment of every address the sign-in walk draws (src/app/(onboarding): the group takes no part in the address). ./walk.test.ts holds this list to the route files.
export const WALK_FIRST_SEGMENTS: readonly string[] = [
  "arrival",
  "autonomy",
  "computer-words",
  "connect",
  "connect-sheet",
  "consent",
  "country",
  "egg",
  "guide",
  "guide-connect",
  "guide-import",
  "join",
  "keys",
  "kit",
  "name",
  "new-device",
  "phone",
  "phone-code",
  "recovery-words",
  "server",
  "sign-in",
  "verify",
  "where",
];

/** Whether `path` (an address, with or without its query) is one of the walk's. */
export function isWalkAddress(path: string): boolean {
  return WALK_FIRST_SEGMENTS.includes(path.split(/[?#]/)[0]?.split("/")[1] ?? "");
}
