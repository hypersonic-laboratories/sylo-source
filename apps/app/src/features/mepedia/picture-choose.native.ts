/**
 * Choosing a page's picture, on a phone: the system's photo picker (no library permission), then the middle of the picture as a 256 point
 * square JPEG kept as a data address (expo-image-manipulator), about 15 KB. The web takes ./picture-choose.ts.
 */
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";

import { pickPhotos } from "@/features/chat/attachments/pick";

export const PICTURE_EDGE = 256;
const QUALITY = 0.82;

/** The picture chosen as a data address, or undefined when none was (cancelled, or one that can't be read). */
export async function choosePicture(): Promise<string | undefined> {
  const { picked } = await pickPhotos(1);
  const chosen = picked[0];
  if (chosen === undefined || typeof chosen.source !== "string") return undefined;
  try {
    let uri = chosen.source;
    let width = chosen.w;
    let height = chosen.h;
    if (width === undefined || height === undefined) {
      // a picture of unknown size is opened once to learn it
      const opened = await manipulateAsync(uri, [], { format: SaveFormat.JPEG, compress: 1 });
      ({ uri, width, height } = opened);
    }
    const side = Math.min(width, height);
    const made = await manipulateAsync(
      uri,
      [
        { crop: { originX: Math.floor((width - side) / 2), originY: Math.floor((height - side) / 2), width: side, height: side } },
        { resize: { width: PICTURE_EDGE, height: PICTURE_EDGE } },
      ],
      { format: SaveFormat.JPEG, compress: QUALITY, base64: true },
    );
    return made.base64 === undefined ? undefined : `data:image/jpeg;base64,${made.base64}`;
  } catch {
    return undefined;
  }
}
