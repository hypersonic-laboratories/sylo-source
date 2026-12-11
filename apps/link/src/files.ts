// The two files that let a phone with the app open a pairing link in it (pairing code spec, rule 12), in the forms Apple's and Google's
// documentation gives: Apple's names the iOS app for the path `/p` alone, Google's names the Android app and its signing certificates.

/** The pairing link's path: the code follows it in the fragment, which the system hands the app with the rest of the link. */
export const LINK_PATH = "/p";

/**
 * The invite links' paths (the people spec, rule 21): a person's invite, and a group's. The Worker serves their page; Apple's file below doesn't
 * name them yet, and does only once the app build that handles them is the oldest one a store offers, since the file reaches every installed
 * build at once and an older build would open them on nothing. Android's intent filters name them in that build alone.
 */
export const INVITE_PATHS = { person: "/i", group: "/g" } as const;

/** Apple's apple-app-site-association: each of the team's apps in `appIds` (the host's, `appIdsOn`) handles `/p`, whatever its fragment, and no other path. */
export function appleAppSiteAssociation(team: string, appIds: readonly string[]): string {
  const components = [{ "/": LINK_PATH, comment: "A pairing link; the code is in the fragment" }];
  // biome-ignore lint/style/useNamingConvention: Apple's file names the member appIDs.
  const details = [{ appIDs: appIds.map((id) => `${team}.${id}`), components }];
  return JSON.stringify({ applinks: { details } });
}

/**
 * Google's assetlinks.json: each Android app in `appIds` (the host's, `appIdsOn`), signed with one of `fingerprints`, handles every link on this
 * host it asks to. One list of fingerprints serves every package of the host: a statement holds only for a package signed with a listed key, and
 * every listed key is one the team or its store account holds, so a key of one package never lets a stranger's build claim another's links.
 */
export function assetLinks(fingerprints: readonly string[], appIds: readonly string[]): string {
  return JSON.stringify(
    appIds.map((packageName) => ({
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: packageName, sha256_cert_fingerprints: fingerprints },
    })),
  );
}
