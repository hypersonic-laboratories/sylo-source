/**
 * What a photo item is drawn from. A photo of the samples or of a page is an address it already has; a picture your Sylo made (a photo whose `remote` is
 * the document that holds its WebP) is fetched by id when a tile or the viewer draws it (../chat/cards/artifacts/picture-cache.ts).
 *
 *   usePhotoImage(item, wanted)   // { image, phase, retry }: `image` is undefined until the picture is there
 */
import { usePictureUri } from "../chat/cards/artifacts/picture-cache";
import type { ImageRef, PhotoItem } from "./types";

/** The document id that holds the picture's WebP, or undefined for a photo that carries its own address. */
export const madePictureId = (item: PhotoItem): string | undefined => (item.remote?.kind === "document" ? item.remote.id : undefined);

export function usePhotoImage(
  item: PhotoItem,
  wanted = true,
): { image: ImageRef | undefined; phase: "loading" | "ready" | "failed" | "gone"; retry: () => void } {
  const id = madePictureId(item);
  const made = usePictureUri({ id: id ?? "" }, wanted && id !== undefined);
  if (id === undefined) return { image: item.photo.image, phase: "ready", retry: () => undefined };
  return { image: made.uri === undefined ? undefined : { uri: made.uri }, phase: made.phase, retry: made.retry };
}
