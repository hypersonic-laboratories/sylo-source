/**
 * The text of a bundled asset, read when its reader first needs it: the web fetches the file the build serves, a phone reads the file the build
 * packaged into the app. The Hub's seed is one (the `assetExts` line in `metro.config.js`).
 */
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import { Platform } from "react-native";

/** `module`: what a `require` of a bundled asset gives, the asset's id. */
export async function seedText(module: number): Promise<string> {
  const asset = Asset.fromModule(module);
  if (Platform.OS === "web") {
    const response = await fetch(asset.uri);
    if (!response.ok) throw new Error(`Hub seed asset answered ${response.status}`);
    return response.text();
  }
  await asset.downloadAsync();
  if (!asset.localUri) throw new Error("Hub seed asset missing from the build");
  return new File(asset.localUri).text();
}
