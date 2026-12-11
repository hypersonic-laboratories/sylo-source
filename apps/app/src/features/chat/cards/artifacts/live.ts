/**
 * A signed-in build's documents: asked of your Sylo over the connection (core/chat/documents.ts: artifacts_list, artifact_get, artifact_delete,
 * artifact_keep). One that finds no connection, or gets no answer, is "unavailable", so the reader says it could not open the document and
 * offers Try again, never a blank page. A written, changed or gone document reaches the cards by the chat's own snapshot
 * (features/chat/thread-map.ts), not through here. Nothing here is a sample.
 */
import { documentBody, documentLibrary, documentOp } from "@/core/chat/documents";
import { onOpen } from "@/core/chat/until-open";
import { itemsTrash } from "@/core/files/files";
import { liveChat } from "@/features/chat/live-chat";

import type { ArtifactSource } from "./source";

const chatNow = () => liveChat()?.chat;

export const liveSource: ArtifactSource = {
  listed: () => [...(chatNow()?.getSnapshot().documents ?? [])],
  library: async () => {
    const chat = chatNow();
    return chat ? documentLibrary(chat) : [];
  },
  body: async (id, have) => {
    const chat = chatNow();
    return chat ? documentBody(chat, id, have) : { kind: "refused", code: "unavailable" };
  },
  // where documents go to Trash (capability `doc_trash`) a delete is a Move to Trash, as the Drive's is; elsewhere artifact_delete, for good
  remove: async (id) => {
    const chat = chatNow();
    if (!chat) return false;
    return chat.takesDocTrash ? (await itemsTrash(chat, [], [id])).ok : documentOp(chat, "delete", id);
  },
  keep: async (id, kept) => {
    const chat = chatNow();
    return chat ? documentOp(chat, "keep", id, kept) : false;
  },
  onOpen: (opened) => {
    const chat = chatNow();
    return chat ? onOpen(chat, () => chat.takesDocuments, opened) : () => undefined;
  },
};
