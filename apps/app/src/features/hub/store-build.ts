/**
 * Whether this is a build for a store (TestFlight, Play, the review builds). The Hub is not shown in one: staging's seed is signed by a key held on the
 * maintainers' Mac, and these profiles take staging's environment. The embedded bundle knows from eas.json's marker; an update brought to the build is bundled
 * for staging as a whole and carries no marker, so it goes by what this install's own bundle said on an earlier launch: the profile it named (core/diagnostics/
 * start.ts), or the marker alone (./store-now.ts keeps it). Neither is matched to a build number: a staging build made through scripts/eas-ship.sh, installed over
 * a store build, says so itself on its first launch. One that names neither its profile nor the marker (a local native build) keeps the flag and loses the Hub,
 * which is the safe way to be wrong.
 */
const STORE_PROFILES: readonly string[] = ["testflight", "play", "review"];

export interface StoreReadings {
  readonly marker: string | undefined;
  readonly bundleProfile: string | undefined;
  readonly remembered: { readonly profile: string } | undefined;
  /** What an earlier launch of this install's own bundle said of the marker, for a build that never named its profile (one not started through scripts/eas-ship.sh). */
  readonly kept: boolean;
}

/** The running bundle's own say first (a staging build's bundle says `staging` even if the install once was a store build's), then what an earlier launch kept. */
export function isStoreBuild(readings: StoreReadings): boolean {
  if (readings.marker === "1") {
    return true;
  }
  if (readings.bundleProfile !== undefined) {
    return STORE_PROFILES.includes(readings.bundleProfile);
  }
  return readings.kept || (readings.remembered !== undefined && STORE_PROFILES.includes(readings.remembered.profile));
}
