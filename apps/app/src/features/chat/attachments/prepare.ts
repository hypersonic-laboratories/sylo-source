/**
 * Getting a chip's bytes ready to send, on the web: a picture is shrunk to 2048 pixels on its long edge and saved as a JPEG, which leaves its
 * camera and location details behind; a file is read as it is. The canvas is an OffscreenCanvas where the browser has one, else a page canvas.
 */
import { cleanMime, cleanName, fitTo, PHOTO_EDGE, PHOTO_QUALITY, uploadMime } from "./limits";
import type { Chip, Prepared } from "./staging";

async function readAll(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

async function toJpeg(blob: Blob): Promise<Blob> {
  // the browser turns the picture upright by its own orientation, so the JPEG needs none
  const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  try {
    const size = fitTo(bitmap.width, bitmap.height, PHOTO_EDGE) ?? { width: bitmap.width, height: bitmap.height };
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(size.width, size.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      // a picture with clear parts is flattened on white, as a JPEG has none
      context.fillStyle = "#fff";
      context.fillRect(0, 0, size.width, size.height);
      context.drawImage(bitmap, 0, 0, size.width, size.height);
      return await canvas.convertToBlob({ type: "image/jpeg", quality: PHOTO_QUALITY });
    }
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, size.width, size.height);
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((made) => (made ? resolve(made) : reject(new Error("no picture"))), "image/jpeg", PHOTO_QUALITY),
    );
  } finally {
    bitmap.close();
  }
}

export async function prepare(chip: Chip): Promise<Prepared> {
  const file = chip.source as Blob;
  if (chip.kind === "file") {
    return { bytes: await readAll(file), name: cleanName(chip.name, "File"), mime: uploadMime(chip.name, chip.mime) };
  }
  try {
    const jpeg = await toJpeg(file);
    return { bytes: await readAll(jpeg), name: cleanName(chip.name, "Photo", "jpg"), mime: "image/jpeg" };
  } catch {
    // a picture this browser can't open (HEIC in most): sent as it is, for your Sylo to read or turn away
    return { bytes: await readAll(file), name: cleanName(chip.name, "Photo"), mime: cleanMime(chip.mime) };
  }
}
