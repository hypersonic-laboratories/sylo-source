/**
 * The Undo after a call is deleted: on the Calls list and on the call's detail, wherever the person is when they delete it. The delete goes
 * when the toast does; Undo keeps the call.
 */

import { t } from "@lingui/core/macro";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Toast } from "@/ui/Toast";
import { useCalls } from "./store";

export function DeleteUndo() {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const pending = useCalls((s) => s.pendingDelete);
  return (
    <Toast
      message={pending === null ? null : t`Call deleted`}
      onDone={() => useCalls.getState().commitRemove()}
      action={{ label: t`Undo`, onPress: () => useCalls.getState().undoRemove() }}
      bottom={insets.bottom + 16}
    />
  );
}
