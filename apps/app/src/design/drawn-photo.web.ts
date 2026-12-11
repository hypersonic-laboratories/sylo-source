/**
 * The picture behind the app as the web draws it: the one on show once the browser has decoded it, and until then the one drawn before it (an SVG
 * image given a new address draws nothing until it is read). One value for every reader, so the words, the panels' tint, the window's colour and the
 * picture change in the same frame: the theme read the new picture at once while the backdrop still drew the old one, and for a moment (longer for a
 * large picture) a light look's dark words sat on the old dark picture and the title bar changed colour before the picture did.
 *
 * None, the first picture, or the same files (a veil, a tint, a record kept): at once. A newer picture wins over one still being read. Past
 * LONGEST_MS a picture is drawn as it is, read or not: a broken one must not keep the last one up for ever.
 */
import { create } from "zustand";

import { type BackdropPhoto, useBackdrop } from "./backdrop-store";

const LONGEST_MS = 1500;

const sameFiles = (a: BackdropPhoto, b: BackdropPhoto) => a.uri === b.uri && a.surround === b.surround;

function decode(uri: string): Promise<void> {
  if (typeof Image === "undefined") return Promise.resolve();
  const img = new Image();
  img.src = uri;
  return typeof img.decode === "function" ? img.decode().catch(() => undefined) : Promise.resolve();
}

const useDrawn = create<{ photo: BackdropPhoto | null }>(() => ({ photo: useBackdrop.getState().photo }));

/** Each picture asked to be drawn, in order: a slower decode of an older one never replaces a newer one. */
let turn = 0;

/** What the store does with a new picture on show: draw it now, or once it is read. Exported for its test. */
export function follow(photo: BackdropPhoto | null, read: (uri: string) => Promise<void> = decode): void {
  const mine = ++turn;
  const drawn = useDrawn.getState().photo;
  if (photo === null || drawn === null || sameFiles(photo, drawn)) {
    useDrawn.setState({ photo });
    return;
  }
  const done = () => {
    if (mine === turn) useDrawn.setState({ photo });
  };
  setTimeout(done, LONGEST_MS);
  void Promise.all([read(photo.uri), read(photo.surround)]).then(done);
}

useBackdrop.subscribe((now, was) => {
  if (now.photo !== was.photo) follow(now.photo);
});

export function useDrawnPhoto<T>(select: (photo: BackdropPhoto | null) => T): T {
  return useDrawn((s) => select(s.photo));
}

/** The picture drawn now, outside React (tests). */
export function drawnPhoto(): BackdropPhoto | null {
  return useDrawn.getState().photo;
}
