/**
 * Remove a Hub app, asked first: the app's one detail panel (@/ui/DetailSheet), a bottom sheet on a phone and a card on a wide window.
 *
 *   Remove Price Watch?
 *   Removes Price Watch and the 214 MB it keeps.
 *   ( Save its files to Drive )     only when its folder has files, and this Sylo can move them
 *   ( Remove )                      deletes what it keeps
 *   ( Cancel )
 *
 * Saving moves the app's files into the person's Files, marked as from the app, and only then removes it; a save that does not go through removes
 * nothing. A security withdrawal never comes here: the Hub's own pull deletes, and offers nothing.
 */
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useAppsRecord } from "@/apps/record";
import { appFilesKeep } from "@/core/files/files";
import { duration, haptic, ms } from "@/design";
import { liveChat } from "@/features/chat/live-chat";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, DetailSheet, Text } from "@/ui";
import { librarySource } from "../library/source";
import { REMOVE_LINES, type Removal, removeApp, useRemoval } from "./removal";

/** What the app keeps now: its folder's files and bytes, and its saved items. Undefined where this Sylo does not say. */
async function keptBy(app: string): Promise<{ files: number; bytes: number } | undefined> {
  const folder = await librarySource.appFolder(app, Date.now());
  if (folder === undefined) return undefined;
  const usage = await librarySource.usage();
  const data = usage?.apps?.find((line) => line.app === app)?.data ?? 0;
  return { files: folder.count, bytes: folder.files.reduce((n, f) => n + f.bytes, 0) + data };
}

export function RemoveSheetHost({ say }: { say: (line: string, assertive?: boolean) => void }) {
  const removal = useRemoval((s) => s.removal);
  const close = useRemoval((s) => s.close);
  return removal ? <RemoveSheet removal={removal} onClose={close} say={say} /> : null;
}

function RemoveSheet({ removal, onClose, say }: { removal: Removal; onClose: () => void; say: (line: string, assertive?: boolean) => void }) {
  useLanguageUpdates();
  const apps = useAppsRecord();
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState<"save" | "remove" | undefined>(undefined);
  const [kept, setKept] = useState<{ files: number; bytes: number } | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    let live = true;
    void keptBy(removal.app).then((found) => live && setKept(found));
    return () => {
      live = false;
    };
  }, [removal.app]);
  const close = () => {
    if (leaving) return;
    setLeaving(true);
    timer.current = setTimeout(onClose, ms(duration.quick));
  };
  // the save is offered where there is something to save and this Sylo can move it
  const canSave = kept !== undefined && kept.files > 0 && liveChat()?.chat.takesAppFolders === true;
  const go = async (save: boolean) => {
    if (busy) return;
    setBusy(save ? "save" : "remove");
    const chat = liveChat()?.chat;
    await removeApp(
      {
        keep: () => (chat ? appFilesKeep(chat, removal.app) : Promise.resolve("failed")),
        remove: () => apps.removeHub(removal.app),
        say,
        done: () => haptic("success"),
      },
      removal.title,
      save,
    );
    setBusy(undefined);
    close();
  };
  return (
    <DetailSheet
      label={REMOVE_LINES.title(removal.title)}
      avoidKeyboard={false}
      leaving={leaving}
      onDismiss={() => close()}
      header={
        <Text variant="title.2" accessibilityRole="header">
          {REMOVE_LINES.title(removal.title)}
        </Text>
      }
    >
      <View style={styles.body}>
        <Text variant="body" color="secondary">
          {REMOVE_LINES.body(removal.title, kept?.bytes)}
        </Text>
        <View style={styles.acts}>
          {canSave ? <Button label={REMOVE_LINES.save} loading={busy === "save"} onPress={() => void go(true)} /> : null}
          <Button label={REMOVE_LINES.remove} variant="danger" loading={busy === "remove"} onPress={() => void go(false)} />
          <Button label={REMOVE_LINES.cancel} variant="ghost" onPress={() => close()} />
        </View>
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14 },
  acts: { gap: 8 },
});
