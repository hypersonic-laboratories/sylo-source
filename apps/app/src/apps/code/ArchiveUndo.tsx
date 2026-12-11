/**
 * The few seconds to take a session back after putting it away: a note at the foot of the screen with Undo, as the app's other Undo notes are. It is drawn once, where
 * the person is looking: over the composer and its chips (`thread`), or, while the phone's sidebar is open (the sidebar sits under the app's card, which has slid away
 * with the note on it), over the sidebar's list above its footer (`sidebar`, through the app sidebar's `Over` seam).
 */
import { t } from "@lingui/core/macro";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useSideChats } from "@/features/sidechats/store";
import { useLanguageUpdates } from "@/i18n/updates";
import { Toast } from "@/ui/Toast";

import { COMPOSER_ROOM } from "./chrome";
import { useMarks } from "./marks";
import { icons } from "./Parts";

/** pt between the note and the sidebar's footer. */
const OVER_FOOT = 8;

function UndoNote({ bottom }: { bottom: number }) {
  useLanguageUpdates();
  const last = useMarks((s) => s.last);
  return (
    <Toast
      key={last?.id ?? 0}
      message={last?.words ?? null}
      symbol={icons.archive}
      onDone={() => useMarks.getState().settle()}
      action={{ label: t`Undo`, onPress: () => useMarks.getState().undo() }}
      bottom={bottom}
    />
  );
}

/**
 * Over the thread's composer and its chips: the note never covers the model the person is reading, at any width. Not while the sidebar is open over it.
 */
export function ArchiveUndo() {
  const insets = useSafeAreaInsets();
  const sidebarOpen = useSideChats((s) => s.drawer);
  return sidebarOpen ? null : <UndoNote bottom={insets.bottom + COMPOSER_ROOM} />;
}

/** Over the open sidebar's list, above its footer. */
export function SidebarUndo({ foot }: { foot: number }) {
  const sidebarOpen = useSideChats((s) => s.drawer);
  return sidebarOpen ? <UndoNote bottom={foot + OVER_FOOT} /> : null;
}
