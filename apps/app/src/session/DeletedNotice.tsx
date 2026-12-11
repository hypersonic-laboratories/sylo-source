/**
 * "Your account was deleted.", told once, as a toast over wherever the person lands once the purge took their account: a deletion that takes
 * time says when it's done. SessionBridge shows it when the deletion core kept that it happened (src/core/deletion/deleted-notice.ts).
 *
 * Dev (__DEV__): `?deleted=1` on any address shows it, for headless screenshots.
 */
import { t } from "@lingui/core/macro";
import { useGlobalSearchParams } from "expo-router";
import { useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { layout } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Toast } from "@/ui/Toast";

export function DeletedNotice({ shown, onDone }: { readonly shown: boolean; readonly onDone: () => void }) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { deleted: dev } = useGlobalSearchParams<{ deleted?: string }>();
  const [isDevShown, setDevShown] = useState(() => __DEV__ && dev === "1");
  const done = () => {
    setDevShown(false);
    onDone();
  };
  // above the start's button, which a phone keeps at the bottom
  const bottom = Math.max(insets.bottom, 16) + layout.hero + 28;
  return <Toast message={shown || isDevShown ? t`Your account was deleted.` : null} onDone={done} bottom={bottom} symbol="checkmark.circle" />;
}
