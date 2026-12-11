/**
 * The newest photos across the top of the attach sheet, edge to edge in one row that scrolls sideways, as many whole ones across as the width holds and one cut off at
 * the edge. A photo is a quiet square until it is decoded, then shows; a tap chooses it (a check that becomes its number, and a ring) and a second
 * tap takes it back. The row draws a screenful first and the rest as it scrolls.
 */

import { t } from "@lingui/core/macro";
import { Image } from "expo-image";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { memo, useCallback, useMemo } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import type { RecentPhoto } from "./pick-types";
import { ROLL_GAP, type RollItem } from "./roll";

const itemKey = (item: RollItem) => item.id;
const Gap = () => <View style={{ width: ROLL_GAP }} />;

export function PhotoRoll({
  items,
  chosen,
  size,
  onToggle,
  onCamera,
  onAllow,
}: {
  items: readonly RollItem[];
  chosen: readonly string[];
  size: number;
  onToggle: (id: string) => void;
  onCamera: () => void;
  onAllow: (how: "ask" | "settings") => void;
}) {
  useLanguageUpdates();
  const order = useMemo(() => new Map(chosen.map((id, at) => [id, at + 1])), [chosen]);
  const layoutOf = useCallback((_: unknown, index: number) => ({ length: size + ROLL_GAP, offset: (size + ROLL_GAP) * index, index }), [size]);
  return (
    <FlatList
      horizontal
      data={items}
      extraData={order}
      keyExtractor={itemKey}
      renderItem={({ item }) =>
        item.kind === "photo" ? (
          <Tile photo={item.photo} size={size} n={order.get(item.id) ?? 0} onToggle={onToggle} />
        ) : item.kind === "camera" ? (
          <ActionTile size={size} icon={{ ios: "camera.fill", android: "photo_camera", web: "photo_camera" }} label={t`Camera`} onPress={onCamera} />
        ) : (
          <ActionTile
            size={size}
            icon={{ ios: "photo.badge.plus", android: "photo_library", web: "photo_library" }}
            label={item.how === "ask" ? t`Allow photo access` : t`Allow in Settings`}
            onPress={() => onAllow(item.how)}
          />
        )
      }
      getItemLayout={layoutOf}
      initialNumToRender={6}
      maxToRenderPerBatch={8}
      windowSize={5}
      showsHorizontalScrollIndicator={false}
      style={[styles.roll, { height: size }]}
      ItemSeparatorComponent={Gap}
      keyboardShouldPersistTaps="handled"
      accessibilityLabel={t`Your newest photos`}
    />
  );
}

/** A tile that is not a photo: the camera shortcut, or the one that gets the photos allowed. A quiet square with an icon and a word. */
function ActionTile({ size, icon, label, onPress }: { size: number; icon: SymbolViewProps["name"]; label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.action, { width: size, height: size, backgroundColor: colors.bg.sheetWell, opacity: pressed ? 0.7 : 1 }]}
    >
      <SymbolView name={icon} size={26} weight="medium" tintColor={colors.text.secondary} />
      <Text variant="caption" color="secondary" numberOfLines={2} style={styles.actionLabel}>
        {label}
      </Text>
    </Pressable>
  );
}

const Tile = memo(function Tile({ photo, size, n, onToggle }: { photo: RecentPhoto; size: number; n: number; onToggle: (id: string) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const on = n > 0;
  return (
    <Pressable
      onPress={() => onToggle(photo.id)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityLabel={on ? t`Photo, chosen ${n}` : t`Photo`}
      style={[styles.photo, { width: size, height: size, backgroundColor: colors.bg.muted }]}
    >
      {({ pressed }) => (
        <>
          <Image
            source={{ uri: photo.uri }}
            style={[StyleSheet.absoluteFill, pressed && styles.pressed]}
            contentFit="cover"
            transition={140}
            recyclingKey={photo.id}
            accessibilityIgnoresInvertColors
          />
          {on ? <View pointerEvents="none" style={[styles.ring, { borderColor: colors.bubble.meBg }]} /> : null}
          <View
            pointerEvents="none"
            style={[
              styles.check,
              on ? { backgroundColor: colors.bubble.meBg, borderColor: colors.bubble.meText } : { backgroundColor: "rgba(0,0,0,.25)", borderColor: "#FFFFFF" },
            ]}
          >
            {on ? (
              <Text variant="caption.strong" style={styles.num}>
                {n}
              </Text>
            ) : null}
          </View>
        </>
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  roll: { flexGrow: 0 },
  photo: { overflow: "hidden" },
  action: { alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 8 },
  actionLabel: { textAlign: "center" },
  pressed: { opacity: 0.7 },
  ring: { ...StyleSheet.absoluteFill, borderWidth: 3 },
  check: { position: "absolute", top: 6, end: 6, width: 24, height: 24, borderRadius: 12, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  num: { color: "#FFFFFF" },
});
