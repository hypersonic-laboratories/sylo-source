import type { ReactNode } from "react";
import { type AccessibilityRole, Text as NativeText, Platform, type StyleProp, type TextStyle } from "react-native";
import { useTheme } from "../theme/theme.tsx";
import { type Colors, TYPE, type TypeName, textStyle, webTextStyle } from "../theme/tokens.ts";

export interface TextProps {
  readonly variant?: TypeName;
  readonly color?: keyof Colors;
  readonly style?: StyleProp<TextStyle>;
  readonly numberOfLines?: number;
  readonly selectable?: boolean;
  readonly accessibilityRole?: AccessibilityRole;
  readonly accessibilityLiveRegion?: "none" | "polite" | "assertive";
  readonly children: ReactNode;
}

/** Text in a role of the type scale, in a colour of the theme. */
export function Text({ variant = "body", color = "text", style, numberOfLines, selectable, accessibilityRole, accessibilityLiveRegion, children }: TextProps) {
  const { colors } = useTheme();
  return (
    <NativeText
      style={[Platform.OS === "web" ? webTextStyle(TYPE[variant]) : textStyle(TYPE[variant]), { color: colors[color] }, style]}
      {...(numberOfLines === undefined ? {} : { numberOfLines })}
      {...(selectable === undefined ? {} : { selectable })}
      {...(accessibilityRole === undefined ? {} : { accessibilityRole })}
      {...(accessibilityLiveRegion === undefined ? {} : { accessibilityLiveRegion })}
    >
      {children}
    </NativeText>
  );
}
