/**
 * Customize: your Sylo's name, look, highlight colour and soul, the one place the name, look and soul are changed after the first run (the pencil
 * on the bust and the name open it, and Settings points here). The highlight colour is the device setting Settings → Appearance has too.
 *
 *   Name
 *   ┌────────────────────────────────────┐
 *   │ Sylo                       ( Edit ) │      Edit opens the naming plate in place: the plate, suggestions, Call it …
 *   └────────────────────────────────────┘
 *   Avatar
 *   ┌────────────────────────────────────┐
 *   │  ( 🦔 )  ( 🦊 )  ( 🐰 )              │      AvatarPicker, the component onboarding embeds
 *   │  ( 🦉 )  ( 🐻 )  ( 🦦 )  ( + )       │      "Create your own" only where RELEASE.yourSylo.ownAvatar
 *   └────────────────────────────────────┘
 *   How Sylo looks. Its name stays the same.
 *   Highlight colour
 *   ┌────────────────────────────────────┐
 *   │ (●) ( ) ( ) ( ) ( ) ( ) ( )         │      HighlightColour, the same row Appearance shows
 *   └────────────────────────────────────┘
 *   Soul
 *   ┌────────────────────────────────────┐
 *   │ You're warm, friendly and …        │      its personality, in six lines at most; the whole card opens the editor (./soul/SoulSheet)
 *   │ What every Sylo starts with ( Edit ) │      "Written by you" once it is yours
 *   └────────────────────────────────────┘
 *   How Sylo sounds and what it cares about. It reads it before every reply.
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { AvatarPicker } from "@/features/settings/AvatarPicker";
import { HighlightColour } from "@/features/settings/HighlightColour";
import { Group, Row } from "@/features/settings/parts";
import { LOOK_LINES } from "@/features/settings/words";
import { openInChat } from "@/features/things/handoff";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { useAgentName, usePersonName } from "@/state/onboarding";
import { Button, PressableScale, Text } from "@/ui";
import { NameEditor } from "../NameScreen";
import { previewOf } from "./soul/model";
import { useSoulSource, useSoulState } from "./soul/use-soul";
import { CUSTOMIZE_LINES, ownAvatarPrompt, SOUL_LINES } from "./words";

export function CustomizeTab() {
  const name = useAgentName();
  return (
    <>
      <NameGroup />
      <Group title={CUSTOMIZE_LINES.avatar} note={LOOK_LINES.avatar(name)}>
        <AvatarPicker onCreate={RELEASE.yourSylo.ownAvatar ? () => openInChat(ownAvatarPrompt()) : undefined} />
      </Group>
      <Group title={CUSTOMIZE_LINES.highlight} note={LOOK_LINES.highlight()}>
        <HighlightColour />
      </Group>
      <SoulGroup />
    </>
  );
}

/** Sylo's personality, as it reads it: the text, whose it is, and Edit. Not drawn until it is known, nor for a Sylo from before personalities. */
function SoulGroup() {
  const { colors } = useTheme();
  const name = useAgentName();
  const state = useSoulState(useSoulSource());
  if (state.status === "loading" || state.status === "older") return null;
  const preview = previewOf(state.text);
  const open = () => router.push("/sylo/soul");
  const whose = state.waiting
    ? SOUL_LINES.waiting
    : state.status === "offline" && !state.editable
      ? SOUL_LINES.offline
      : state.edited
        ? SOUL_LINES.isEdited
        : SOUL_LINES.isDefault;
  return (
    <Group title={CUSTOMIZE_LINES.soul} note={SOUL_LINES.note(name)} plain>
      <View style={styles.soul}>
        <PressableScale
          onPress={open}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={SOUL_LINES.editLabel(name)}
          accessibilityHint={state.text}
          testID="soul-text-card"
        >
          <View style={styles.soulLines}>
            {preview.blocks.map((block, at) =>
              block.kind === "p" ? (
                <Text key={`${at}:${block.text}`} variant="callout" style={styles.soulPara}>
                  {block.text}
                </Text>
              ) : (
                <View key={`${at}:${block.text}`} style={styles.soulItem}>
                  {block.marker ? (
                    <Text variant="callout" color="secondary" style={styles.soulNumber}>
                      {block.marker}
                    </Text>
                  ) : (
                    <View style={styles.soulBulletBox} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                      <View style={[styles.soulBullet, { backgroundColor: colors.text.tertiary }]} />
                    </View>
                  )}
                  <Text variant="callout" style={styles.soulItemText}>
                    {block.text}
                  </Text>
                </View>
              ),
            )}
            {preview.more > 0 ? (
              <Text variant="footnote" color="tertiary">
                {SOUL_LINES.more(preview.more)}
              </Text>
            ) : null}
          </View>
        </PressableScale>
        <View style={styles.soulFoot}>
          <Text variant="footnote" color="tertiary" style={styles.whose}>
            {whose}
          </Text>
          <Button
            label={CUSTOMIZE_LINES.edit}
            variant="secondary"
            block={false}
            onPress={open}
            accessibilityLabel={SOUL_LINES.editLabel(name)}
            testID="soul-edit"
          />
        </View>
      </View>
    </Group>
  );
}

/** The name in a plate, and Edit: it is changed in place, where it is read. */
function NameGroup() {
  useLanguageUpdates();
  const name = useAgentName();
  const person = usePersonName();
  const [editing, setEditing] = useState(false);
  return (
    <>
      <Group title={CUSTOMIZE_LINES.name} plain>
        {editing ? (
          <View style={styles.editor}>
            <NameEditor onDone={() => setEditing(false)} focusAfter={0} />
          </View>
        ) : (
          <View style={styles.plate}>
            <Text variant="title.2" numberOfLines={1} style={styles.name}>
              {name}
            </Text>
            <Button label={CUSTOMIZE_LINES.edit} variant="secondary" onPress={() => setEditing(true)} accessibilityLabel={t`Edit ${name}’s name`} />
          </View>
        )}
      </Group>
      {/* what it calls you lived in Settings; Settings no longer lists it, so it is changed here, beside its own name */}
      <Group plain>
        <Row title={t`What it calls you`} detail={person || t`Not set`} href={"/settings/your-name" as Href} accessibilityHint={t`What ${name} calls you`} />
      </Group>
    </>
  );
}

const styles = StyleSheet.create({
  plate: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  name: { flex: 1, minWidth: 0 },
  editor: { paddingHorizontal: 16, paddingBottom: 20 },
  soul: { paddingHorizontal: 18, paddingTop: 18, paddingBottom: 14, gap: 16 },
  soulLines: { gap: 10 },
  soulPara: { lineHeight: 22 },
  // a list item: its bullet in a column of its own, so a long item wraps under its words
  soulItem: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingStart: 4 },
  soulBulletBox: { width: 8, height: 22, alignItems: "center", justifyContent: "center" },
  soulBullet: { width: 5, height: 5, borderRadius: 2.5 },
  soulNumber: { minWidth: 18, lineHeight: 22, fontVariant: ["tabular-nums"] },
  soulItemText: { flex: 1, minWidth: 0, lineHeight: 22 },
  soulFoot: { flexDirection: "row", alignItems: "center", gap: 12 },
  whose: { flex: 1, minWidth: 0 },
});
