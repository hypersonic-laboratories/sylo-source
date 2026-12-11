/**
 * The sheet that is open over the Drive, whichever screen opened it: Details (the phone's; the wide web docks it), Move, a name for a new folder or a rename, and
 * the ask before folders are deleted. One place, so the phone and the wide web say and do the same.
 */

import { t } from "@lingui/core/macro";
import { MOCK } from "@/api";
import { useAppsRecord } from "@/apps/record";
import { announce } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { TabMenu } from "@/nav/TabAction";
import { useSession } from "@/session/session";
import { addToMusic, addToMusicWords } from "./add-to-music";
import { DetailsBody, DetailsSheet, FolderDetails } from "./DetailsView";
import { ForeverSheet, NameSheet, NewSheet } from "./DriveSheets";
import { movable } from "./drive-nav";
import type { DriveTree } from "./drive-tree";
import { MovePicker } from "./MovePicker";
import type { LibraryItem } from "./types";
import type { DriveActions } from "./use-drive-actions";
import type { DriveNav } from "./use-drive-nav";

export function DriveSheetHost({
  nav,
  tree,
  items,
  now,
  actions,
  onOpen,
  addItems,
}: {
  nav: DriveNav;
  tree: DriveTree;
  items: readonly LibraryItem[];
  now: number;
  actions: DriveActions;
  onOpen: (id: string) => void;
  /** What the New sheet offers (the phone's Drive); without them there is no New sheet. */
  addItems?: TabMenu["items"];
}) {
  useLanguageUpdates();
  const { sheet, setSheet, go, cwd } = nav;
  const chat = useSession((s) => s.chat);
  const musicOn = useAppsRecord().added("music");
  if (!sheet) return null;
  const close = () => setSheet(null);

  if (sheet.kind === "add") return addItems ? <NewSheet items={addItems} onDismiss={close} /> : null;

  if (sheet.kind === "new") {
    return <NameSheet title={t`New folder`} action={t`Create`} placeholder={t`Folder name`} onSubmit={(name) => actions.make(name, cwd)} onDismiss={close} />;
  }

  if (sheet.kind === "move") {
    return (
      <MovePicker
        tree={tree}
        items={items}
        ids={sheet.ids}
        onMove={(to) => actions.move(sheet.ids, to)}
        onMovedIn={() => actions.movedIn(sheet.ids.length)}
        make={actions.make}
        onDismiss={close}
      />
    );
  }

  if (sheet.kind === "forever") {
    // the documents your Sylo wrote have no Trash yet: their delete is for good, so it holds first
    const ids = sheet.ids;
    const count = ids.length;
    const first = items.find((i) => i.id === ids[0])?.title ?? "";
    return (
      <ForeverSheet
        title={count === 1 ? t`Delete ${first} forever?` : t`Delete ${count} documents forever?`}
        label={t`Delete forever`}
        action={count === 1 ? t`Delete ${first} forever` : t`Delete ${count} documents forever`}
        onConfirm={() => actions.deleteDocuments(ids)}
        onDismiss={close}
      />
    );
  }

  const id = sheet.id;
  const folder = tree.node(id);
  const item = folder ? undefined : items.find((i) => i.id === id);
  if (!folder && !item) return null;

  if (sheet.kind === "rename") {
    return (
      <NameSheet
        title={t`Rename`}
        action={t`Rename`}
        initial={folder?.name ?? (item && item.kind !== "link" ? item.file.name : (item?.title ?? ""))}
        onSubmit={(name) => actions.rename(id, name)}
        onDismiss={close}
      />
    );
  }

  const can = folder !== undefined || (item !== undefined && movable(item, MOCK));
  const parts = {
    onMove: can ? () => setSheet({ kind: "move", ids: [id] }) : undefined,
    onRename: can ? () => setSheet({ kind: "rename", id }) : undefined,
    onDelete: () => {
      close();
      actions.remove([id]);
    },
    deletes: actions.deletes([id]),
    // an audio file of the person's Files, while Music is added: it joins their songs (the desk reads its tags); a refusal is told in a line
    onAddToMusic:
      musicOn && chat?.takesMusic && item !== undefined && item.kind !== "link" && item.file.id !== undefined && item.file.mime.startsWith("audio/")
        ? () => {
            close();
            announce(t`Adding ${item.title} to Music`);
            void addToMusic(chat, item.file.id as string).then((answer) => announce(addToMusicWords(item.title, answer)));
          }
        : undefined,
  };
  // a folder opens into itself; a file opens on its page. Where goes to that folder
  const onGo = (to: string | null) => {
    close();
    go(to);
  };
  return (
    <DetailsSheet onDismiss={close}>
      {folder ? (
        <FolderDetails
          folder={folder}
          tree={tree}
          items={items}
          now={now}
          actions={{
            ...parts,
            onOpen: () => {
              close();
              go(folder.id);
            },
          }}
          onGo={onGo}
        />
      ) : item ? (
        <DetailsBody
          item={item}
          tree={tree}
          now={now}
          actions={{
            ...parts,
            onOpen:
              item.kind === "link"
                ? undefined
                : () => {
                    close();
                    onOpen(item.id);
                  },
          }}
          onGo={onGo}
        />
      ) : null}
    </DetailsSheet>
  );
}
