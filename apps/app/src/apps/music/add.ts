/**
 * Adding songs: the system's picker for audio files, the upload of each into the Drive's `Music` folder, and the add that follows. A song over the Drive's
 * 10 MB is refused before anything is sent. Nothing here keeps a name or a byte.
 */
import { encodeBase64url } from "@sylo/protocol/base64url";
import { File } from "expo-file-system";
import { Platform } from "react-native";

import type { ChatStore } from "@/core/chat/store";
import { untilOpen } from "@/core/chat/until-open";
import { type DriveCode, fileTree, fileUpload, folderMake, type UploadFile } from "@/core/files/files";
import { sha256 } from "@/core/platform/sha256";
import { discardCopy } from "@/features/library/discard-copy";
import type { Answer } from "./data/store";
import { MAX_SONG_BYTES } from "./model";

export const MUSIC_FOLDER = "Music";

/** The browser's own file input, opened from the press, for audio only; resolves with what was chosen or nothing. */
function chooseOnWeb(): Promise<globalThis.File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "audio/*";
    input.multiple = true;
    input.style.display = "none";
    const done = (files: globalThis.File[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => done([...(input.files ?? [])]));
    input.addEventListener("cancel", () => done([]));
    document.body.appendChild(input);
    input.click();
  });
}

/** A chosen file; `discard` deletes the chooser's copy of it in the app's cache (a phone's picker makes one). */
export type PickedSong = UploadFile & { readonly discard?: () => void };

/** "Add songs": audio files from this device, several at once. */
export async function pickAudio(): Promise<PickedSong[]> {
  if (Platform.OS === "web") {
    return (await chooseOnWeb()).map((file) => ({ name: file.name, size: file.size, read: async () => new Uint8Array(await file.arrayBuffer()) }));
  }
  // the picker's module is read when it is used, so a binary without it never fails to load Music
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const chooser = require("expo-document-picker") as typeof import("expo-document-picker");
  const result = await chooser.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: "audio/*" });
  if (result.canceled) return [];
  return result.assets.map((asset) => {
    const copy = new File(asset.uri);
    return { name: asset.name, size: asset.size ?? copy.size ?? 0, read: () => copy.bytes(), discard: () => discardCopy(copy) };
  });
}

/** The id of the person's `Music` folder, made when there is none. */
export async function musicFolder(chat: ChatStore): Promise<string | null | undefined> {
  const tree = await fileTree(chat);
  if (!tree) return undefined;
  if (!chat.takesDriveFolders) return null;
  const found = tree.folders.find((folder) => folder.name === MUSIC_FOLDER && folder.parent === undefined && folder.trashed === undefined);
  if (found) return found.id;
  const made = await folderMake(chat, MUSIC_FOLDER, null);
  return made.ok && made.id !== undefined ? made.id : undefined;
}

/** A song that was not kept: the Drive's reason, `unreadable` (the picked file or the chooser failed) or `no_connection` (no connection came back in time). */
export type SongFailure = DriveCode | "unreadable" | "no_connection";

export interface Uploaded {
  readonly ids: string[];
  /** How many picked songs were not sent because Music holds a song with the same bytes (or an earlier pick of this one did). */
  readonly already: number;
  /** Why each song that was not kept was not, in the order sent: the screen says the first. */
  readonly failures: SongFailure[];
}

/** An upload that comes back `unavailable` this soon never got going (the connection was still opening): it is sent once more, after the pause. */
const COLD_MS = 5_000;
const COLD_PAUSE_MS = 2_000;
/** How long the add waits for a connection to link after the pick: the phone lets go of it while the chooser is open. */
const LINK_MS = 15_000;

/** Sends each file into `Music`, one at a time (the Files desk takes one), and tells the ids that were kept and why the rest were not. Each picked copy is discarded as its upload ends. */
export async function uploadSongs(
  chat: ChatStore,
  files: readonly PickedSong[],
  onProgress?: (done: number, total: number) => void,
  held?: ReadonlySet<string>,
): Promise<Uploaded> {
  const ids: string[] = [];
  let already = 0;
  const seen = new Set(held);
  const failures: SongFailure[] = [];
  const sendable: PickedSong[] = [];
  for (const file of files) {
    if (file.size > MAX_SONG_BYTES) {
      failures.push("too_large");
      file.discard?.();
    } else sendable.push(file);
  }
  try {
    // a stopped connection ends here at once; one coming back is waited for, as the Drive's uploader does
    if (sendable.length > 0 && !(await untilOpen(chat, () => chat.takesFiles))) {
      failures.push(...sendable.map((): SongFailure => "no_connection"));
      return { ids, already, failures };
    }
    const folder = sendable.length > 0 ? await musicFolder(chat) : null;
    if (folder === undefined) {
      failures.push(...sendable.map((): DriveCode => "unavailable"));
      return { ids, already, failures };
    }
    for (const [index, file] of sendable.entries()) {
      onProgress?.(index, sendable.length);
      try {
        if (held !== undefined) {
          // hashed before it is sent: a song whose bytes Music holds makes no second Drive file
          const digest = encodeBase64url(sha256(await file.read()));
          if (seen.has(digest)) {
            already += 1;
            continue;
          }
          seen.add(digest);
        }
        const began = Date.now();
        let sent = await fileUpload(chat, file, { folder });
        if (!sent.ok && sent.code === "unavailable" && Date.now() - began < COLD_MS) {
          await new Promise<void>((resolve) => setTimeout(resolve, COLD_PAUSE_MS));
          sent = await fileUpload(chat, file, { folder });
        }
        if (sent.ok && sent.id !== undefined) ids.push(sent.id);
        else failures.push(sent.ok ? "unavailable" : sent.code);
      } catch {
        // only a throw from reading the picked file reaches here: the connection answers with a code, never a throw
        failures.push("unreadable");
      } finally {
        file.discard?.();
      }
    }
    onProgress?.(sendable.length, sendable.length);
    return { ids, already, failures };
  } finally {
    for (const file of sendable) file.discard?.();
  }
}

export interface DeviceAdd {
  /** How many songs were kept and added to the library. */
  readonly added: number;
  /** How many picked songs Music already held, so none was sent. Absent when none. */
  readonly already?: number;
  /** The reason a song was not added (a connection reason before a too-large one), none when all were. */
  readonly why?: SongFailure | Extract<Answer, { ok: false }>["code"];
}

export interface DeviceAddDeps {
  readonly pick: () => Promise<PickedSong[]>;
  /** The linked chat now, if there is one. Read after the pick, never before: the chooser takes the app to the background and the connection goes with it. */
  readonly chat: () => ChatStore | undefined;
  /** Calls `listener` each time a chat links or lets go; returns the unsubscribe. */
  readonly onLink: (listener: () => void) => () => void;
  readonly add: (ids: readonly string[]) => Promise<Answer>;
  /** The base64url SHA-256 of each file Music holds a song of, read once the chat is open; undefined skips the check. */
  readonly held?: (chat: ChatStore) => Promise<ReadonlySet<string> | undefined>;
  readonly onProgress?: (done: number, total: number) => void;
}

/**
 * A chat that takes Files now or within `LINK_MS`; none when it does not come. The phone lets go of its connection while the chooser is open and the
 * chooser's answer arrives before the reconnect starts, so a chat that is stopped for a moment is waited for, not refused.
 */
function openChatSoon({ chat, onLink }: Pick<DeviceAddDeps, "chat" | "onLink">): Promise<ChatStore | undefined> {
  return new Promise((resolve) => {
    let watched: ChatStore | undefined;
    let unwatch = (): void => undefined;
    let off = (): void => undefined;
    const end = (found: ChatStore | undefined) => {
      clearTimeout(timer);
      off();
      unwatch();
      resolve(found);
    };
    const check = () => {
      const now = chat();
      if (now?.takesFiles) return end(now);
      if (now !== watched) {
        unwatch();
        watched = now;
        unwatch = now ? now.subscribe(check) : () => undefined;
      }
    };
    const timer = setTimeout(() => end(undefined), LINK_MS);
    off = onLink(check);
    check();
  });
}

/** "From this device" as one flow: pick, take the chat, wait for it to open, upload, then add. `undefined` when nothing was chosen. */
export async function addFromDevice(deps: DeviceAddDeps): Promise<DeviceAdd | undefined> {
  let files: PickedSong[];
  try {
    files = await deps.pick();
  } catch {
    return { added: 0, why: "unreadable" };
  }
  if (files.length === 0) return undefined;
  const chat = await openChatSoon(deps);
  if (!chat) {
    for (const file of files) file.discard?.();
    return { added: 0, why: "no_connection" };
  }
  const sent = await uploadSongs(chat, files, deps.onProgress, await deps.held?.(chat));
  const answer = sent.ids.length > 0 ? await deps.add(sent.ids) : undefined;
  if (answer && !answer.ok) return { added: 0, why: answer.code };
  // a lost connection is said before a too-large song: the connection is what the person can fix and retry
  const why = sent.failures.find((code) => code !== "too_large") ?? sent.failures[0];
  return { added: sent.ids.length, ...(sent.already > 0 ? { already: sent.already } : {}), ...(why === undefined ? {} : { why }) };
}

/** The digests of the files that hold a song of Music's, from the Drive's list: what a pick or a Drive file is compared with. */
export function heldDigests(
  files: readonly { readonly id: string; readonly sha256: string }[],
  songs: Readonly<Record<string, { readonly file: string }>>,
): Set<string> {
  const kept = new Set(Object.values(songs).map((song) => song.file));
  return new Set(files.filter((file) => kept.has(file.id)).map((file) => file.sha256));
}
