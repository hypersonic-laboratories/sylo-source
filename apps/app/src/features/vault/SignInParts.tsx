/**
 * The pieces of the Add a login form that choose how a login signs in: a tile for one choice (its glyph or mark over its word), the row of
 * ways to sign in, and the grid of accounts a social sign-in is with, with a box for a name of the person's own.
 *
 *   ( 🔑 Password )( 👤 Social )( ✉ Email code )
 *   ( G Google )( Apple )( Microsoft )
 *   ( GitHub )( f Facebook )( ⋯ Other )
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Field, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { SocialLogo } from "./SocialLogo";
import { type MethodChoice, OTHER_PROVIDER, PROVIDERS, type SignInChoice } from "./sign-in";

/** Past this text size three tiles no longer hold their words side by side: the grid goes to two a row. */
const TWO_FROM = 1.25;

/** One choice: its mark over its word, the chosen one in the accent's tint with its edge. */
export function ChoiceTile({ label, mark, on, onPress }: { label: string; mark: ReactNode; on: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      pressScale="pressSmall"
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      containerStyle={styles.cell}
      style={[styles.tile, { backgroundColor: on ? colors.accent.subtle : colors.bg.surface, borderColor: on ? colors.accent.solid : colors.bg.surface }]}
    >
      {mark}
      <Text variant="subheadline.strong" align="center" numberOfLines={1} style={{ color: on ? colors.accent.text : colors.text.primary }}>
        {label}
      </Text>
    </PressableScale>
  );
}

/** Tiles in rows of equal cells, the last row's empty cells kept so every column lines up. */
function Grid({ label, children }: { label: string; children: ReactNode[] }) {
  const columns = useFontScale() > TWO_FROM ? 2 : 3;
  const rows: ReactNode[][] = [];
  for (let i = 0; i < children.length; i += columns) rows.push(children.slice(i, i + columns));
  return (
    <View style={styles.grid} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {rows.map((row, r) => (
        <View key={r} style={styles.gridRow}>
          {row}
          {Array.from({ length: columns - row.length }, (_, i) => (
            <View key={`gap-${i}`} style={styles.cell} />
          ))}
        </View>
      ))}
    </View>
  );
}

/** The ways a login signs in, each with its glyph. */
export function Methods({ methods, value, onChange }: { methods: readonly MethodChoice[]; value: SignInChoice; onChange: (next: SignInChoice) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <Grid label={t`How you sign in`}>
      {methods.map((m) => (
        <ChoiceTile
          key={m.id}
          label={m.label}
          on={m.id === value}
          onPress={() => onChange(m.id)}
          mark={<SymbolView name={m.icon} size={22} tintColor={m.id === value ? colors.accent.text : colors.text.secondary} />}
        />
      ))}
    </Grid>
  );
}

/** The accounts a social or company sign-in is with, and Other for a name typed below. `provider` is the chosen tile; `other` the typed name. */
export function Providers({
  provider,
  onProvider,
  other,
  onOther,
  error,
}: {
  provider: string | null;
  onProvider: (name: string) => void;
  other: string;
  onOther: (text: string) => void;
  error?: string | undefined;
}) {
  useLanguageUpdates();
  return (
    <View style={styles.gap8}>
      <Grid label={t`Who the account is with`}>
        {[...PROVIDERS, OTHER_PROVIDER].map((name) => (
          <ChoiceTile
            key={name}
            label={name === OTHER_PROVIDER ? t`Other` : name}
            mark={<SocialLogo name={name} size={22} />}
            on={provider === name}
            onPress={() => onProvider(name)}
          />
        ))}
      </Grid>
      {provider === OTHER_PROVIDER ? (
        <Field
          label={t`Which account?`}
          value={other}
          onChangeText={onOther}
          placeholder={t`Slack, Okta, your school`}
          autoCapitalize="none"
          autoCorrect={false}
          error={error}
        />
      ) : error ? (
        <Text variant="footnote" color="danger" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  gap8: { gap: 8 },
  grid: { gap: 8 },
  gridRow: { flexDirection: "row", gap: 8 },
  cell: { flex: 1, minWidth: 0 },
  tile: {
    minHeight: 72,
    paddingHorizontal: 8,
    paddingVertical: 12,
    gap: 6,
    borderRadius: radius.card,
    borderCurve: "continuous",
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
});
