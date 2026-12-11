/** Whether the running app is a store build, from the build's settings and what an earlier launch kept (./store-build.ts says how). */
import { buildProfileSetting, storeMarkerSetting } from "../../core/config/build-settings.ts";
import { keepStoreBuild, rememberedProfile, storeMarkerKept } from "../../core/diagnostics/local-store.ts";

import { isStoreBuild } from "./store-build";

export function runsInStoreBuild(): boolean {
  const marker = storeMarkerSetting();
  const bundleProfile = buildProfileSetting();
  const store = isStoreBuild({ marker, bundleProfile, remembered: rememberedProfile(), kept: storeMarkerKept() });
  // a bundle that carries the marker or names its profile is the build's own and says what it is; an update carries neither and goes by what was kept
  if (marker === "1" || bundleProfile !== undefined) {
    keepStoreBuild(store);
  }
  return store;
}
