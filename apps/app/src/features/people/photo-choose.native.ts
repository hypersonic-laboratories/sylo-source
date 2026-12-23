/**
 * Choosing the person's own photo for their card, on a phone: the system's photo picker (no library permission), then the middle of the
 * picture as a small square JPEG, made again at each quality the card's photo asks for until it fits (core/people/photos.ts). The core
 * takes out everything but the picture itself. A page's picture is chosen the same way (features/mepedia/picture-choose.native.ts).
 */
import { decodeBase64url } from "@sylo/protocol/base64url";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import { pickPhotos } from "@/features/chat/attachments/pick";

/** Sharp on the largest disc it is drawn in (72 points at three pixels each). */
const EDGE = 256;

export type EncodePhoto = (quality: number) => Promise<Uint8Array | undefined>;

/** The photo chosen, as what gives it as a JPEG at a quality; undefined when none was. */
export async function choosePhoto(): Promise<EncodePhoto | undefined> {
  const { picked } = await pickPhotos(1);
  const source = picked[0]?.source;
  if (typeof source !== "string") return undefined;
  // opened once, upright, whatever the picker said of its size
  const opened = await manipulateAsync(source, [], { format: SaveFormat.JPEG, compress: 1 });
  const side = Math.min(opened.width, opened.height);
  const crop = { originX: Math.floor((opened.width - side) / 2), originY: Math.floor((opened.height - side) / 2), width: side, height: side };
  return async (quality) => {
    const made = await manipulateAsync(opened.uri, [{ crop }, { resize: { width: EDGE, height: EDGE } }], {
      format: SaveFormat.JPEG,
      compress: quality,
      base64: true,
    });
    return made.base64 === undefined
      ? undefined
      : decodeBase64url(
          made.base64
            .replaceAll("+", "-")
            .replaceAll("/", "_")
            .replace(/[=\s]+/gu, ""),
        );
  };
}
