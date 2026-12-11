/**
 * Getting a chip's bytes ready to send, on a phone: a picture is shrunk to 2048 pixels on its long edge and saved as a JPEG at quality .82
 * (expo-image-manipulator), which leaves its camera and location details behind; a file is read as it is.
 */
import { File } from "expo-file-system";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";

import { cleanName, fitTo, PHOTO_EDGE, PHOTO_QUALITY, uploadMime } from "./limits";
import { sourceUri } from "./pick.native";
import type { Chip, Prepared } from "./staging";

async function readAll(uri: string): Promise<Uint8Array> {
  return new Uint8Array(await new File(uri).arrayBuffer());
}

async function toJpeg(source: string, known?: { w?: number; h?: number }): Promise<string> {
  let uri = source;
  let width = known?.w;
  let height = known?.h;
  if (width === undefined || height === undefined) {
    // a picture of unknown size is opened once to learn it
    const opened = await manipulateAsync(source, [], { format: SaveFormat.JPEG, compress: 1 });
    width = opened.width;
    height = opened.height;
    uri = opened.uri;
  }
  const size = fitTo(width, height, PHOTO_EDGE);
  const made = await manipulateAsync(uri, size === null ? [] : [{ resize: width >= height ? { width: size.width } : { height: size.height } }], {
    format: SaveFormat.JPEG,
    compress: PHOTO_QUALITY,
  });
  return made.uri;
}

export async function prepare(chip: Chip): Promise<Prepared> {
  const uri = await sourceUri(chip.source);
  if (chip.kind === "file") {
    return { bytes: await readAll(uri), name: cleanName(chip.name, "File"), mime: uploadMime(chip.name, chip.mime) };
  }
  return { bytes: await readAll(await toJpeg(uri, { w: chip.w, h: chip.h })), name: cleanName(chip.name, "Photo", "jpg"), mime: "image/jpeg" };
}
