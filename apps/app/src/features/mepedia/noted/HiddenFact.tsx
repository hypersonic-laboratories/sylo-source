/**
 * The words of a fact that may be sensitive, and the one way to show them. A sensitive fact says 'A sensitive fact' until the person taps
 * its words or its Show (rule 371, ./revealed): every screen that draws a fact's words draws them through here, so a hidden fact reads the same
 * in a row, a sheet, a card and a list of a source's facts.
 *
 *   <HiddenFact hidden={hidden} variant="body">{words}</HiddenFact>
 *   <ShowFact onPress={() => reveal(id)} />
 */
import type { ReactNode } from "react";
import type { StyleProp, TextStyle } from "react-native";

import { useTheme } from "@/design";
import { Text, type TextProps } from "@/ui";

import { SHOW_FACT, sensitiveFact } from "./hidden-words";
import { Act } from "./parts";

const EYE = { ios: "eye", android: "visibility", web: "visibility" };

export function HiddenFact({
  hidden,
  variant,
  children,
  style,
}: {
  hidden: boolean;
  variant: NonNullable<TextProps["variant"]>;
  /** The words, drawn as they are once shown. */
  children: ReactNode;
  style?: StyleProp<TextStyle>;
}) {
  const { colors } = useTheme();
  return (
    <Text variant={variant} selectable={!hidden} style={[style, hidden && { color: colors.text.secondary }]}>
      {hidden ? sensitiveFact() : children}
    </Text>
  );
}

/** The pill under a hidden fact: it shows the words. */
export function ShowFact({ onPress }: { onPress: () => void }) {
  return <Act label={SHOW_FACT.label} symbol={EYE} onPress={onPress} hint={SHOW_FACT.hint} />;
}
