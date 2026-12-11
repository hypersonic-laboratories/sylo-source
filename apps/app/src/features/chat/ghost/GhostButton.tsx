/** The temporary chat's circle in a new side chat's header: the header's own glass circle (ui/GlassIconButton) with the incognito glyph, which an SF Symbol or a Material name cannot draw. */
import { layout, radius, useTheme } from "@/design";
import { Glass, PressableScale } from "@/ui";
import { IncognitoGlyph } from "./IncognitoGlyph";

export function GhostButton({ label, hint, onPress, flat, on }: { label: string; hint?: string; onPress?: () => void; flat?: boolean; on?: boolean }) {
  const { colors } = useTheme();
  const size = layout.hit;
  return (
    <PressableScale
      onPress={onPress}
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ selected: on === true, disabled: onPress === undefined }}
      style={{ width: size, height: size, borderRadius: radius.full }}
      containerStyle={{ borderRadius: radius.full }}
      testID="ghost-offer"
    >
      <Glass interactive flat={flat} style={{ width: size, height: size, borderRadius: radius.full, alignItems: "center", justifyContent: "center" }}>
        <IncognitoGlyph size={20} color={on ? colors.accent.text : colors.text.primary} />
      </Glass>
    </PressableScale>
  );
}
