/**
 * What the person does to their own folders and files, in one place for every screen (capability `drive_folders`): make a folder, move, rename, delete a
 * folder. Each is one ask to your Sylo answered by its `files_result`; the lists then change by what your Sylo says (`folder`, `file`, `folder_gone`),
 * and the sample-data build does the same to its samples in memory. A refusal comes back as plain words for the screen to show, never a code.
 */

import { t } from "@lingui/core/macro";
import { useSyncExternalStore } from "react";
import { MOCK } from "@/api";
import { type DriveAnswer, type DriveCode, folderMake, itemRename, itemsMove } from "@/core/files/files";
import { driveFullTitle } from "@/core/files/storage-words";
import { liveChat } from "@/features/chat/live-chat";
import { useSession } from "@/session/session";
import { buildTree, canMoveInto, type DriveFolder, depthOf, MAX_DEPTH, uniqueName } from "./drive-tree";
import { useLibrary } from "./store";
import type { LibraryItem } from "./types";

export type OpAnswer = { ok: true; id?: string; name?: string } | { ok: false; words: string };

type Op = "make" | "move" | "rename";

/** A refusal in the person's words. */
export function opWords(code: DriveCode, op: Op): string {
  switch (code) {
    case "limit_reached":
      return t`A folder can hold 10,000 items. Make a folder inside it.`;
    case "invalid":
      return op === "move" ? t`That can’t go there` : t`That name can’t be used`;
    case "busy":
      return t`Your Sylo is busy. Try again.`;
    case "full":
      return driveFullTitle();
    case "not_found":
      return t`That isn’t in your Drive any more`;
    case "device_required":
      return t`Do this from the app, not from a browser`;
    case "unsupported":
      return t`Your Sylo can’t do this yet`;
    default:
      return t`Couldn’t do that. Try again.`;
  }
}

const chatNow = () => liveChat()?.chat;

const answered = (answer: DriveAnswer, op: Op): OpAnswer =>
  answer.ok
    ? { ok: true, ...(answer.id === undefined ? {} : { id: answer.id }), ...(answer.name === undefined ? {} : { name: answer.name }) }
    : { ok: false, words: opWords(answer.code, op) };

/** Whether this connection takes folders and uploads (the sample-data build always does); a screen shows none of the folder or Add controls without it. */
export function driveAvailable(): boolean {
  return MOCK || chatNow()?.takesDriveFolders === true;
}

/** `driveAvailable`, kept up to date: a screen re-draws when the connection comes or goes. */
export function useDriveAvailable(): boolean {
  const chat = useSession((s) => s.chat);
  return useSyncExternalStore(
    chat?.subscribe ?? noStore,
    () => MOCK || chat?.takesDriveFolders === true,
    () => MOCK,
  );
}
const noStore = () => () => undefined;

const NOT_THERE: OpAnswer = { ok: false, words: opWords("unavailable", "make") };

export async function makeFolder(name: string, parent: string | null): Promise<OpAnswer> {
  if (MOCK) return sampleMake(name, parent);
  const chat = chatNow();
  return chat ? answered(await folderMake(chat, name, parent), "make") : NOT_THERE;
}

/** `ids`: files' and folders' ids (a library item's id for a stored file is its file id); `to`: the folder, `null` for the top. */
export async function moveItems(ids: readonly string[], to: string | null): Promise<OpAnswer> {
  if (MOCK) return sampleMove(ids, to);
  const chat = chatNow();
  return chat ? answered(await itemsMove(chat, ids, to), "move") : NOT_THERE;
}

export async function renameItem(id: string, name: string): Promise<OpAnswer> {
  if (MOCK) return sampleRename(id, name);
  const chat = chatNow();
  return chat ? answered(await itemRename(chat, id, name), "rename") : NOT_THERE;
}

// ─────────────────────────────────────────────────────────────── the sample-data build: the same, in memory

let made = 0;
const sampleFolderId = () => `d-new-${(made += 1)}`;

/** The folder an item is in and the name it goes by. */
const titleOf = (item: LibraryItem): string => ("file" in item && item.file ? item.file.name : item.title);

function sampleMake(name: string, parent: string | null): OpAnswer {
  const wanted = name.trim();
  if (!wanted) return { ok: false, words: t`Give it a name` };
  const { folders } = useLibrary.getState();
  const tree = buildTree(folders);
  if (parent !== null && !tree.node(parent)) return NOT_THERE;
  if (depthOf(tree, parent) >= MAX_DEPTH) return { ok: false, words: opWords("limit_reached", "make") };
  const taken = tree.kids(parent).map((f) => f.name);
  const used = uniqueName(wanted, taken, "folder");
  // an existing folder of that name is the answer, as the server gives it
  const same = tree.kids(parent).find((f) => f.name.normalize("NFC").toLowerCase() === wanted.normalize("NFC").toLowerCase());
  if (same) return { ok: true, id: same.id, name: same.name };
  const now = Date.now();
  const folder: DriveFolder = { id: sampleFolderId(), name: used, ...(parent === null ? {} : { parent }), at: now, changed: now };
  useLibrary.setState({ folders: [...folders, folder] });
  return { ok: true, id: folder.id, name: used };
}

function sampleMove(ids: readonly string[], to: string | null): OpAnswer {
  const { folders, items } = useLibrary.getState();
  const tree = buildTree(folders);
  if (to !== null && !tree.node(to)) return NOT_THERE;
  if (!canMoveInto(tree, ids, to)) return { ok: false, words: t`A folder can’t go inside itself` };
  const moving = new Set(ids);
  if (to !== null && depthOf(tree, to) >= MAX_DEPTH) return { ok: false, words: opWords("limit_reached", "move") };
  const now = Date.now();
  // names must stay unique where they land: what is already there, then each one moved in turn
  const folderNames = tree
    .kids(to)
    .filter((f) => !moving.has(f.id))
    .map((f) => f.name);
  const fileNames = items.filter((i) => (i.inFolder ?? null) === to && !moving.has(i.id)).map(titleOf);
  const nextFolders = folders.map((f) => {
    if (!moving.has(f.id)) return f;
    const name = uniqueName(f.name, folderNames, "folder");
    folderNames.push(name);
    const { parent: _parent, ...rest } = f;
    return { ...rest, name, ...(to === null ? {} : { parent: to }), changed: now };
  });
  const nextItems = items.map((item) => {
    if (!moving.has(item.id)) return item;
    const name = uniqueName(titleOf(item), fileNames);
    fileNames.push(name);
    const { inFolder: _in, ...rest } = item;
    return renamed({ ...rest, ...(to === null ? {} : { inFolder: to }) } as LibraryItem, name, now);
  });
  useLibrary.setState({ folders: nextFolders, items: nextItems });
  return { ok: true };
}

/** An item under another name: its title and, for a stored file, its file's name. */
function renamed(item: LibraryItem, name: string, now: number): LibraryItem {
  if (name === titleOf(item)) return item;
  if (item.kind === "link") return { ...item, title: name };
  return { ...item, title: name, file: { ...item.file, name, changed: now } } as LibraryItem;
}

function sampleRename(id: string, name: string): OpAnswer {
  const wanted = name.trim();
  if (!wanted) return { ok: false, words: t`Give it a name` };
  const { folders, items } = useLibrary.getState();
  const now = Date.now();
  const folder = folders.find((f) => f.id === id);
  if (folder) {
    const used = uniqueName(
      wanted,
      folders.filter((f) => f.id !== id && f.parent === folder.parent).map((f) => f.name),
      "folder",
    );
    useLibrary.setState({ folders: folders.map((f) => (f.id === id ? { ...f, name: used, changed: now } : f)) });
    return { ok: true, id, name: used };
  }
  const item = items.find((i) => i.id === id);
  if (!item) return NOT_THERE;
  const used = uniqueName(wanted, items.filter((i) => i.id !== id && (i.inFolder ?? null) === (item.inFolder ?? null)).map(titleOf));
  useLibrary.setState({ items: items.map((i) => (i.id === id ? renamed(i, used, now) : i)) });
  return { ok: true, id, name: used };
}
