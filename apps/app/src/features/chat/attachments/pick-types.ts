import { isSvg } from "./limits";
import type { PhotoAccess } from "./roll";
import type { Picked } from "./staging";

/** What a picker gave back: what was chosen (nothing, when cancelled), and why nothing could be asked for at all. */
export type PickResult = { picked: Picked[]; problem?: "denied" | "unavailable" };

export const NOTHING: PickResult = { picked: [] };

/** A chosen file's kind: a picture if its type says so, else a file. */
export function kindOfType(mime: string | undefined | null, name?: string | null): "image" | "file" {
  // an SVG is XML text that draws a picture: it goes up as a file your Sylo reads, never through the photo path (which keeps only raster pictures)
  if (isSvg(name ?? undefined, mime ?? undefined)) return "file";
  return mime?.toLowerCase().startsWith("image/") === true ? "image" : "file";
}

/**
 * Whether a picture's name says nothing: a phone's photo picker hands over its own number for the file (`1000000019.jpg`), a camera a random id
 * (`3f2a...-....jpg`, `image_picker_...`), and none of them is what the person would call it.
 */
export function isOpaqueName(name: string | undefined | null): boolean {
  const stem = (name ?? "").replace(/\.[A-Za-z0-9]{1,5}$/u, "").trim();
  if (stem === "") return true;
  if (/^\d{6,}$/u.test(stem)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(stem)) return true;
  if (/^[0-9a-f]{16,}$/iu.test(stem)) return true;
  return /^(image[_-]?picker|rn_image_picker|ImagePicker|cropped)/iu.test(stem) && /[0-9a-f]{8,}|\d{6,}/iu.test(stem);
}

/**
 * The name a picked picture is kept under: its own when it is one a person gave it (`pearl-6613.jpg`, `IMG_4021.HEIC`), else a dated, readable one
 * (`Photo 2026-11-03 14.22.07.jpg`, numbered after the first of several picked together), so the Library never lists a number from the picker.
 * `at` is when it was picked, as the person's clock has it.
 */
export function pickedName(name: string | undefined | null, mime: string | undefined | null, at: Date, nth = 0): string {
  if (name != null && !isOpaqueName(name)) return name;
  const ext = /\.([A-Za-z0-9]{1,5})$/u.exec(name ?? "")?.[1] ?? extensionOfType(mime);
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  const time = `${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}`;
  return `Photo ${day} ${time}${nth > 0 ? ` ${nth + 1}` : ""}.${ext}`;
}

/** The extension a picture's type gives it: its subtype (`png`, `webp`, `heic`), `jpg` for `jpeg` and for a type that says nothing. */
function extensionOfType(mime: string | undefined | null): string {
  const subtype = /^image\/([a-z0-9]{2,5})$/u.exec((mime ?? "").toLowerCase())?.[1];
  return subtype === undefined || subtype === "jpeg" ? "jpg" : subtype;
}

/** One of the newest photos on the phone, as the roll draws it. */
export type RecentPhoto = { id: string; uri: string; width: number; height: number; name: string };

/** What a roll photo hands to preparation: the library's id for it (iOS opens it by that) and the address it can be read at. */
export type RecentSource = { assetId: string; uri: string };

/** The photo roll's side of a picker: whether there is one, the permission, and the newest photos. */
export type RollSource = {
  available: () => boolean;
  access: () => Promise<PhotoAccess>;
  ask: () => Promise<PhotoAccess>;
  newest: (count: number) => Promise<RecentPhoto[]>;
};
