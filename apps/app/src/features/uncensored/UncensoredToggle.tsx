/**
 * Uncensored mode's circle in a side chat's header, left of the temporary chat's hat (or the ⋯ once the chat has started): the header's own glass circle with the eye-off glyph (the Settings row's), which is
 * plain while the chat is not Uncensored and takes the mode's violet while it is. In a new, empty chat a press switches it; once the chat has a message it is locked: the glyph is dimmed, it reads
 * as a switch that can't be changed, and a press only says that the choice is set for this chat (`onLocked`, the chat's note).
 */
import { SymbolView } from "expo-symbols";
import { Platform, View } from "react-native";
import { layout, radius, useTheme } from "@/design";
import { Glass, PressableScale } from "@/ui";
import { UNCENSORED_WORDS as W } from "./words";

/** Uncensored's own colour: a deep violet that reads on the glass in both schemes (the Sparks bar draws it too). */
export const uncensoredAccent = (isDark: boolean): string => (isDark ? "#A79BDB" : "#6B5BA8");

/** How far a locked circle's glyph is dimmed: the look of a control that can't be changed, with its colour still saying the mode. */
export const LOCKED_OPACITY = 0.45;

/** What a locked circle says, on a press and to a screen reader: the chat's choice, set when it started. */
export const lockedLine = (on: boolean): string => (on ? W.lockedOn : W.lockedOff);

// a locked switch is still a press target (it says why it doesn't change), so the web is told it can't change with aria-readonly, which react-native-web
// passes on; `disabled` would take the press away and react-native-web writes aria-disabled only from it
const READ_ONLY_WEB = Platform.OS === "web" ? ({ "aria-readonly": true } as object) : null;

export function UncensoredToggle({
  on,
  locked,
  onPress,
  onLocked,
}: {
  on: boolean;
  locked: boolean;
  onPress: (() => void) | undefined;
  /** Shows the locked line where the chat says its short notes. */
  onLocked?: (line: string) => void;
}) {
  const { colors, isDark } = useTheme();
  const size = layout.hit;
  const line = lockedLine(on);
  const press = locked ? (onLocked === undefined ? undefined : () => onLocked(line)) : onPress;
  return (
    <PressableScale
      onPress={press}
      {...(locked ? READ_ONLY_WEB : { haptic: "select" as const })}
      accessibilityRole="switch"
      accessibilityLabel={W.toggle}
      accessibilityHint={locked ? line : W.startChatHint}
      accessibilityState={{ checked: on, disabled: locked }}
      style={{ width: size, height: size, borderRadius: radius.full }}
      containerStyle={{ borderRadius: radius.full }}
      testID="uncensored-toggle"
    >
      <Glass interactive flat style={{ width: size, height: size, borderRadius: radius.full, alignItems: "center", justifyContent: "center" }}>
        <View style={{ opacity: locked ? LOCKED_OPACITY : 1 }} testID="uncensored-toggle-glyph">
          <SymbolView
            name={{ ios: "eye.slash", android: "visibility_off", web: "visibility_off" }}
            size={20}
            weight="semibold"
            tintColor={on ? uncensoredAccent(isDark) : colors.text.primary}
          />
        </View>
      </Glass>
    </PressableScale>
  );
}
