import { t } from "@lingui/core/macro";
import { useState } from "react";
import { Platform, Pressable, StyleSheet, TextInput, type TextStyle, View } from "react-native";
import { useLanguageUpdates } from "../../i18n/updates.ts";
import { useTheme } from "../theme/theme.tsx";
import { FONTS, RADIUS, SPACE, TYPE } from "../theme/tokens.ts";
import { Text } from "../ui/text.tsx";
import { isSendKey, primaryAction } from "./composer-logic.ts";

export interface ComposerProps {
  readonly isReplying: boolean;
  /** The run the next message goes to, when the person picked one. */
  readonly steering: { readonly runId: string; readonly title: string } | undefined;
  readonly onSend: (text: string) => void;
  readonly onStop: () => void;
  readonly onTyping: () => void;
  readonly onClearSteering: () => void;
}

/** Where the person writes. It never waits on your Sylo: anything written goes out at once, however busy the thread is. */
export function Composer({ isReplying, steering, onSend, onStop, onTyping, onClearSteering }: ComposerProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [draft, setDraft] = useState("");
  const action = primaryAction(draft, isReplying);
  const title = steering?.title ?? "";
  const submit = (): void => {
    if (action === "send") {
      onSend(draft.trim());
      setDraft("");
    } else if (action === "stop") {
      onStop();
    }
  };
  return (
    <View style={styles.wrap}>
      {steering === undefined ? null : (
        <View style={[styles.steering, { backgroundColor: colors.inputBackground }]}>
          <Text variant="caption" color="muted" numberOfLines={1} style={styles.steeringText}>
            {t`Replying to: ${title}`}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t`Reply to the thread instead`} onPress={onClearSteering} hitSlop={8}>
            <Text variant="caption" color="accent">
              {t`Cancel`}
            </Text>
          </Pressable>
        </View>
      )}
      <View style={[styles.box, { backgroundColor: colors.inputBackground, borderColor: colors.border }]}>
        <TextInput
          accessibilityLabel={t`Message`}
          value={draft}
          onChangeText={(text) => {
            setDraft(text);
            if (text !== "") {
              onTyping();
            }
          }}
          onKeyPress={(event) => {
            const native = event.nativeEvent as { readonly key: string; readonly shiftKey?: boolean };
            if (isSendKey(native.key, native.shiftKey === true, Platform.OS === "web")) {
              event.preventDefault();
              submit();
            }
          }}
          placeholder={t`Text your Sylo`}
          placeholderTextColor={colors.faint}
          multiline
          numberOfLines={1}
          style={[styles.input, WEB_INPUT, { color: colors.text }]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action === "stop" ? t`Stop the reply` : t`Send`}
          accessibilityState={{ disabled: action === "none" }}
          disabled={action === "none"}
          onPress={submit}
          style={[styles.button, { backgroundColor: action === "none" ? colors.border : colors.accent }]}
        >
          {action === "stop" ? <View style={[styles.stopSquare, { backgroundColor: colors.onAccent }]} /> : <SendArrow color={colors.onAccent} />}
        </Pressable>
      </View>
    </View>
  );
}

// No focus ring inside the pill on the web: the pill is the field. React Native's style types have no `none` outline, which the web renderer takes.
const WEB_INPUT = Platform.OS === "web" ? ({ outlineStyle: "none" } as unknown as TextStyle) : undefined;

/** An upward arrow drawn with views, so the button needs no icon font. */
function SendArrow({ color }: { readonly color: string }) {
  return (
    <View style={styles.arrow}>
      <View style={[styles.arrowHead, { borderBottomColor: color }]} />
      <View style={[styles.arrowShaft, { backgroundColor: color }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: SPACE.lg, paddingBottom: SPACE.sm, gap: SPACE.xs },
  steering: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, borderRadius: RADIUS.sm, paddingHorizontal: SPACE.md, paddingVertical: 6 },
  steeringText: { flex: 1 },
  box: { flexDirection: "row", alignItems: "flex-end", borderWidth: 1, borderRadius: 24, paddingLeft: SPACE.lg, paddingRight: 6, paddingVertical: 6 },
  input: {
    flex: 1,
    fontFamily: FONTS.regular,
    fontSize: TYPE.input.fontSize,
    lineHeight: TYPE.input.lineHeight,
    maxHeight: 160,
    paddingTop: 7,
    paddingBottom: 7,
  },
  button: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", marginLeft: SPACE.sm },
  stopSquare: { width: 12, height: 12, borderRadius: 2 },
  arrow: { alignItems: "center" },
  arrowHead: {
    width: 0,
    height: 0,
    borderLeftWidth: 6,
    borderRightWidth: 6,
    borderBottomWidth: 7,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
  },
  arrowShaft: { width: 2.5, height: 8 },
});
