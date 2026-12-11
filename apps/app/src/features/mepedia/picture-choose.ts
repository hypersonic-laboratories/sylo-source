/**
 * Choosing a page's picture, on the web: the browser's own file chooser, then the middle of the picture as a 256 point square JPEG, a data
 * address small enough to keep on the device (about 15 KB). Leaves the camera's details behind, as a message's pictures do. Called from the
 * press itself, as a browser only opens a chooser for a click it knows a person made. A phone takes ./picture-choose.native.ts.
 */
import { pickPhotos } from "@/features/chat/attachments/pick";

export const PICTURE_EDGE = 256;
const QUALITY = 0.82;

/** The picture chosen as a data address, or undefined when none was (cancelled, or one that can't be read). */
export async function choosePicture(): Promise<string | undefined> {
  const { picked } = await pickPhotos(1);
  const file = picked[0]?.source;
  if (!(file instanceof Blob)) return undefined;
  try {
    // the browser turns the picture upright by its own orientation, so the JPEG needs none
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    try {
      const side = Math.min(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = PICTURE_EDGE;
      canvas.height = PICTURE_EDGE;
      const context = canvas.getContext("2d");
      if (!context) return undefined;
      // a picture with clear parts is flattened on white, as a JPEG has none
      context.fillStyle = "#fff";
      context.fillRect(0, 0, PICTURE_EDGE, PICTURE_EDGE);
      context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, PICTURE_EDGE, PICTURE_EDGE);
      return canvas.toDataURL("image/jpeg", QUALITY);
    } finally {
      bitmap.close();
    }
  } catch {
    return undefined;
  }
}
