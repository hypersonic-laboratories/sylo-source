/**
 * Where the pictures of a session's transcript come from. They are not attachments your Sylo holds: the Mac the session runs on has them, and the Remote thread asks it
 * for each one part by part (apps/code/pictures.ts). So a picture of a transcript has an id of its own (`tp:`), and the chat's viewers (the tile, the lightbox) read it
 * from the source the thread provides, never from the attachment store. Outside a Remote thread there is no source, and such a picture says it has no preview.
 *
 *   isTranscriptPicture("tp:320678:1")          // true
 *   usePictureView(ref, "full", load)           // a BodyState, from the thread's source for a `tp:` id, else from the attachment store
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { createContext } from "react";

import type { BodyState } from "./body-store";

/** The start of the id of a picture of a session's transcript: `tp:<line>:<n>`, or `tp:e<line>:<n>` for one of the conversation a run carries on. */
export const TRANSCRIPT_ID = "tp:";

export const isTranscriptPicture = (id: string): boolean => id.startsWith(TRANSCRIPT_ID);

/** What one `SendUserFile` call handed over: its pictures as one tile grid, and the words it sent with them (`""` for none) under it. `key` is the first picture's id. */
export interface PictureGallery {
  readonly key: string;
  readonly caption: string;
  readonly pictures: readonly AttachmentRef[];
}

export interface PictureSource {
  /** The state of one picture now: `loading` before it has been asked for. */
  view(ref: AttachmentRef): BodyState;
  /** Called after each change of any picture's state. Returns the way to stop. */
  subscribe(listener: () => void): () => void;
  /** A screen shows this picture: it is asked for if it is not held, and kept while shown. Returns the release. */
  want(ref: AttachmentRef): () => void;
  /** The person tapped a picture that did not load: only that picture is asked for again. */
  retry(ref: AttachmentRef): void;
}

const NO_PREVIEW: BodyState = { status: "unavailable" };

/** What a picture outside a Remote thread has: nothing to ask. */
export const NO_PICTURES: PictureSource = {
  // one object, so a screen that reads it by snapshot sees no change
  view: () => NO_PREVIEW,
  subscribe: () => () => {},
  want: () => () => {},
  retry: () => {},
};

export const PictureSourceContext = createContext<PictureSource>(NO_PICTURES);
