/**
 * Choosing a picture as the app's background: the phone's photo picker (no library permission) or the browser's own file chooser, then the picture
 * is made into a background on this device (design/backdrop/import.ts). Called from the press itself, as a browser only opens a chooser for a click
 * it knows a person made.
 */
import { Platform } from "react-native";

import { type Imported, importPicture } from "@/design/backdrop/import";
import { fromFiles } from "@/features/chat/attachments/paste";
import { pickPhotos } from "@/features/chat/attachments/pick";

import { isHeic, MOST_BYTES } from "./add-rules";

import { forgetPicked, forgetPicture, openPicture } from "./open-picture";

export { forgetPicture };

type Failed = Extract<Imported, { ok: false }>;
/** What was made of a chosen picture, or why nothing was: as the picture's import says, and `heic` for an iPhone's picture this browser can't open. */
export type Chosen = Imported | (Omit<Failed, "why"> & { why: Failed["why"] | "heic" });

/**
 * What was made of the picture chosen; null when none was (the chooser closed). `matte`: the page's colour, for a picture with clear parts.
 * `began`: called once a picture has been picked and the work on it begins. `file`: a picture a computer was handed by a drop or a paste
 * (./AddBackgroundSheet.tsx), used in place of the chooser.
 */
export async function chooseBackground(matte: string, began?: () => void, file?: File): Promise<Chosen | null> {
  const { picked } = file === undefined ? await pickPhotos(1) : fromFiles([file]);
  const chosen = picked[0];
  if (chosen === undefined) return null;
  // a browser decodes the whole file first: one past the size a computer takes is refused before it is read (./add-rules.ts). A phone's picker
  // hands over its own copy, which its photo library has already opened, and keeps the limit it always had (the pixels')
  if (Platform.OS === "web" && chosen.size > MOST_BYTES) {
    forgetPicture(chosen.preview);
    return { ok: false, why: "too-large" };
  }
  began?.();
  try {
    const made = await importPicture(await openPicture({ source: chosen.source, width: chosen.w, height: chosen.h }, matte));
    // a picture that failed part-way: the files it got as far as writing are the picture in the clear, and go now
    if (!made.ok) for (const uri of made.leftover ?? []) forgetPicture(uri);
    // an iPhone's picture where the browser has no way to open it: said as such, so the person knows to save it as a JPEG
    if (!made.ok && made.why === "unreadable" && Platform.OS === "web" && isHeic(chosen.name, chosen.mime)) return { ...made, why: "heic" };
    return made;
  } finally {
    // the chooser made a preview address for a chat's attachment strip, which holds the whole file in a browser's memory: there is no strip here
    forgetPicture(chosen.preview);
    // and the copy of the photo a phone's picker left in the app's cache: the whole photo, in the clear
    forgetPicked(chosen.source);
  }
}
