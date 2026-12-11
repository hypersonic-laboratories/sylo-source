/**
 * The attachments over the live chat: what your Sylo says of an upload goes to the staging, what it says of a picture or a file's words goes to
 * the store the bubbles read, and a change of connection lets the queue go on (features/chat/link.ts, for as long as the chat is linked).
 */
import type { ChatStore as CoreChat } from "@/core/chat/store";

import { sendLine } from "../live-chat";
import { bind, hear as hearBody, resume, retryFailed } from "./body-store";
import { resetDesk } from "./desk";
import { MAX_ATTACHMENTS } from "./limits";
import { linkChanged, setChatAttachMax, staging } from "./state";

export function linkAttachments(chat: CoreChat): () => void {
  staging.reset();
  resetDesk();
  setChatAttachMax(chat.attachLimit);
  const unbind = bind({ request: (ids, view) => chat.requestAttachments(ids, view), takes: () => chat.takesAttachments });
  const unhear = chat.onAttachments((event) => {
    if (event.kind === "attach_result") staging.hear(event);
    else hearBody(event);
  });
  let synced = chat.getSnapshot().isSynced;
  const unsubscribe = chat.subscribe(() => {
    const now = chat.getSnapshot().isSynced;
    setChatAttachMax(chat.attachLimit);
    staging.poke();
    // a message whose pictures are up goes once the connection takes it
    sendLine.poke();
    linkChanged();
    // asked of a connection that closed: asked again once the next one has caught up
    if (now && !synced) retryFailed();
    synced = now;
    // what waited for a connection that takes attachments goes now
    resume();
  });
  linkChanged();
  return () => {
    unsubscribe();
    unhear();
    unbind();
    staging.reset();
    setChatAttachMax(MAX_ATTACHMENTS);
    resetDesk();
    linkChanged();
  };
}
