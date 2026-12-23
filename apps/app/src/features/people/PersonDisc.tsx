/**
 * A person, drawn as their initials on a gradient of their own. People are never creatures here: a creature is a Sylo, and two contacts
 * with the same one were hard to tell apart. Decoration: the row's words name the person, so a screen reader skips it.
 *
 *   (SL) Sam Lee            a name with no letter yet, or none, shows the person symbol
 *   (📷) Sam Lee            their own photo over it, where they have one; a photo that can't be drawn leaves the initials
 */
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import { StyleSheet } from "react-native";
import { Text } from "@/ui";
import { initialsOf, PERSON_INK, personFill } from "./person-disc";

/** The size of a row's plate (40) unless asked. `account` is only what the gradient is picked by. */
export function PersonDisc({
  name,
  account,
  photo,
  size = 40,
}: {
  name: string | undefined;
  account: string;
  /** Their photo as a data address (core/people/photos.ts). */
  photo?: string | undefined;
  size?: number;
}) {
  const initials = initialsOf(name);
  return (
    <LinearGradient
      colors={personFill(account)}
      start={{ x: 0.15, y: 0 }}
      end={{ x: 0.85, y: 1 }}
      style={[styles.disc, { width: size, height: size, borderRadius: size / 2 }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      {initials === undefined ? (
        <SymbolView name={{ ios: "person.fill", android: "person", web: "person" }} size={Math.round(size * 0.5)} tintColor={PERSON_INK} />
      ) : (
        <Text
          variant="caption2"
          maxFontSizeMultiplier={1}
          numberOfLines={1}
          style={{ color: PERSON_INK, fontSize: Math.round(size * 0.4), lineHeight: Math.round(size * 0.52), fontWeight: "600" }}
        >
          {initials}
        </Text>
      )}
      {/* kept in memory alone: a contact's photo is never written to the device's disk unsealed */}
      {photo === undefined ? null : (
        <Image source={{ uri: photo }} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy="memory" transition={0} accessible={false} />
      )}
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  disc: { overflow: "hidden", alignItems: "center", justifyContent: "center", flexShrink: 0 },
});
