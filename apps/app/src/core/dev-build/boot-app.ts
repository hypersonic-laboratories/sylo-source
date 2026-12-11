import { startUnlessNativeBuildIsStale } from "./update-gate.tsx";

/** The entry's body, behind Sylo Dev's native-build check (see native-build-gate.ts). The requires keep the app's modules unloaded until the check passes. */
export function bootApp(): void {
  startUnlessNativeBuildIsStale(() => {
    // biome-ignore lint/style/noCommonJs: the app's modules must load only after the check, which an import would not wait for.
    require("../boot.ts");
    // biome-ignore lint/style/noCommonJs: as above.
    require("expo-router/entry");
  });
}
