/**
 * A phone draws the picture behind the app as an image view, which keeps what it showed until the new picture is read (./SkyBackdrop.tsx): nothing to
 * wait for here. The web's waits for the browser to decode it (./decoded-photo.web.ts).
 */
import type { BackdropPhoto } from "../design/backdrop-store";

export function useDecodedPhoto(photo: BackdropPhoto | null): BackdropPhoto | null {
  return photo;
}
