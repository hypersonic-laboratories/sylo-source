/**
 * BrandHeading: the recognisable brand stack: eyebrow -> tight display headline ->
 * tertiary lede. For onboarding, explainers, Pod, Keys, Make it yours, empty states, the paywall.
 * Ordinary screens use native titles instead.
 *
 *   <BrandHeading eyebrow="Your keys" title="Made on this iPhone." lede="Only you hold them." />
 *   <BrandHeading size="xl" align="center" title="Hi, I'm your Sylo." />
 *
 * Composition: View(gap) > Text(eyebrow) · Text(display, header role) · Text(lede)
 */
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { ViewStyleProp } from "../design/styles";
import { Text } from "./Text";

export type BrandHeadingProps = {
  eyebrow?: string;
  title: string | ReactNode;
  lede?: string | ReactNode;
  /** 'xl' = display.xl 48/50 (Arrival, seal/unseal) · 'default' = display 40/44 (onboarding steps) · 'compact' = title.large 24/30 (steps led by the companion). */
  size?: "xl" | "default" | "compact";
  align?: "start" | "center";
  style?: ViewStyleProp;
};

export function BrandHeading({ eyebrow, title, lede, size = "default", align = "start", style }: BrandHeadingProps) {
  const textAlign = align === "center" ? "center" : "left";
  return (
    <View style={[styles.stack, align === "center" && styles.center, style]}>
      {eyebrow ? (
        <Text variant="eyebrow" align={textAlign}>
          {eyebrow}
        </Text>
      ) : null}
      {typeof title === "string" ? (
        <Text variant={size === "xl" ? "display.xl" : size === "compact" ? "title.large" : "display"} align={textAlign} accessibilityRole="header">
          {title}
        </Text>
      ) : (
        title
      )}
      {lede ? (
        typeof lede === "string" ? (
          <Text variant="body" color="tertiary" align={textAlign} style={styles.lede}>
            {lede}
          </Text>
        ) : (
          lede
        )
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // why: 12 between eyebrow and title keeps them one unit; the lede gets +4 so it reads as a new beat
  stack: { gap: 12 },
  center: { alignItems: "center" },
  lede: { marginTop: 4, maxWidth: 520 },
});
