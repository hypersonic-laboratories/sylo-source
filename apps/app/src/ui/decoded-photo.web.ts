/**
 * The picture to draw behind the app on the web (and the Mac, Windows and Linux apps): the one on show once the browser has decoded it, and until then
 * the one drawn before it. An SVG image given a new address draws nothing until the new picture is read, so switching pictures (a tile, the picture
 * for dark at dusk, an edit kept) blanked the window, and every fade with it, for a frame or more. A change that keeps the same files (a veil, a tint)
 * is drawn at once.
 *
 *   const drawn = useDecodedPhoto(editorsCopy);     // a picture of a screen's own (the editor's preview)
 *
 * The picture behind the app is read once for every reader instead (design/drawn-photo.web.ts).
 */
import { useEffect, useState } from "react";

import type { BackdropPhoto } from "../design/backdrop-store";

/** Past this a picture is drawn as it is, read or not: a broken one must not keep the last one up for ever. */
const LONGEST_MS = 1500;

const sameFiles = (a: BackdropPhoto, b: BackdropPhoto) => a.uri === b.uri && a.surround === b.surround;

function decode(uri: string): Promise<void> {
  if (typeof Image === "undefined") return Promise.resolve();
  const img = new Image();
  img.src = uri;
  return typeof img.decode === "function" ? img.decode().catch(() => undefined) : Promise.resolve();
}

export function useDecodedPhoto(photo: BackdropPhoto | null): BackdropPhoto | null {
  const [ready, setReady] = useState<BackdropPhoto | null>(photo);
  const waits = photo !== null && ready !== null && !sameFiles(photo, ready);
  useEffect(() => {
    if (!waits || photo === null) {
      setReady(photo);
      return;
    }
    let live = true;
    const done = () => {
      if (live) setReady(photo);
    };
    const late = setTimeout(done, LONGEST_MS);
    void Promise.all([decode(photo.uri), decode(photo.surround)]).then(done);
    return () => {
      live = false;
      clearTimeout(late);
    };
  }, [photo, waits]);
  // none, the first, or the same files: as it is now; a new picture: the one before it until it is read
  return waits ? ready : photo;
}
