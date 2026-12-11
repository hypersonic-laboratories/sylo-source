/** Undo the last change (a forgotten page comes back where it was): the toast over the tab. */
import { t } from "@lingui/core/macro";

import { haptic } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Toast } from "@/ui/Toast";

import type { PagesSource } from "../pages/source";

export function MepediaToast({ source, message, bottom }: { source: PagesSource; message: string | null; bottom: number }) {
  useLanguageUpdates();
  return (
    <Toast
      message={message}
      action={
        message === null
          ? undefined
          : {
              label: t`Undo`,
              onPress: () => {
                haptic("commit");
                source.does?.undo();
              },
            }
      }
      onDone={() => source.does?.dismissUndo()}
      bottom={bottom}
    />
  );
}
