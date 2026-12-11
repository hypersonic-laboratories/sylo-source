import type { ReactNode } from "react";

import { DetailSheet, Text } from "@/ui";
import { useEscape } from "@/ui/escape";

/**
 * A dialog over the article (Share, Forget, Edit): the app's one detail panel (@/ui/DetailSheet) with a title above what it asks; a bottom sheet
 * on a phone, a card on a wide window, the page blurred and dimmed behind it. Escape, the grab handle's drag, the ✕ or a click on the
 * backdrop closes it.
 */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  // Escape on the web: this dialog's alone, never the article's or the globe's under it (@/ui/escape)
  useEscape(true, onClose);
  return (
    <DetailSheet
      label={title}
      onDismiss={onClose}
      header={
        <Text variant="title.3" accessibilityRole="header">
          {title}
        </Text>
      }
    >
      {children}
    </DetailSheet>
  );
}
