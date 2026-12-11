// The Sylo extension's Chrome Web Store item for each environment, written once, beside the deployment table. An item's build pairs with one
// environment alone, so what names an item (the backend's allowed origin, the app's store page and the ids it asks, the desktop app's native
// messaging manifest, the release tool) names its own environment's and no other. Nothing here is a secret: Chrome shows an item's id.
// It imports nothing, so a build script or a tool loads it under plain Node; the desktop app's copy is held to it by a test.

/** The environments an item is named for: the ones a build is made for (apps/app/src/core/config/endpoints.ts). */
export const EXTENSION_STORE_ENVIRONMENTS = ["local", "staging", "production"] as const;
export type ExtensionStoreEnvironment = (typeof EXTENSION_STORE_ENVIRONMENTS)[number];

/** An item id as Chrome writes one: 32 letters from `a` to `p`. */
export const EXTENSION_ID = /^[a-p]{32}$/;

/** Staging's own item, the unlisted "Sylo Staging". */
const STAGING_ITEM = "ibjjkpklpgadghnpbgffdbbhclipigfl";

/** Production's item, the public "Sylo", which carried staging's builds up to 0.1.12 before staging had its own. */
const PRODUCTION_ITEM = "jlbpfmfleabadilfbkchjbcnpmpmikco";

/**
 * Each environment's item id, or `undefined` for an environment that has none. A local build has no item of its own and names staging's.
 * An id is written here and in the desktop app's copy (apps/desktop/src-tauri/src/hands/browser_manifest.rs), and nowhere else.
 */
export const EXTENSION_STORE_ITEMS: Readonly<Record<ExtensionStoreEnvironment, string | undefined>> = {
  local: STAGING_ITEM,
  staging: STAGING_ITEM,
  production: PRODUCTION_ITEM,
};

/**
 * The environment's item id. No name (unset or empty) is a local build, as the app reads it; a name no environment has names no item, so a
 * new environment starts without one.
 */
export function extensionStoreId(environment: string | undefined): string | undefined {
  const name = environment === undefined || environment === "" ? "local" : environment;
  return Object.hasOwn(EXTENSION_STORE_ITEMS, name) ? EXTENSION_STORE_ITEMS[name as ExtensionStoreEnvironment] : undefined;
}

/** The item's page in the Chrome Web Store, where a person adds it. */
export function extensionStoreUrl(environment: string | undefined): string | undefined {
  const id = extensionStoreId(environment);
  return id === undefined ? undefined : `https://chromewebstore.google.com/detail/${id}`;
}

/** The origin Chrome gives the item's service worker and pages. */
export function extensionStoreOrigin(environment: string | undefined): string | undefined {
  const id = extensionStoreId(environment);
  return id === undefined ? undefined : `chrome-extension://${id}`;
}
