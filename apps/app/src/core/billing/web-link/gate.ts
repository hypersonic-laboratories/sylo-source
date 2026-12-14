/**
 * The one door to the phone app's way out to the web billing (this folder). A build that is not staging's or a local one never requires it: the condition
 * is written out in full so the bundler folds it and drops the require with the rest of the branch, so production's bundle carries none of it.
 * tools/src/web-link-gate.test.ts pins that nothing else imports this folder, and `release.test.ts` that this condition and `RELEASE.store.webLink` agree.
 */
// biome-ignore lint/style/noProcessEnv: Expo inlines EXPO_PUBLIC_* reads at build time, which is what lets the bundler fold the condition and drop the entry.
const IN_BUILD = process.env.EXPO_PUBLIC_SYLO_ENV === "staging" || process.env.EXPO_PUBLIC_SYLO_ENV === "local";

/** Whether this bundle may carry the way to the web billing at all. */
export const webLinkBuilt: boolean = IN_BUILD;

/** The way's exports, or undefined in a build that has none. */
export function webLinkFeature(): typeof import("./entry.ts") | undefined {
  // biome-ignore lint/style/noCommonJs: a require in a folded branch is what the bundler drops; an import would always be bundled
  return IN_BUILD ? (require("./entry.ts") as typeof import("./entry.ts")) : undefined;
}
