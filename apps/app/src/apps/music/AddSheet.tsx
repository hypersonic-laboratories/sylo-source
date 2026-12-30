/** Add songs: from this device, or from the Drive (the audio files in it that Music does not hold yet). A song your Sylo adds comes by itself. */
import { t } from "@lingui/core/macro";
import type { FileRef } from "@sylo/protocol/client/files";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { fileLibrary } from "@/core/files/files";
import { useTheme } from "@/design";
import { liveChat, subscribeLive } from "@/features/chat/live-chat";
import { ErrorLine } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, PressableScale, Text } from "@/ui";
import { DetailSheet } from "@/ui/DetailSheet";
import { useSheetClose } from "@/ui/useSheetClose";
import { addFromDevice, heldDigests, pickAudio } from "./add";
import { causeOf, clears, type Line } from "./add-line";
import { music, useMusic } from "./data/store";
import { Art, sym } from "./parts";
import { alreadyWords, deviceAddWords, refusalWords } from "./words";

export function AddSheet() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { leaving, close } = useSheetClose("/music");
  const held = useMusic((s) => s.tracks);
  const [line, setLine] = useState<Line | undefined>(undefined);
  const [linkUp, setLinkUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drive, setDrive] = useState<FileRef[] | undefined>(undefined);
  const [chosen, setChosen] = useState<readonly string[]>([]);

  // a line the connection made goes when Music and Files can be reached again
  useEffect(() => {
    let watched: ReturnType<typeof liveChat>;
    let unwatch = (): void => undefined;
    const sync = () => {
      const now = liveChat();
      if (now?.chat !== watched?.chat) {
        unwatch();
        watched = now;
        unwatch = now ? now.chat.subscribe(sync) : () => undefined;
      }
      setLinkUp(now?.chat.takesMusic === true && now.chat.takesFiles === true);
    };
    const unlink = subscribeLive(sync);
    sync();
    return () => {
      unlink();
      unwatch();
    };
  }, []);
  useEffect(() => setLine((now) => (now && clears(now, linkUp) ? undefined : now)), [linkUp]);

  const fromDevice = async () => {
    setBusy(true);
    setLine(undefined);
    try {
      const done = await addFromDevice({
        pick: pickAudio,
        chat: () => liveChat()?.chat,
        onLink: subscribeLive,
        add: (ids) => music.add(ids, "upload"),
        onProgress: (n, total) => setLine({ text: t`Adding ${n} of ${total}`, cause: "progress" }),
        held: async (chat) => {
          const files = await fileLibrary(chat);
          return files && heldDigests(files, music.useMusic.getState().tracks);
        },
      });
      if (done === undefined) return;
      if (done.why !== undefined) setLine({ text: deviceAddWords(done.added, done.why), cause: causeOf(done.why) });
      else if (done.already !== undefined) setLine({ text: alreadyWords(done.added, done.already), cause: "other" });
      else close();
    } finally {
      setBusy(false);
    }
  };

  const openDrive = async () => {
    const chat = liveChat()?.chat;
    const files = chat ? await fileLibrary(chat) : undefined;
    if (!files) return setLine({ text: refusalWords({ code: "offline" }, "add"), cause: "offline" });
    const kept = heldDigests(files, held);
    setDrive(files.filter((file) => file.media.startsWith("audio/") && file.trashed === undefined && held[file.id] === undefined && !kept.has(file.sha256)));
  };
  useEffect(() => {
    if (drive?.length === 0) setLine({ text: t`There are no songs in your Drive that Music does not have.`, cause: "other" });
  }, [drive]);

  const addChosen = async () => {
    setBusy(true);
    const answer = await music.add(chosen, "drive");
    setBusy(false);
    if (answer.ok) close();
    else setLine({ text: refusalWords(answer, "add"), cause: causeOf(answer.code) });
  };

  return (
    <DetailSheet label={t`Add songs`} leaving={leaving} onDismiss={() => close()}>
      <View style={styles.body}>
        {drive === undefined ? (
          <>
            <Button label={t`From this device`} onPress={() => void fromDevice()} loading={busy} block />
            <Button label={t`From your Drive`} variant="secondary" onPress={() => void openDrive()} block />
            <Text variant="footnote" color="secondary">
              {t`Or ask your Sylo to add a song you send it.`}
            </Text>
          </>
        ) : (
          <>
            {drive.map((file) => {
              const on = chosen.includes(file.id);
              return (
                <PressableScale
                  key={file.id}
                  onPress={() => setChosen(on ? chosen.filter((id) => id !== file.id) : [...chosen, file.id])}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={file.name}
                  containerStyle={styles.row}
                  style={styles.row}
                >
                  <Art title={file.name} size={40} />
                  <Text variant="body" numberOfLines={1} style={styles.name}>
                    {file.name}
                  </Text>
                  <SymbolView
                    name={sym(on ? "checkmark.circle.fill" : "circle", on ? "check_circle" : "radio_button_unchecked")}
                    size={22}
                    tintColor={on ? colors.accent.solid : colors.text.tertiary}
                  />
                </PressableScale>
              );
            })}
            <Button
              label={t({ message: `Add ${chosen.length}`, context: "a number of songs" })}
              onPress={() => void addChosen()}
              disabled={chosen.length === 0 || busy}
              loading={busy}
              block
            />
          </>
        )}
        {line ? <ErrorLine text={line.text} /> : null}
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52 },
  name: { flex: 1, minWidth: 0 },
});
