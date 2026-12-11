/** What the screens read of the attachments: a picture's source for a view (the local copy of what this device sent, else your Sylo's), and a file's words. */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { useCallback, useContext, useEffect, useRef, useSyncExternalStore } from "react";

import { type BodyState, keyOf, pin, retry, useBodies, type View, want } from "./body-store";
import { useDesk } from "./desk";
import { isTranscriptPicture, PictureSourceContext } from "./picture-source";

/** One attachment's state in a view, asked for while a screen shows it (and held for it). `enabled` false asks for nothing. */
export function useBody(id: string, view: View, enabled = true): BodyState | undefined {
  const state = useBodies((s) => s.bodies[keyOf(id, view)]);
  useEffect(() => {
    if (!enabled) return;
    const release = pin([id], view);
    want([id], view);
    return release;
  }, [id, view, enabled]);
  return state;
}

/**
 * A picture's state in a view. A picture of a session's transcript is the thread's own (its thumbnail and its full view are the same bytes, one fetch); any other is an
 * attachment your Sylo holds. Both hooks always run, so a screen never changes how many it calls.
 */
export function usePictureView(ref: AttachmentRef, view: "thumb" | "full", enabled = true): BodyState | undefined {
  const mine = isTranscriptPicture(ref.id);
  const own = useBody(ref.id, view, enabled && !mine);
  const source = useContext(PictureSourceContext);
  const theirs = useSyncExternalStore(
    source.subscribe,
    () => source.view(ref),
    () => source.view(ref),
  );
  // the ref object is rebuilt each time the thread folds; the picture is its id, so a fold must not release the want and make it again
  const latest = useRef(ref);
  latest.current = ref;
  const id = ref.id;
  useEffect(() => {
    if (!mine || !enabled) return;
    return source.want(latest.current);
  }, [mine, enabled, source, id]);
  return mine ? theirs : own;
}

/** What a picture is drawn from in a view: the picture this device sent from, when it still holds one, else what your Sylo gave. */
export function usePicture(ref: AttachmentRef, view: "thumb" | "full"): BodyState {
  const local = useDesk((s) => s.held[ref.id]?.preview);
  // a picture still going up with its message is not your Sylo's yet: asked for, it would be found gone
  const going = useDesk((s) => s.held[ref.id]?.going === true);
  const body = usePictureView(ref, view, local === undefined && !going);
  if (local !== undefined) return { status: "ready", uri: local };
  return body ?? { status: "loading" };
}

/** The person tapped a picture that did not load: only that picture is asked for again (both its views, where it has been asked in both). */
export function retryPicture(ref: AttachmentRef): void {
  retry(ref.id, "thumb");
  retry(ref.id, "full");
}

/**
 * The tap on a picture that did not load, by whose picture it is: one of a session's transcript is asked of the thread's source again, any other of your Sylo
 * (`retryPicture`). Only that picture is asked for again.
 */
export function usePictureRetry(): (ref: AttachmentRef) => void {
  const source = useContext(PictureSourceContext);
  return useCallback((ref) => (isTranscriptPicture(ref.id) ? source.retry(ref) : retryPicture(ref)), [source]);
}
