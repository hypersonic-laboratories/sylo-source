/**
 * The box under a chat with a person: the chat's own capsule, field and send circle, with no microphone and nothing that is your Sylo's (its pictures, its
 * runs, its draft). Over the field stands the message the next one answers; over the capsule, what waits.
 *
 *         Sam can’t get messages right now.
 *             Yours will go by itself.
 *   ( ▏Replying to Sam                    × )
 *   ( Message Sam                       (↑) )
 *
 * The field is uncontrolled (features/chat/use-field-text), so a keystroke draws nothing here.
 */
import { t } from "@lingui/core/macro";
import { type ReactNode, type RefObject, useContext, useEffect, useRef, useState } from "react";
import { AppState, Platform, Text as RNText, StyleSheet, TextInput, View } from "react-native";

import type { WordsRow } from "@/core/chats/face";
import { concentric, haptic, layout, space, typeScale, useReducedMotion, useTheme, withAlpha } from "@/design";
import { buttonLift, fieldBox, fieldMaxHeight, fieldStart, HINT_LINES, oneLineRow } from "@/features/chat/composer-field";
import { type FieldKey, fieldKey } from "@/features/chat/composer-rules";
import { DISC, DISC_INSET } from "@/features/chat/composer-targets";
import { useDraftFact } from "@/features/chat/draft";
import { SendHostContext } from "@/features/chat/follow-pin";
import { ReferenceLine } from "@/features/chat/ReferenceChip";
import { Trailing } from "@/features/chat/Trailing";
import { useFieldText } from "@/features/chat/use-field-text";
import { useLanguageUpdates } from "@/i18n/updates";
import { NavGlass } from "@/nav/sylonav";
import { FINE_POINTER, Glass, Text } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { Lines } from "./ChatParts";
import { fullName, shortName, tooManyWords } from "./chat-words";
import { isSendable, type PersonDraft, tooMany } from "./person-draft";

const WEB = Platform.OS === "web";
const ROW = layout.hit;
const MAX_LINES = 6;
/** The capsule's corner is the send circle's with the circle's inset around it, as in the chat with your Sylo. */
const CORNER = concentric(DISC / 2, -DISC_INSET);

export function PersonComposer({
  name,
  hint: named,
  answerer,
  draft,
  answers,
  notes,
  above,
  field: outer,
  onSend,
  onDropAnswer,
}: {
  name: string | undefined;
  /** What the empty box says, where it isn't "Message Sam": a group's own. */
  hint?: string | undefined;
  /** Who wrote the message the next one answers, where it isn't the chat's other person: a group's member. */
  answerer?: string | undefined;
  draft: Pick<PersonDraft, "words">;
  /** The message the next one answers. */
  answers: Pick<WordsRow, "key" | "mine" | "words"> | undefined;
  /** What stands over the box, a line each; none in the usual case. */
  notes: readonly string[];
  /** What stands over the capsule beside the notes: a group's members to mention, or what of the person's didn't go. */
  above?: ReactNode;
  field: RefObject<TextInputInstance | null>;
  /** False when the chat took nothing: the words stay in the box. */
  onSend: (words: string) => boolean;
  onDropAnswer: () => void;
}) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const reduced = useReducedMotion();
  const field = useFieldText(outer, draft.words);
  const sendable = useDraftFact(isSendable, draft.words);
  const blank = useDraftFact((words) => words.length === 0, draft.words);
  const over = useDraftFact(tooMany, draft.words);
  const [row, setRow] = useState<number>(ROW);
  const lift = buttonLift(row, ROW);
  const liftRef = useRef<() => void>(() => {});
  const sendHost = useContext(SendHostContext);
  const hint = named ?? t`Message ${shortName(name)}`;
  const lineHeight = typeScale.input.lineHeight;

  // leaving the app lets go of the field, so coming back finds the keyboard down, as in the chat with your Sylo; the words stay
  useEffect(() => {
    if (WEB) return;
    const watching = AppState.addEventListener("change", (state) => {
      if (state === "background") outer.current?.blur();
    });
    return () => watching.remove();
  }, [outer]);

  const send = () => {
    if (!sendable) {
      outer.current?.focus();
      return;
    }
    if (!onSend(draft.words.get())) return;
    haptic("commit");
    liftRef.current();
    sendHost?.(reduced);
    draft.words.set("");
    // a tap on the circle moved the focus to it on the web: the field takes it back in the same gesture, so the keyboard stays up
    if (WEB) outer.current?.focus();
  };

  return (
    <View>
      {notes.length === 0 ? null : (
        <View style={styles.notes} accessibilityLiveRegion="polite" testID="over-the-box">
          <Lines of={notes} />
        </View>
      )}
      {above}
      <Capsule>
        {answers === undefined ? null : (
          <ReferenceLine
            key={answers.key}
            lead={answers.mine ? t`Replying to yourself` : t`Replying to ${answerer ?? shortName(name)}`}
            words={answers.words}
            spoken={t`Stop replying`}
            announced={answers.mine ? t`Replying to yourself` : t`Replying to ${answerer ?? shortName(name)}`}
            closeLabel={t`Stop replying`}
            onRemove={onDropAnswer}
          />
        )}
        {over === 0 ? null : (
          <Text variant="footnote" color="danger" accessibilityLiveRegion="polite" style={styles.over} testID="too-long">
            {tooManyWords(over)}
          </Text>
        )}
        <View style={styles.row}>
          <View style={styles.inputBox}>
            <RNText
              // the one-line row's height at this text size, read from words nobody sees (features/chat/composer-field `oneLineRow`)
              numberOfLines={1}
              maxFontSizeMultiplier={2}
              pointerEvents="none"
              importantForAccessibility="no-hide-descendants"
              aria-hidden
              style={[styles.probe, { fontSize: typeScale.input.fontSize, lineHeight }]}
              onLayout={(event) => setRow(oneLineRow(event.nativeEvent.layout.height, ROW, lineHeight))}
            >
              {PROBE}
            </RNText>
            <TextInput
              ref={outer}
              defaultValue={field.defaultValue}
              value={field.value}
              onChangeText={field.typed}
              multiline
              onContentSizeChange={field.sized}
              selectionColor={Platform.OS === "android" ? withAlpha(colors.accent.solid, 0.3) : colors.accent.solid}
              cursorColor={colors.accent.solid}
              selectionHandleColor={colors.accent.solid}
              keyboardAppearance={isDark ? "dark" : "light"}
              accessibilityLabel={hint}
              maxFontSizeMultiplier={2}
              style={[
                styles.input,
                {
                  color: colors.text.primary,
                  fontSize: typeScale.input.fontSize,
                  paddingStart: fieldStart(false),
                  ...fieldBox(ROW, lineHeight),
                  maxHeight: fieldMaxHeight(MAX_LINES, lineHeight, ROW, field.relayouts),
                },
              ]}
              submitBehavior="newline"
              testID="message-box"
              {...(WEB ? ({ rows: 1 } as object) : null)}
              onKeyPress={
                WEB
                  ? (event) => {
                      const act = fieldKey(event.nativeEvent as FieldKey, { replying: answers !== undefined, finePointer: () => FINE_POINTER });
                      if (!act) return;
                      event.preventDefault();
                      if (act === "cancel-reply") onDropAnswer();
                      else if (sendable) send();
                    }
                  : undefined
              }
            />
            {blank ? (
              <View pointerEvents="none" style={[styles.hint, { start: fieldStart(false) }]} importantForAccessibility="no-hide-descendants" aria-hidden>
                <Text variant="input" color="tertiary" numberOfLines={HINT_LINES} maxFontSizeMultiplier={2} style={styles.hintWords}>
                  {hint}
                </Text>
              </View>
            ) : null}
          </View>
          <View style={{ marginBottom: lift }}>
            <Trailing mode={sendable ? "send" : "idle"} onPress={send} liftRef={liftRef} name={fullName(name)} />
          </View>
        </View>
      </Capsule>
    </View>
  );
}

/** A letter with the line's full height, for the probe: it is nobody's word. */
const PROBE = "M";

/** The chat's own capsule: glass, and the bar's solid surface on Android, where glass has nothing to blur. */
function Capsule({ children }: { children: ReactNode }) {
  if (Platform.OS !== "android") return <Glass style={styles.capsule}>{children}</Glass>;
  return (
    <NavGlass tier="tonal" radius={CORNER} style={styles.capsule}>
      {children}
    </NavGlass>
  );
}

const styles = StyleSheet.create({
  notes: { alignItems: "center", paddingHorizontal: space[24], paddingBottom: 12 },
  capsule: { minHeight: ROW, borderRadius: CORNER, borderCurve: "continuous" },
  over: { paddingHorizontal: fieldStart(false), paddingTop: 10 },
  row: { flexDirection: "row", alignItems: "flex-end" },
  inputBox: { flex: 1, minWidth: 0, justifyContent: "flex-end" },
  input: {
    paddingEnd: 8,
    textAlignVertical: "center",
    includeFontPadding: false,
    ...(WEB ? ({ fieldSizing: "content", outlineStyle: "none" } as object) : null),
  },
  probe: { position: "absolute", top: 0, opacity: 0, includeFontPadding: false, ...(WEB ? ({ userSelect: "none" } as object) : null) },
  hint: { position: "absolute", end: 8, top: 0, bottom: 0, justifyContent: "center" },
  hintWords: { includeFontPadding: false },
});
