/**
 * What the Drive's controls do, once, for the phone and the wide web: the Add menu's pickers, move, rename, make a folder and delete. A refusal shows as
 * the Drive's notice (the Toast); a delete is a Move to Trash, the store's own (with its Undo).
 */
import { plural, t } from "@lingui/core/macro";
import { useMemo } from "react";

import { MOCK } from "@/api";
import { announce } from "@/design";
import { movable } from "./drive-nav";
import { makeFolder, moveItems, type OpAnswer, renameItem } from "./drive-ops";
import type { DriveTree } from "./drive-tree";
import { pickFiles, pickPhotos } from "./pick-files";
import { useLibrary } from "./store";
import { deleteKind } from "./trash";
import type { LibraryItem } from "./types";
import { startUploads } from "./uploads";
import type { DriveNav } from "./use-drive-nav";

const notify = (words: string) => useLibrary.setState({ notice: words });

export type DriveActions = ReturnType<typeof useDriveActions>;

export function useDriveActions(nav: DriveNav, tree: DriveTree, items: readonly LibraryItem[]) {
  const { cwd, setSheet, setSelected, clear } = nav;
  return useMemo(() => {
    const upload = async (pick: typeof pickFiles) => {
      try {
        const files = await pick();
        if (files.length === 0) return;
        startUploads(files, cwd);
        announce(files.length === 1 ? t`Uploading ${files[0].name}` : plural(files.length, { one: "Uploading # file", other: "Uploading # files" }));
      } catch {
        notify(t`Couldn’t open your files. Try again.`);
      }
    };

    /** Moves what can be moved to `to`; resolves with the refusal's words, or nothing when it went. */
    const move = async (ids: readonly string[], to: string | null): Promise<string | undefined> => {
      const ok = ids.filter((id) => tree.node(id) || movable(items.find((i) => i.id === id) ?? ({} as LibraryItem), MOCK));
      if (ok.length === 0) return t`Your Sylo keeps that where it is`;
      const answer = await moveItems(ok, to);
      if (!answer.ok) return answer.words;
      clear();
      announce(plural(ok.length, { one: "Moved it", other: "Moved # items" }));
      return undefined;
    };

    /** The items went into Locked from the picker: they are no longer here to be selected, as after any move. */
    const movedIn = (count: number) => {
      setSelected([]);
      announce(plural(count, { one: "Moved it into Locked", other: "Moved # items into Locked" }));
    };

    /** A move from a drag or a button that has no sheet of its own to show a refusal in: the notice says it. */
    const moveNow = async (ids: readonly string[], to: string | null) => {
      const words = await move(ids, to);
      if (words) notify(words);
    };

    const make = (name: string, parent: string | null): Promise<OpAnswer> => makeFolder(name, parent);
    const rename = (id: string, name: string): Promise<OpAnswer> => renameItem(id, name);

    const isDocument = (id: string) => items.find((i) => i.id === id)?.remote?.kind === "document";
    /** What a delete of `ids` does, for the words of the button that sends it: by the same test `remove` goes by. */
    const deletes = (ids: readonly string[]) => deleteKind(ids, isDocument, useLibrary.getState().docTrash());

    /** A delete is a Move to Trash, at once, with an Undo in the Toast; where documents have no Trash (no `doc_trash`) they hold first. */
    const remove = (ids: readonly string[]) => {
      if (ids.length === 0) return;
      if (useLibrary.getState().docTrash()) {
        const docs = ids.filter(isDocument);
        const going = ids.filter((id) => !isDocument(id));
        const folders = going.filter((id) => tree.node(id));
        const files = going.filter((id) => !tree.node(id) && !folders.some((f) => tree.inside(items.find((i) => i.id === id)?.inFolder, f)));
        if (folders.length) useLibrary.getState().removeMixed([...files, ...docs], folders);
        else useLibrary.getState().remove([...files, ...docs]);
        clear();
        return;
      }
      const documents = ids.filter(isDocument);
      const folders = ids.filter((id) => tree.node(id));
      // a file inside a folder that goes is already going with it
      const files = ids.filter((id) => !isDocument(id) && !tree.node(id) && !folders.some((f) => tree.inside(items.find((i) => i.id === id)?.inFolder, f)));
      if (files.length || folders.length) useLibrary.getState().removeMixed(files, folders);
      if (documents.length) setSheet({ kind: "forever", ids: documents });
      else clear();
    };
    const deleteDocuments = (ids: readonly string[]) => {
      useLibrary.getState().removeDocuments(ids);
      clear();
    };

    return { upload: () => upload(pickFiles), photos: () => upload(pickPhotos), move, movedIn, moveNow, make, rename, remove, deletes, deleteDocuments };
  }, [cwd, tree, items, setSheet, setSelected, clear]);
}
