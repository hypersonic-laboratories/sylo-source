// Which builds offer a server of the person's own (release.ts `ownServer` reads this list). It sits here, not in release.ts, because the pin
// is read at the app's entry, before the modules release.ts reaches are loaded. A build whose environment is not listed never reads a pin,
// so it starts, stores and connects exactly as a build from before the feature did.

/** The environments whose builds offer it, by name: `""` is a local build's, as release.ts's lists write it. */
export const OWN_SERVER_ENVS: readonly string[] = ["", "local", "staging"];

/** Whether a build of `env` (the build's `EXPO_PUBLIC_SYLO_ENV`, unset for a local build) offers a server of the person's own. */
export function ownServerOn(env: string | undefined): boolean {
  return OWN_SERVER_ENVS.includes(env ?? "");
}
