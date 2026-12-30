/**
 * A browser's chats while its key page is locked (the chats spec, rule 55.2): the one line, and Unlock, which opens the key page's own sheet. In the box's
 * place in a chat; `inline` in the list's and the sidebar's.
 */
import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";

import { space } from "@/design";
import { WEB_KEY_WORDS } from "@/features/web-device/words";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, Text } from "@/ui";
import type { ChatsLock } from "./browser-lock";
import { lockedWords } from "./chat-words";

/** The widest a line over the box runs (pt), as ./ChatParts.tsx `Lines` keeps it. */
const LINE_W = 290;

export function LockedPlace({ lock, inline = false }: { lock: ChatsLock; inline?: boolean }) {
  useLanguageUpdates();
  return (
    <View style={inline ? styles.inline : styles.place} testID="chats-locked">
      <View style={inline ? undefined : styles.why} accessibilityLiveRegion="polite">
        <Text variant="subheadline" color="secondary" {...(inline ? {} : { align: "center" as const, style: styles.line })}>
          {lockedWords()}
        </Text>
      </View>
      <View style={inline ? styles.act : undefined}>
        <Button
          label={WEB_KEY_WORDS.unlock}
          accessibilityHint={t`Unlocks this computer, and your chats with it`}
          variant={inline ? "soft" : "ink"}
          size={inline ? "compact" : "default"}
          loading={lock.isUnlocking}
          onPress={lock.unlock}
          testID="chats-unlock"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  place: { gap: 16, paddingTop: 12, paddingBottom: 8 },
  why: { alignItems: "center", paddingHorizontal: space[24] },
  line: { maxWidth: LINE_W },
  inline: { gap: 10, paddingVertical: 12 },
  act: { alignSelf: "flex-start" },
});
