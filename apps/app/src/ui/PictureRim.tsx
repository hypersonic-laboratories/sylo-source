/**
 * PictureRim: the hairline over a picture's tile, so a pale photo keeps its edge on a white page and a dark one on a dark page. An inset 1 pt ring
 * in `border.subtle`, drawn OVER the image (an inset shadow on the tile itself is painted under its children, where the picture covers it).
 *
 *   <PressableScale style={[styles.tile, { borderRadius: 14 }]}>
 *     <Image … style={StyleSheet.absoluteFill} />
 *     <PictureRim radius={14} />
 *   </PressableScale>
 *
 * One edge per surface: a tile that wears this has no border of its own. Drive's faces, chat attachments, staged pictures and a file card's thumbnail
 * all draw this same ring.
 */
import { StyleSheet, View } from "react-native";

// through the design barrel, as the chat's attachment tiles read it (their tests stand a theme in for it there)
import { useTheme } from "@/design";

export function PictureRim({ radius }: { /** The tile's corner, so the ring follows it. */ radius: number }) {
  const { colors } = useTheme();
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.rim, { borderRadius: radius, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]} />
  );
}

const styles = StyleSheet.create({ rim: { borderCurve: "continuous" } });
