/**
 * Choosing what to attach, on a phone: the system's photo picker (no photo library permission), the camera for a still, and the file chooser.
 *
 * The photo roll across the top of the sheet is the newest photos in the phone's library (expo-media-library), listed here as small previews
 * and read on the device alone; a photo is staged only when the person taps it. A build without that module has no roll, and neither has a store
 * build of Android, which declares no photo permission (`libraryRollAvailable`).
 *
 * The modules are required inside each call, so a binary without one never fails to load the chat; `canPick` says whether this one has the file
 * chooser. A phone hands the app a copy of a chosen file in its cache, which the system clears.
 */
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

import { STORE_BUILD } from "@/release";

import { keyboardDown } from "../keyboard-down";
import { kindOfType, NOTHING, type PickResult, pickedName, type RecentPhoto, type RecentSource, type RollSource } from "./pick-types";
import { libraryPermissions, libraryRollAvailable, newestFirst } from "./roll";
import type { Picked } from "./staging";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const images = () => require("expo-image-picker") as typeof import("expo-image-picker");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const documents = () => require("expo-document-picker") as typeof import("expo-document-picker");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const library = () => require("expo-media-library/legacy") as typeof import("expo-media-library/legacy");

/** A phone always has a camera to try; the permission is asked when it is pressed. */
export function canCamera(): boolean {
  return true;
}

export function canPick(): boolean {
  return !!requireOptionalNativeModule("ExpoDocumentPicker");
}

type PhotoAsset = { uri: string; width: number; height: number; fileName?: string | null; fileSize?: number; mimeType?: string };

function fromPhotos(assets: readonly PhotoAsset[]): PickResult {
  const now = new Date();
  const picked: Picked[] = assets.map((asset, at) => ({
    // the Android photo picker names a file by a number of its own: that is never what the person sees or what the Library keeps
    name: pickedName(asset.fileName, asset.mimeType, now, at),
    mime: asset.mimeType ?? "image/jpeg",
    size: asset.fileSize ?? 0,
    kind: "image",
    source: asset.uri,
    preview: asset.uri,
    w: asset.width,
    h: asset.height,
  }));
  return picked.length === 0 ? NOTHING : { picked };
}

export async function pickPhotos(limit: number): Promise<PickResult> {
  // a keyboard still up goes under the picker unseen and leaves the composer where it stood (../lower-keyboard.ts)
  await keyboardDown();
  const picker = images();
  const result = await picker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: limit > 1,
    selectionLimit: limit,
    orderedSelection: true,
    // the phone's own copy of the picture is shrunk later, when it goes up: nothing is changed here
    quality: 1,
    exif: false,
  });
  return result.canceled ? NOTHING : fromPhotos(result.assets);
}

export async function takePhoto(): Promise<PickResult> {
  await keyboardDown();
  const picker = images();
  const allowed = await picker.requestCameraPermissionsAsync();
  if (!allowed.granted) return { picked: [], problem: "denied" };
  const result = await picker.launchCameraAsync({ mediaTypes: ["images"], quality: 1, exif: false });
  return result.canceled ? NOTHING : fromPhotos(result.assets);
}

export async function pickFiles(limit: number): Promise<PickResult> {
  if (!canPick()) return { picked: [], problem: "unavailable" };
  await keyboardDown();
  const result = await documents().getDocumentAsync({ type: "*/*", multiple: limit > 1, copyToCacheDirectory: true });
  if (result.canceled) return NOTHING;
  const picked: Picked[] = result.assets.map((asset) => {
    const kind = kindOfType(asset.mimeType, asset.name);
    return {
      name: asset.name,
      mime: asset.mimeType ?? "application/octet-stream",
      size: asset.size ?? 0,
      kind,
      source: asset.uri,
      ...(kind === "image" ? { preview: asset.uri } : {}),
    };
  });
  return picked.length === 0 ? NOTHING : { picked };
}

const GRANULAR = ["photo"] as const;

export const roll: RollSource = {
  available: () => libraryRollAvailable(Platform.OS, STORE_BUILD, !!requireOptionalNativeModule("ExpoMediaLibrary")),
  ...libraryPermissions(library, GRANULAR, keyboardDown),
  async newest(count) {
    const media = library();
    const read = (by: import("expo-media-library/legacy").SortByKey) =>
      media.getAssetsAsync({ first: count, mediaType: media.MediaType.photo, sortBy: [[by, false]] }).then((page) => page.assets);
    // a photo with no date taken (one pushed or downloaded: Android says 0) sorts after every dated one by date taken alone, so it is also read by
    // when it was written, and the two are merged
    const [taken, written] = await Promise.all([read(media.SortBy.creationTime), read(media.SortBy.modificationTime).catch(() => [])]);
    return newestFirst([...taken, ...written], count).map(
      (asset): RecentPhoto => ({ id: asset.id, uri: asset.uri, width: asset.width, height: asset.height, name: asset.filename }),
    );
  },
};

/** The roll's photos the person chose, staged at once from the library's own copy: the chip shows the original, and shrinking waits for its upload. */
export function fromRoll(photos: readonly RecentPhoto[]): Picked[] {
  const now = new Date();
  return photos.map(
    (photo, at): Picked => ({
      name: pickedName(photo.name, "image/jpeg", now, at),
      mime: "image/jpeg",
      size: 0,
      kind: "image",
      source: { assetId: photo.id, uri: photo.uri } satisfies RecentSource,
      preview: photo.uri,
      w: photo.width,
      h: photo.height,
    }),
  );
}

/** Where a staged picture's bytes are read from: iOS keeps a library photo behind its id, and gives the file's address only on asking. */
export async function sourceUri(source: unknown): Promise<string> {
  if (typeof source === "string") return source;
  const { assetId, uri } = source as RecentSource;
  // Android's library address is already a readable file; asking for its details there also wants the location permission, which Sylo does not hold
  if (Platform.OS !== "ios") return uri;
  const info = await library().getAssetInfoAsync(assetId);
  return info.localUri ?? uri;
}
