/**
 * The pickers behind the Add menu: "Upload files" (the system's file chooser, several at once) and "Photos" (the photo library, on a phone). Each hands over
 * `PickedFile`s whose bytes are read only when their upload's turn comes (./uploads.ts). A picture's pixel size and a photo's date taken are passed on only when the
 * device says them; nothing is guessed.
 *
 * - The web uses the browser's own file input. A phone gets a copy of each chosen file in the app's cache (how the chooser gives access); the system clears it.
 * - The pickers' modules are required inside the call, so a binary without one never fails to load the Drive; `CAN_PICK_PHOTOS` says whether this one has it.
 * - Nothing is logged: not a name, not a size.
 */

import { t } from "@lingui/core/macro";
import { requireOptionalNativeModule } from "expo";
import { File } from "expo-file-system";
import { Platform } from "react-native";

import { discardCopy } from "./discard-copy";
import { takenFrom } from "./taken";
import type { PickedFile } from "./uploads";

const WEB = Platform.OS === "web";

/** Whether the Add menu offers Photos: a phone with the photo picker in its binary. */
export const CAN_PICK_PHOTOS = !WEB && !!requireOptionalNativeModule("ExponentImagePicker");

/** Whether any file chooser exists here. */
export const CAN_PICK_FILES = WEB || !!requireOptionalNativeModule("ExpoDocumentPicker");

const isRaster = (mime: string) => /^image\/(png|jpe?g|webp|gif|heic|heif|avif|bmp)$/i.test(mime);

/** The web: a browser file input opened from the menu's press; it resolves with what was chosen, or with nothing when closed (a browser that says so). */
function chooseOnWeb(accept?: string): Promise<globalThis.File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    if (accept) input.accept = accept;
    input.style.display = "none";
    const done = (files: globalThis.File[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => done([...(input.files ?? [])]));
    input.addEventListener("cancel", () => done([]));
    document.body.appendChild(input);
    input.click();
  });
}

/** A picture's pixels, read from the browser's decoder: cheap, and absent for what it cannot decode. */
async function webPixels(file: globalThis.File): Promise<{ w: number; h: number } | undefined> {
  if (!isRaster(file.type) || typeof createImageBitmap !== "function") return undefined;
  try {
    const bitmap = await createImageBitmap(file);
    const out = { w: bitmap.width, h: bitmap.height };
    bitmap.close();
    return out;
  } catch {
    return undefined;
  }
}

async function fromBrowser(files: globalThis.File[]): Promise<PickedFile[]> {
  return Promise.all(
    files.map(async (file) => {
      const px = await webPixels(file);
      return {
        name: file.name,
        size: file.size,
        read: async () => new Uint8Array(await file.arrayBuffer()),
        thumbFrom: { blob: file, mime: file.type },
        slice: async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer()),
        ...(px ?? {}),
      } satisfies PickedFile;
    }),
  );
}

/** A phone's copy read from an offset: one handle opened for each read, so nothing but the bytes asked for is held. */
const sliceOf = (copy: File) => async (from: number, to: number) => {
  const handle = copy.open();
  try {
    handle.offset = from;
    return handle.readBytes(to - from);
  } finally {
    handle.close();
  }
};

/** "Upload files": the system's chooser, several at once. */
export async function pickFiles(): Promise<PickedFile[]> {
  if (WEB) return fromBrowser(await chooseOnWeb());
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const chooser = require("expo-document-picker") as typeof import("expo-document-picker");
  const result = await chooser.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: "*/*" });
  if (result.canceled) return [];
  return result.assets.map((asset) => {
    const copy = new File(asset.uri);
    return {
      name: asset.name,
      size: asset.size ?? copy.size ?? 0,
      read: () => copy.bytes(),
      slice: sliceOf(copy),
      discard: () => discardCopy(copy),
      thumbFrom: { uri: asset.uri, mime: asset.mimeType ?? "" },
    };
  });
}

/** "Photos": the photo library, pictures and videos, several at once. Only where `CAN_PICK_PHOTOS`. */
export async function pickPhotos(): Promise<PickedFile[]> {
  if (WEB) return fromBrowser(await chooseOnWeb("image/*,video/*"));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const picker = require("expo-image-picker") as typeof import("expo-image-picker");
  const result = await picker.launchImageLibraryAsync({ mediaTypes: ["images", "videos"], allowsMultipleSelection: true, exif: true, quality: 1 });
  if (result.canceled) return [];
  return result.assets.map((asset, i) => {
    const copy = new File(asset.uri);
    const taken = takenFrom(asset.exif);
    const picture = asset.type !== "video" && asset.width > 0 && asset.height > 0;
    return {
      name: asset.fileName ?? `${asset.type === "video" ? t`Video` : t`Photo`} ${i + 1}`,
      size: asset.fileSize ?? copy.size ?? 0,
      read: () => copy.bytes(),
      slice: sliceOf(copy),
      discard: () => discardCopy(copy),
      kind: "photo",
      thumbFrom: { uri: asset.uri, mime: asset.mimeType ?? (asset.type === "video" ? "video/mp4" : "image/jpeg") },
      ...(picture ? { w: asset.width, h: asset.height } : {}),
      ...(taken === undefined ? {} : { taken }),
    } satisfies PickedFile;
  });
}
