/**
 * The one door to Uncensored mode's files. A build that is not staging or local never requires them: the condition is written out in full so the bundler folds it and
 * drops the require with the rest of the branch, so a production bundle carries no control, string or route for it. `release.test.ts` pins that nothing else in the app
 * imports `features/uncensored`, and that this condition and `RELEASE.uncensored` agree.
 */
const IN_BUILD = process.env.EXPO_PUBLIC_SYLO_ENV === "staging" || process.env.EXPO_PUBLIC_SYLO_ENV === "local";

/** Whether this bundle may carry the feature at all. */
export const uncensoredBuilt: boolean = IN_BUILD;

/** The feature's exports, or undefined in a build that has none. */
export function uncensoredFeature(): typeof import("./entry") | undefined {
  return IN_BUILD ? (require("./entry") as typeof import("./entry")) : undefined;
}
