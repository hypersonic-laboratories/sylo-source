/**
 * "This browser may forget your login when the disk is full.", told once, as a toast, when the browser would not promise to keep the login's session
 * key through low disk (core/companion/storage-notice.ts). SessionBridge shows it for a kept login whose snapshot says `evictable`.
 */
import { t } from "@lingui/core/macro";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { layout } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Toast } from "@/ui/Toast";

export function StorageNotice({ shown, onDone }: { readonly shown: boolean; readonly onDone: () => void }) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const bottom = Math.max(insets.bottom, 16) + layout.hero + 28;
  return (
    <Toast
      message={shown ? t`This browser may forget your login when the disk is full.` : null}
      onDone={onDone}
      bottom={bottom}
      symbol="exclamationmark.circle"
    />
  );
}
