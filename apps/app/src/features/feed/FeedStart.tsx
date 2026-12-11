/**
 * The Feed's first day: over the posts of a feed that does not know the person yet, one quiet block that asks what they are into. Topics to tap, one
 * button that writes the brief from them (the same save as the Feed instructions sheet), and Not now. It goes by itself once the feed has a brief of
 * the person's own. Flat on the page like Ideas' note for a new person, so the posts still start on the first screen.
 */
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { haptic, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, Text } from "@/ui";

import { briefFor, START_TOPICS, START_WORDS } from "./start";
import { useFeedStart } from "./start-store";

export function FeedStart({ save }: { save: (text: string) => Promise<boolean> }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  // a second tap in the same frame, before `saving` shows: one save at a time
  const busy = useRef(false);
  const [failed, setFailed] = useState(false);
  const hide = useFeedStart((s) => s.hide);

  const toggle = (key: string) => {
    haptic("select");
    setFailed(false);
    setPicked((now) => {
      const next = new Set(now);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const make = async () => {
    if (busy.current || picked.size === 0) return;
    busy.current = true;
    setSaving(true);
    setFailed(false);
    const ok = await save(briefFor(picked)).catch(() => false);
    busy.current = false;
    setSaving(false);
    // saved: the feed is no longer on its starting words, so the screen takes this block away
    if (!ok) setFailed(true);
  };

  return (
    <View style={styles.block} testID="feed-start">
      <Text variant="headline" accessibilityRole="header">
        {START_WORDS.title}
      </Text>
      <Text variant="subheadline" color="secondary">
        {START_WORDS.lede}
      </Text>
      <View style={styles.chips}>
        {START_TOPICS.map((topic) => {
          const on = picked.has(topic.key);
          return (
            <PressableScale
              key={topic.key}
              onPress={() => toggle(topic.key)}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={topic.label}
              style={[styles.chip, { backgroundColor: on ? colors.accent.subtle : colors.bg.sunken, borderColor: on ? colors.accent.border : "transparent" }]}
            >
              <Text variant="subheadline" color={on ? "accent" : "primary"}>
                {topic.label}
              </Text>
            </PressableScale>
          );
        })}
      </View>
      {failed ? (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite">
          {START_WORDS.failed}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button label={START_WORDS.make} onPress={make} loading={saving} dimmed={picked.size === 0} block={false} />
        <Button variant="ghost" label={START_WORDS.later} onPress={hide} haptic={null} block={false} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { paddingTop: 12, paddingBottom: 16, gap: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 4 },
  chip: {
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 18,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  actions: { flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 8 },
});
