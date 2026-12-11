/**
 * A signed-in build's Library: what your Sylo keeps, asked over the chat's connection (core/files: files_list, file_get, file_delete, usage_get;
 * core/chat/documents: artifacts_list, artifact_get, artifact_delete). One that finds no connection, or gets no answer, is unreadable or
 * "failed", so a screen keeps what it holds and a delete puts the item back, never a blank page or a lost file. Nothing here is a sample.
 */
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { FileRef } from "@sylo/protocol/client/files";

import { documentBody, documentLibraryPages, documentOp } from "@/core/chat/documents";
import { onOpen } from "@/core/chat/until-open";
import {
  appClear,
  fileBlob,
  fileBytes,
  fileDelete,
  fileLibrary,
  fileTree,
  fileUsage,
  itemsDelete,
  itemsRestore,
  itemsTrash,
  trashEmpty,
  trashList,
} from "@/core/files/files";
import { fileType } from "@/core/files/kind";
import { liveChat } from "@/features/chat/live-chat";

import type { LibrarySource } from "./source";
import type { AppFolder, AppFolderFile } from "./storage/folder";

const chatNow = () => liveChat()?.chat;

const KIND_OF: Readonly<Record<ReturnType<typeof fileType>, AppFolderFile["kind"]>> = {
  html: "html",
  svg: "image",
  markdown: "text",
  json: "text",
  csv: "sheet",
  text: "text",
  pdf: "pdf",
  image: "image",
  other: "other",
};

/** The files an app keeps in its own folder, newest first, as the list tags them (`app` and `appFolder`). */
async function folderOf(app: string): Promise<readonly FileRef[] | undefined> {
  const chat = chatNow();
  const refs = chat ? await fileLibrary(chat) : undefined;
  return refs?.filter((ref) => ref.appFolder === true && ref.app === app).sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? 1 : -1));
}
export const liveSource: LibrarySource = {
  files: async () => {
    const chat = chatNow();
    return chat ? fileLibrary(chat) : undefined;
  },
  tree: async () => {
    const chat = chatNow();
    return chat ? fileTree(chat) : undefined;
  },
  // the whole list when the last page came (the store may then drop what it did not see), else undefined; each page goes to `pages` as it arrives
  documents: async (pages) => {
    const chat = chatNow();
    if (!chat?.takesDocuments) return undefined;
    const all = new Map<string, ArtifactRef>();
    const whole = await documentLibraryPages(chat, {
      onPage: (refs) => {
        for (const ref of refs) all.set(ref.id, ref);
        pages?.onPage(refs);
      },
      stop: pages?.stop,
    });
    return whole ? [...all.values()] : undefined;
  },
  usage: async () => {
    const chat = chatNow();
    return chat ? fileUsage(chat) : undefined;
  },
  // an app's folder: the files of the list tagged for it, newest first; undefined where this Sylo does not tag them (the app's size is still told from `usage`)
  appFolder: async (app) => {
    const chat = chatNow();
    if (!chat?.takesAppFolders) return undefined;
    const refs = await folderOf(app);
    if (refs === undefined) return undefined;
    const files = refs.map((ref) => ({
      id: ref.id,
      name: ref.name,
      kind: KIND_OF[fileType({ name: ref.name, media: ref.media })],
      bytes: ref.size,
      at: Date.parse(ref.at),
    }));
    return { files, count: files.length } satisfies AppFolder;
  },
  // Clear deletes the folder and the saved items together. The figure is what that frees: the folder's bytes and the app's saved items (not the usage line's files, which also count what its tasks made)
  clearApp: async (app) => {
    const chat = chatNow();
    if (!chat?.takesAppFolders) return undefined;
    const refs = await folderOf(app);
    const usage = await fileUsage(chat);
    const freed = (refs ?? []).reduce((n, ref) => n + ref.size, 0) + (usage?.apps?.find((line) => line.app === app)?.data ?? 0);
    return (await appClear(chat, app)) === "done" ? { freed } : undefined;
  },
  bytes: async (id, options) => {
    const chat = chatNow();
    return chat ? fileBytes(chat, id, options) : { kind: "refused", code: "unavailable" };
  },
  blob: async (id, ref, options) => {
    const chat = chatNow();
    return chat ? fileBlob(chat, { id, ...ref }, options) : { kind: "refused", code: "unavailable" };
  },
  thumbWire: () => chatNow()?.thumbWire,
  documentBody: async (id) => {
    const chat = chatNow();
    return chat ? documentBody(chat, id) : { kind: "refused", code: "unavailable" };
  },
  onOpen: (kind, opened) => {
    const chat = chatNow();
    return chat ? onOpen(chat, () => (kind === "files" ? chat.takesFiles : chat.takesDocuments), opened) : () => undefined;
  },
  removeFile: async (id) => {
    const chat = chatNow();
    return chat ? fileDelete(chat, id) : "failed";
  },
  removeItems: async (ids) => {
    const chat = chatNow();
    return chat && (await itemsDelete(chat, ids)).ok ? "done" : "failed";
  },
  trashItems: async (ids, docs) => {
    const chat = chatNow();
    return chat && (await itemsTrash(chat, ids, docs)).ok ? "done" : "failed";
  },
  restoreItems: async (ids, docs) => {
    const chat = chatNow();
    return chat && (await itemsRestore(chat, ids, docs)).ok ? "done" : "failed";
  },
  docTrash: () => chatNow()?.takesDocTrash === true,
  emptyTrash: async (locked) => {
    const chat = chatNow();
    return chat && (await trashEmpty(chat, locked)).ok ? "done" : "failed";
  },
  trash: async () => {
    const chat = chatNow();
    return chat ? trashList(chat) : undefined;
  },
  removeDocument: async (id) => {
    const chat = chatNow();
    return chat && (await documentOp(chat, "delete", id)) ? "done" : "failed";
  },
};
