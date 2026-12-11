import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { layout, radius } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Skeleton, SkeletonBlock, SkeletonText } from "@/ui/Skeleton";
import { useChatMax } from "./useChatColumn";

/**
 * The chat while its history is on its way (a device's first sync): a few turns in the thread's own shapes, at its foot, where the newest
 * messages land. The skeleton's own delay keeps a quick load from showing them at all; `delay` 0 draws them from the first frame (Remote's thread, which always has a read to wait for).
 * `exit` "cut": they leave with no exit of their own (ui/Skeleton `exit`), for a wait that whatever replaces it covers in the same frame.
 */
export function ChatBones({ delay, exit }: { delay?: number; exit?: "fade" | "cut" } = {}) {
  useLanguageUpdates();
  return (
    <View style={styles.foot}>
      <Skeleton
        loading
        label={t`Loading your chat`}
        bones={<Turns />}
        {...(delay === undefined ? null : { delay })}
        {...(exit === undefined ? null : { exit })}
      />
    </View>
  );
}

function Turns() {
  const colMax = useChatMax();
  return (
    <View style={[styles.turns, { maxWidth: colMax }]}>
      <SkeletonBlock width="58%" height={44} radius={radius.bubble} style={styles.yours} />
      <SkeletonText variant="body" lines={3} widths={["100%", "92%", "48%"]} style={styles.reply} />
      <SkeletonBlock width="44%" height={44} radius={radius.bubble} style={styles.yours} />
      <SkeletonText variant="body" lines={2} widths={["96%", "64%"]} style={styles.reply} />
    </View>
  );
}

const styles = StyleSheet.create({
  foot: { flex: 1, alignSelf: "stretch", justifyContent: "flex-end" },
  turns: { gap: 20, width: "100%", alignSelf: "center", paddingHorizontal: layout.gutter.compact },
  yours: { alignSelf: "flex-end" },
  reply: { width: "86%" },
});
