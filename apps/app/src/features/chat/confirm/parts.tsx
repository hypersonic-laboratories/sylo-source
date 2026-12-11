/**
 * The pieces a confirm card and a list of them share (./ConfirmCard, ./ConfirmList): the head (the clay picture, what your Sylo wants to do, and each of
 * its details on a line under it) and the answers ("Not now" and Allow, equals in size, half the row each: only the fill says which is the yes).
 *
 *   (clay) Sylo wants to save a fact        AskHead
 *          Topic  Health                    a line per row, its label quieter
 *   [ Not now ] [ Allow ]                   AskButtons: as every ask's pair; "Not now" alone, tinted, when it is the only answer
 */
import { t } from "@lingui/core/macro";
import { Image, type ImageSource } from "expo-image";
import { StyleSheet, View } from "react-native";
import { type HapticToken, type TypeToken, useTheme, type ViewStyleProp } from "@/design";
import { atAlpha } from "@/design/backdrop/panels";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import type { Ask } from "../approval/ask";
import { ACT_MAX } from "../cards/size";

/** The least height of a button, in points: the platforms' own floor for a tap target. */
const TAP = 44;

export function AskHead({ ask, art, size, title }: { ask: Ask; art: ImageSource; size: number; title: TypeToken }) {
  return (
    <View style={styles.head}>
      <Image source={art} style={{ width: size, height: size }} contentFit="contain" accessible={false} />
      <AskLines ask={ask} title={title} style={styles.flex} />
    </View>
  );
}

/** What your Sylo wants to do, and each of its details on a line of its own under it. */
export function AskLines({ ask, title, style }: { ask: Ask; title: TypeToken; style?: ViewStyleProp }) {
  return (
    <View style={style}>
      <Text variant={title} lineBreakStrategyIOS="push-out">
        {ask.title}
      </Text>
      {ask.rows.map((row, i) => (
        <Text key={i} variant="footnote" color="secondary" style={styles.line}>
          <Text variant="footnote" color="tertiary">{`${row.label}  `}</Text>
          {row.note ? `${row.value} · ${row.note}` : row.value}
        </Text>
      ))}
    </View>
  );
}

/** How loud a button is: the one yes in view solid; another card's yes, and "Not now", tinted. */
type Look = "solid" | "tint";

/** The card's answers: "Not now" at the start and Allow after it, half the row each; or "Not now" alone where there is no yes to give (it changed while it waited). */
export function AskButtons({ ask, lead }: { ask: Ask; lead: boolean }) {
  useLanguageUpdates();
  const answers = ask.answers;
  if (answers === undefined) {
    return ask.notNow ? (
      <View style={styles.buttons}>
        <Pill label={t`Not now`} look="tint" hint={ask.notNow.keeps} onPress={ask.notNow.onDecline} />
      </View>
    ) : null;
  }
  return (
    <View style={[styles.buttons, styles.pair]}>
      <Pill
        half
        label={answers.commit}
        // every card's yes says what it allows, so a list of them reads apart ("Allow Sylo to save a fact")
        name={answers.act}
        look={lead ? "solid" : "tint"}
        haptic="commit"
        hint={answers.commitHint}
        off={answers.yesOff === true}
        onPress={answers.onApprove}
      />
      {/* "Not now" as big as the yes, in the quiet tint, and no haptic */}
      <Pill half label={t`Not now`} look="tint" hint={answers.keeps} onPress={answers.onDecline} />
    </View>
  );
}

function Pill({
  label,
  name,
  look,
  haptic,
  hint,
  off = false,
  half = false,
  onPress,
}: {
  /** One of a pair: half the row, up to a pill's width. */
  half?: boolean;
  label: string;
  name?: string;
  look: Look;
  haptic?: HapticToken;
  hint?: string;
  off?: boolean;
  onPress: () => void;
}) {
  const { colors, isDark } = useTheme();
  const ink = look === "solid" ? colors.text.inverse : colors.text.primary;
  // the tint is the words' own colour, faint: it reads as a button on the plain card, the glass and every tone of the sky alike (the Heads-up's)
  const face = { backgroundColor: look === "solid" ? colors.bg.inverse : atAlpha(colors.text.primary, isDark ? 0.12 : 0.07) };
  return (
    <PressableScale
      onPress={off ? undefined : onPress}
      disabled={off}
      haptic={off ? undefined : haptic}
      accessibilityRole="button"
      accessibilityLabel={name ?? label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: off }}
      containerStyle={[{ opacity: off ? 0.42 : 1 }, half ? styles.half : null]}
      style={[styles.pill, face]}
    >
      <Text variant="button.quiet" style={[styles.pillLabel, { color: ink }]}>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  flex: { flex: 1, minWidth: 0 },
  line: { marginTop: 2 },
  buttons: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  // the pair as every ask draws it: "Not now" first on the line, the yes after it (the yes first in the tree, so a screen reader meets it first)
  pair: { flexDirection: "row-reverse", flexWrap: "nowrap" },
  half: { flex: 1, maxWidth: ACT_MAX },
  pill: { minHeight: TAP, minWidth: TAP, borderRadius: 999, paddingHorizontal: 22, alignItems: "center", justifyContent: "center" },
  pillLabel: { flexShrink: 1 },
});
