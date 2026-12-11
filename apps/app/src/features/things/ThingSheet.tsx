/**
 * A task, opened (/things/[id]): the app's one sheet (ui/DetailSheet) over the dimmed list on every platform: a bottom sheet
 * with a grabber on the phone, a centred card with a Close on a wide window. A click outside, Escape or a drag down closes it, and so does the
 * grabber's Dismiss.
 *
 * The page itself is ThingPage; a to-do's "..." sits beside the card's Close (the phone: in a slim row under the grabber). Closing fades the
 * sheet out, then pops back to the list.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useRef } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { DIALOG_PAD, SettingsDialog } from "@/features/settings/shell/dialog";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { Text, useSheetClose } from "@/ui";
import { Skeleton } from "@/ui/Skeleton";
import { useSidePanel } from "@/ui/side-panel";
import { thingTitle } from "./run-title";
import type { ThingsSource } from "./shape";
import { TaskMore } from "./TaskMenu";
import { ThingPage } from "./ThingPage";
import { ThingPageBones } from "./ThingsBones";
import { ThingsToast } from "./ThingsParts";
import type { Thing } from "./types";

/** The card's width on a wide window; on the phone the sheet is the window's. */
const SHEET_W = 598;

export function ThingSheet({
  thing,
  source,
  now,
  loading,
  words,
}: {
  thing: Thing | undefined;
  source: ThingsSource;
  now: number;
  loading: boolean;
  /** What the sheet says when there is no such task. */
  words: string;
}) {
  useLanguageUpdates();
  // a sticker's card waits for the sheet to close (the queue keeps it), never opens over it
  useHoldCelebrations("task-sheet", true);
  // fade, then back to the list (a link that arrived alone has the list put in its place)
  const { leaving, close } = useSheetClose("/things");
  // a reminder cancelled here, or one that fired while its page was open, leaves the list: its page goes with it, not to "isn't here anymore"
  const wasReminder = useRef(false);
  if (thing?.reminder) wasReminder.current = true;
  const gone = !thing && !loading && wasReminder.current;
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);
  const { width } = useWindowDimensions();
  // beside the page the sheet is the side panel, whatever width the person gave it
  const side = useSidePanel();
  const column = (side.fits ? side.width : Math.min(width, SHEET_W)) - DIALOG_PAD * 2;
  return (
    // the card's own Close (DetailSheet's bar) or the phone's grabber is the way out; a to-do's "..." stands beside it
    <SettingsDialog
      label={thing ? thingTitle(thing) : t`Task`}
      docks
      leaving={leaving}
      onDismiss={() => close()}
      maxWidth={SHEET_W}
      scroll={false}
      aside={thing?.todo && source.todo ? <TaskMore thing={thing} todo={source.todo} tone="secondary" /> : undefined}
    >
      <View style={styles.body}>
        <ScrollView contentContainerStyle={styles.content} alwaysBounceVertical={false}>
          {thing || loading ? (
            <Skeleton loading={loading} label={t`Loading this task`} bones={<ThingPageBones />}>
              {thing ? <ThingPage thing={thing} source={source} now={now} width={column} leave={close} /> : null}
            </Skeleton>
          ) : (
            <Text variant="title.3">{words}</Text>
          )}
        </ScrollView>
        <ThingsToast undo={source.undo} only={thing?.id ?? ""} bottom={16} />
      </View>
    </SettingsDialog>
  );
}

const styles = StyleSheet.create({
  body: { flexShrink: 1, minHeight: 0 },
  content: { padding: DIALOG_PAD },
});
