/**
 * EmailEditorScreen: an email on its own screen (route /email-draft?card=<card id>), as ChatGPT opens one from its card: the draft full
 * height, From (yours, as it goes), To with Cc behind its chevron, Subject, and the message with the room that is left. It edits the
 * card's email, or a new one (route /email-draft?new=1).
 *
 *   ┌────────────────────────────────────────┐
 *   │ (⤡)                       (✓ Save) (➤)  │  collapse, Save (back to the card), Send
 *   │ From   max@gmail.com                    │
 *   │ To     name@example.com            ⌄    │  Cc appears under it
 *   │ Subject  Lunch on Friday                │
 *   │ Hi Priya, …                             │  the whole message
 *   └────────────────────────────────────────┘
 *
 * - Save and collapse both keep what was typed: the card's email is revised (client protocol, rule 748) and the card comes back as the same
 *   place on screen with the person's words. Send does the same and then gives the yes the card's own Send gives, Undo window and all: an
 *   edited draft is the one that goes out. Nothing is sent here that the card's Send wouldn't send.
 * - A new email is handed to Sylo as a message ("Send this email…"), which drafts it exactly as written: its card then asks for the yes.
 * - A card already answered (on another device, or out of time) says so and offers Close; nothing here can change it.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useApprovalCards } from "@/core/chat/approval-cards";
import { typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageColumn } from "@/nav/frame";
import { Button, GlassIconButton, PressableScale, Screen, Text } from "@/ui";
import { undoWindowMs } from "../cards/props";
import type { DraftEdit } from "./ask";
import { type DraftProblem, type DraftValues, draftEdit, draftProblem, draftValues, isTheEdit, saidOf, sameDraft } from "./draft";
import { whenCardOpen } from "./draftEditor";
import { chatPort, holdYes } from "./held";
import { useApprovalsChat } from "./source";

const back = () => (router.canGoBack() ? router.back() : router.replace("/chat"));

/** What Sylo is handed for an email the person wrote: the words of the person, then the instruction. The card that follows asks for the yes. */
export function composeMessage(edit: DraftEdit): string {
  const lines = [`Send this email as written. To: ${edit.to.join(", ")}`];
  if (edit.cc.length > 0) lines.push(`Cc: ${edit.cc.join(", ")}`);
  if (edit.subject !== "") lines.push(`Subject: ${edit.subject}`);
  return `${lines.join("\n")}\n\n${edit.text}`;
}

export function EmailEditorScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ card?: string; new?: string }>();
  const isNew = params.new === "1" || params.card === undefined;
  const chat = useApprovalsChat();
  const cards = useApprovalCards(chat);
  // the card this screen edits: a saved change makes a new card in its place, and the screen follows it (the old id leaving the list is not "answered")
  const [cardAt, setCardAt] = useState(params.card);
  const view = isNew ? undefined : cards.approvals.find((approval) => approval.cardId === cardAt);
  const email = view?.words?.email;
  const from = view?.words?.account ?? "";

  const base: DraftEdit | undefined = useMemo(
    () => (email === undefined ? undefined : { to: email.to, cc: email.cc, subject: email.subject, text: email.text }),
    [email],
  );
  // filled from the first frame where the words are already here (the form and its Save never pop in a frame late); a card that arrives later fills it then
  const [values, setValues] = useState<DraftValues | null>(() =>
    isNew ? { to: "", cc: "", subject: "", text: "" } : base !== undefined ? draftValues(base) : null,
  );
  useEffect(() => {
    if (values !== null) return;
    if (isNew) setValues({ to: "", cc: "", subject: "", text: "" });
    else if (base !== undefined) setValues(draftValues(base));
  }, [values, isNew, base]);

  const [showCc, setShowCc] = useState(false);
  const [problem, setProblem] = useState<DraftProblem | undefined>();
  const [said, setSaid] = useState<string | undefined>();
  const [busy, setBusy] = useState<"save" | "send" | null>(null);
  const bodyRef = useRef<TextInput>(null);

  // Typing again answers what was said about the last try: it is not shown over words that have changed since
  const type = (next: DraftValues) => {
    setValues(next);
    setProblem(undefined);
    setSaid(undefined);
  };

  const open = isNew || view !== undefined;
  const edit = values === null ? undefined : draftEdit(values);
  const changed = edit !== undefined && base !== undefined && !sameDraft(edit, base);

  // Save keeps the words in the card and returns to it; the card that takes this one's place carries them
  const save = async (then: "back" | "send") => {
    if (values === null || edit === undefined || chat === undefined || busy !== null) return;
    const found = draftProblem(values);
    setProblem(found);
    setSaid(found?.field === "text" ? found.line : undefined);
    if (found !== undefined) return;
    if (isNew) {
      if (then === "send") {
        chat.send(composeMessage(edit));
        back();
      }
      return;
    }
    const port = chatPort(chat);
    const id = cardAt ?? "";
    setBusy(then === "send" ? "send" : "save");
    let cardId = id;
    let cardView = view;
    if (changed) {
      const result = saidOf(port.revise === undefined ? { ok: false, code: "unavailable" } : await port.revise(id, edit));
      if (!result.ok) {
        setBusy(null);
        setSaid(result.problem);
        return;
      }
      cardId = result.cardId;
      setCardAt(cardId);
      cardView = await whenCardOpen(chat, cardId);
      // the yes is held only on a card that says what was typed here, from the same account: anything else is left for the person to read
      if (then === "send" && cardView !== undefined && !isTheEdit(view, cardView, edit)) {
        setBusy(null);
        setSaid(t`The saved draft doesn’t read as you wrote it. Check it on its card before you send it.`);
        return;
      }
    }
    setBusy(null);
    if (then === "send") {
      if (cardView === undefined) {
        setSaid(t`Your changes saved, but the draft didn’t come back in time. Send it from its card.`);
        return;
      }
      // the card's own yes: held through its Undo window, then signed and sent by this device
      holdYes(port, cardId, undoWindowMs(), cardView);
    }
    back();
  };

  const { colors } = useTheme();
  const pageColumn = usePageColumn();
  // answered only once the chat is here to say so, and never over what was just said about this screen's own try (a saved change whose card came back late)
  const closed = !isNew && chat !== undefined && view === undefined && busy === null && said === undefined;

  return (
    <Screen keyboard top gutter={false}>
      <View style={[styles.bar, pageColumn]}>
        <GlassIconButton
          symbol="arrow.down.right.and.arrow.up.left"
          fallback="close_fullscreen"
          label={isNew ? t`Close` : t`Back to the draft`}
          hint={isNew ? undefined : changed ? t`Keeps your changes in the draft` : undefined}
          onPress={() => (closed || isNew || !changed ? back() : save("back"))}
        />
        <View style={styles.spacer} />
        {open && values !== null ? (
          <View style={styles.right}>
            {isNew ? null : (
              <GlassIconButton
                symbol="checkmark"
                fallback="check"
                label={t`Save changes`}
                hint={t`Keeps them in the draft. Nothing is sent yet.`}
                onPress={() => save("back")}
                disabled={busy !== null}
              />
            )}
            <GlassIconButton
              symbol="paperplane.fill"
              fallback="send"
              label={isNew ? t`Hand to Sylo to send` : t`Send`}
              hint={isNew ? t`Sylo drafts it as written and asks for your yes` : t`Saves your changes and sends the email`}
              onPress={() => save("send")}
              disabled={busy !== null}
            />
          </View>
        ) : null}
      </View>

      {/* under the bar, not under the message: with the keyboard up the end of the page is out of sight */}
      {said && !closed ? (
        <View style={[styles.said, pageColumn]}>
          <Text variant="footnote" color="danger" accessibilityLiveRegion="polite">
            {said}
          </Text>
        </View>
      ) : null}

      {closed ? (
        <View style={styles.closed}>
          <Text variant="headline">
            <Trans>This draft is already answered</Trans>
          </Text>
          <Text variant="subheadline" color="secondary">
            <Trans>It was sent, turned down or timed out, so it can’t change.</Trans>
          </Text>
          <Button label={t`Close`} variant="secondary" onPress={back} />
        </View>
      ) : values === null ? null : (
        <ScrollView style={styles.fill} contentContainerStyle={[styles.page, pageColumn]} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
          {isNew ? null : (
            <Row label={t`From`} divider={colors.border.subtle}>
              <Text variant="body" color="secondary" numberOfLines={1} style={styles.from}>
                {from}
              </Text>
            </Row>
          )}
          <Row label={t`To`} divider={colors.border.subtle} error={problem?.field === "to" ? problem.line : undefined}>
            <TextInput
              value={values.to}
              onChangeText={(to) => type({ ...values, to })}
              placeholder={t`name@example.com`}
              placeholderTextColor={colors.text.tertiary}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              multiline
              accessibilityLabel={t`To`}
              style={[styles.input, { color: colors.text.primary }]}
              selectionColor={colors.accent.solid}
              cursorColor={colors.accent.solid}
            />
            {values.cc === "" && !showCc ? (
              <PressableScale
                onPress={() => setShowCc(true)}
                pressScale="pressSmall"
                accessibilityRole="button"
                accessibilityLabel={t`Add Cc`}
                containerStyle={styles.chevron}
              >
                <SymbolView name={{ ios: "chevron.down", android: "expand_more", web: "expand_more" }} size={18} tintColor={colors.text.secondary} />
              </PressableScale>
            ) : null}
          </Row>
          {values.cc !== "" || showCc ? (
            <Row label={t`Cc`} divider={colors.border.subtle} error={problem?.field === "cc" ? problem.line : undefined}>
              <TextInput
                value={values.cc}
                onChangeText={(cc) => type({ ...values, cc })}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                multiline
                accessibilityLabel={t`Cc`}
                style={[styles.input, { color: colors.text.primary }]}
                selectionColor={colors.accent.solid}
                cursorColor={colors.accent.solid}
              />
            </Row>
          ) : null}
          <Row label={t`Subject`} divider={colors.border.subtle}>
            <TextInput
              value={values.subject}
              onChangeText={(subject) => type({ ...values, subject })}
              placeholder={t`Subject`}
              placeholderTextColor={colors.text.tertiary}
              multiline
              submitBehavior="submit"
              onSubmitEditing={() => bodyRef.current?.focus()}
              accessibilityLabel={t`Subject`}
              style={[styles.input, { color: colors.text.primary }]}
              selectionColor={colors.accent.solid}
              cursorColor={colors.accent.solid}
            />
          </Row>
          <TextInput
            ref={bodyRef}
            value={values.text}
            onChangeText={(text) => type({ ...values, text })}
            multiline
            autoCapitalize="sentences"
            placeholder={t`Write your message`}
            placeholderTextColor={colors.text.tertiary}
            accessibilityLabel={t`Message`}
            style={[styles.message, { color: colors.text.primary }]}
            selectionColor={colors.accent.solid}
            cursorColor={colors.accent.solid}
          />
        </ScrollView>
      )}
    </Screen>
  );
}

function Row({ label, divider, error, children }: { label: string; divider: string; error?: string | undefined; children: React.ReactNode }) {
  return (
    <View>
      <View style={[styles.row, { borderBottomColor: divider }]}>
        <Text variant="body" color="secondary" style={styles.label}>
          {label}
        </Text>
        <View style={styles.rowBody}>{children}</View>
      </View>
      {error ? (
        <Text variant="footnote" color="danger" accessibilityLiveRegion="assertive" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // a wide window keeps the draft to a readable column, as the screen of a letter does
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 8,
    width: "100%",
    alignSelf: "center",
  },
  spacer: { flex: 1 },
  right: { flexDirection: "row", gap: 8 },
  fill: { flex: 1 },
  page: { paddingHorizontal: 16, paddingBottom: 32, width: "100%", alignSelf: "center" },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 4, minHeight: 52, borderBottomWidth: StyleSheet.hairlineWidth },
  label: { width: 68, paddingTop: 12 },
  rowBody: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  input: {
    flex: 1,
    fontSize: typeScale.input.fontSize,
    lineHeight: 24,
    paddingVertical: 10,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  message: {
    minHeight: 280,
    fontSize: typeScale.input.fontSize,
    lineHeight: 26,
    paddingTop: 16,
    textAlignVertical: "top",
    ...(Platform.OS === "web" ? ({ outlineStyle: "none", fieldSizing: "content" } as object) : null),
  },
  // the same height as a field, so its words sit on the label's line
  from: { paddingVertical: 10, lineHeight: 24 },
  chevron: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  error: { paddingTop: 4, paddingLeft: 80 },
  said: { paddingHorizontal: 16, paddingBottom: 8, width: "100%", alignSelf: "center" },
  closed: { flex: 1, padding: 24, gap: 12, justifyContent: "center" },
});
