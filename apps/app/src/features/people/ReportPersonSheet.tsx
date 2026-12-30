/**
 * Report a person: a small sheet on the phone, a dialog on the web (the app's one dialog, SettingsDialog), as Report this reply is. App Store
 * guideline 1.2 and Google Play's user-content policy ask for it inside the app, without leaving it.
 *
 *   Report this person
 *   Your report includes their account and what you choose here, and nothing from your chats. They’re not told you reported them.
 *   ○ Spam                       Unwanted ads, links or the same message again and again
 *   ○ Harassment or bullying     …
 *   … (eight reasons, ./report.ts)
 *   Add a note (optional)  ┌──────────┐
 *   [ Send report ]  [ Cancel ]            →   Thanks, we’ll review your report.   [ Done ]
 *
 * One POST /v1/feedback { kind: 'person', target: 'person', reason, account, note? } through the session's report sender. A reason is needed
 * (said under the options on Send, never a disabled button); the thanks is said only once the backend has taken it. The same in lab and in the
 * default mode.
 *
 * Route: /report-person?contact=<the contact's record id>, from a contact's page (ContactScreen). The address carries the record's own random id,
 * never an account id (people spec, rule 32): the sheet finds the account in the person's own contacts as it sends. Or /report-person?card=<the card's record id>, from
 * a card's menu: the account is the card's, and what was sent goes only while "Include what was sent" is on and as it is listed under it (./ReportItems.tsx).
 * Or /report-person?chat=<the chat's address>[&message=<a row's key>], from a chat (features/people-chats): the account is the chat's, and its messages go only
 * while "Include messages" is on and as they are listed: the held message of theirs and up to 20 before it, or with none their newest and 20 before it
 * (core/chats/reported.ts; the chats spec, rule 35). Or /report-person?group=<the group's address>&message=<a row's key>, from a group: the account is the
 * message's sender, and what goes is that message and up to 20 before it of the reporter's and the sender's alone, never another member's (the chats spec,
 * rule 51; the backend API spec, rule 243).
 */

import { Trans } from "@lingui/react/macro";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { MOCK } from "@/api";
import type { PersonReason } from "@/core/feedback/feedback";
import type { RequestCard } from "@/core/people/request-cards";
import { announce, duration, ms, radius, useReducedMotion, useTheme } from "@/design";
import { ErrorLine } from "@/features/settings/parts";
import { SettingsDialog } from "@/features/settings/shell/dialog";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, Field, lastWordsTogether, PressableScale, Text } from "@/ui";
import { ReportItems } from "./ReportItems";
import { PERSON_NOTE_MAX, personReasons, personReport, REPORT_PERSON_WORDS, reportedCard, reportedPart, reportPersonProblem } from "./report";
import { chatAccount, chatReads, chatReported, groupReported, hasChats, reportedName } from "./report-chat";
import { createReportItems, itemsToSend } from "./report-items";

/** The account of the contact whose record id is `contact`, read from the person's own contacts; none when it isn't one of theirs. */
async function accountOf(contact: string | undefined): Promise<string | undefined> {
  const links = useSession.getState().links;
  if (contact === undefined || links === undefined) return undefined;
  const view = await links.load();
  return view.state === "ready" ? view.contacts.find((each) => each.id === contact)?.account : undefined;
}

/** The card the report is about, and the person's own name for whom it is from or to. */
function cardNamed(id: string | undefined): { readonly card: RequestCard; readonly name: string | undefined } | undefined {
  const state = useSession.getState().requests?.state.getState();
  const card = id === undefined ? undefined : state?.cards.get(id);
  return card === undefined ? undefined : { card, name: state?.contacts.get(card.account)?.name };
}

export function ReportPersonSheet() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ contact?: string; card?: string; chat?: string; group?: string; message?: string }>();
  // whom a report from a chat is about, by the person's own name for them, once the chat's messages were read; none where the session has no chats
  const [chatName, setChatName] = useState<string | undefined>(undefined);
  const [isChat] = useState(() => (params.chat !== undefined || params.group !== undefined) && hasChats());
  // a group's report is about the sender of the message held, read with its messages
  const groupAccount = useRef<string | undefined>(undefined);
  // the card as the sheet opened: one whose record goes meanwhile is still reported, with what is listed
  const [opened] = useState(() => cardNamed(params.card));
  // each read of the chat's messages keeps its own part: exactly the list on screen goes, and only while it is listed
  const [reads] = useState(chatReads);
  const [items] = useState(() =>
    createReportItems(async () => {
      if (isChat && params.group !== undefined) {
        const found = groupReported(params.group, params.message);
        groupAccount.current = found?.account;
        setChatName(await reportedName(found));
        return reads.read(found);
      }
      if (isChat) {
        const whom = await chatAccount(params.chat);
        setChatName(whom?.name);
        return reads.read(chatReported(whom?.account, params.message));
      }
      const [deck, on] = [useSession.getState().requests, cardNamed(params.card)];
      return deck === undefined || on === undefined ? { ok: false } : deck.reportItems(on.card, reportedPart(on.card).part);
    }),
  );
  /** What the report says beside the reason and the note. Undefined where there is nobody to report. */
  const reported = async () => {
    if (params.card !== undefined) {
      const card = (opened ?? cardNamed(params.card))?.card;
      return card === undefined ? undefined : reportedCard(card, itemsToSend(items.getState()));
    }
    if (isChat) {
      const account =
        params.group !== undefined ? (groupAccount.current ?? groupReported(params.group, params.message)?.account) : (await chatAccount(params.chat))?.account;
      const shown = items.getState();
      const chat = itemsToSend(shown) === undefined ? undefined : reads.partOf(shown.read);
      return account === undefined ? undefined : { account, ...(chat === undefined ? {} : { chat }) };
    }
    const account = await accountOf(params.contact);
    return account === undefined ? undefined : { account };
  };
  const { colors } = useTheme();
  const [reason, setReason] = useState<PersonReason | null>(null);
  const [note, setNote] = useState("");
  const [needs, setNeeds] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const closing = useRef(false);

  const close = () => {
    if (closing.current) return;
    closing.current = true;
    const go = () => {
      if (router.canGoBack()) router.back();
      else router.replace("/chat");
    };
    if (Platform.OS !== "web") return go();
    // the web: the dialog fades (150 ms), then its route goes
    setLeaving(true);
    setTimeout(go, ms(duration.quick));
  };

  const submit = async () => {
    if (sending) return;
    if (!reason) {
      setNeeds(true);
      announce(REPORT_PERSON_WORDS.needsReason(), { assertive: true, shownIn: "alert" });
      return;
    }
    setSending(true);
    setError(null);
    try {
      // the sample build (dev only) sends nothing; a store build always does
      if (!MOCK) {
        const sender = useSession.getState().feedback;
        const found = await reported();
        const answer = sender && found ? await sender.reportPerson(personReport({ ...found, reason, note })) : undefined;
        if (!answer?.ok) {
          const problem = reportPersonProblem(answer?.reason ?? "failed");
          setError(problem);
          announce(problem, { assertive: true, shownIn: "alert" });
          return;
        }
      }
      setSent(true);
      announce(REPORT_PERSON_WORDS.thanks(), { shownIn: "live-region" });
    } catch {
      setError(REPORT_PERSON_WORDS.failed());
    } finally {
      setSending(false);
    }
  };

  return (
    <SettingsDialog label={params.message === undefined ? REPORT_PERSON_WORDS.title() : REPORT_PERSON_WORDS.titleMessage()} leaving={leaving} onDismiss={close}>
      {sent ? (
        <Thanks />
      ) : (
        <>
          <View style={styles.head}>
            <Text variant="title.2" accessibilityRole="header">
              {params.message === undefined ? <Trans>Report this person</Trans> : <Trans>Report this message</Trans>}
            </Text>
            <Text variant="footnote" color="secondary" testID="report-person-sends">
              {params.card === undefined && !isChat ? REPORT_PERSON_WORDS.sends() : REPORT_PERSON_WORDS.sendsCard()}
            </Text>
          </View>
          <View role="radiogroup" aria-label={REPORT_PERSON_WORDS.reasons()} style={styles.reasons}>
            {personReasons().map((r) => {
              const on = r.id === reason;
              return (
                <PressableScale
                  key={r.id}
                  onPress={() => {
                    setReason(r.id);
                    setNeeds(false);
                  }}
                  haptic="select"
                  pressScale="pressLarge"
                  accessibilityRole="radio"
                  accessibilityLabel={r.title}
                  accessibilityHint={r.line}
                  accessibilityState={{ checked: on }}
                  aria-checked={on}
                  style={[
                    styles.reason,
                    { backgroundColor: on ? colors.accent.subtle : colors.bg.sunken, boxShadow: on ? `inset 0 0 0 1.5px ${colors.accent.border}` : undefined },
                  ]}
                >
                  <SymbolView
                    name={
                      on
                        ? { ios: "largecircle.fill.circle", android: "radio_button_checked", web: "radio_button_checked" }
                        : { ios: "circle", android: "radio_button_unchecked", web: "radio_button_unchecked" }
                    }
                    size={20}
                    tintColor={on ? colors.accent.text : colors.text.tertiary}
                  />
                  <View style={styles.words}>
                    <Text variant="body" style={on ? { color: colors.accent.text } : null}>
                      {r.title}
                    </Text>
                    <Text variant="footnote" color="secondary">
                      {r.line}
                    </Text>
                  </View>
                </PressableScale>
              );
            })}
            {needs ? <ErrorLine text={REPORT_PERSON_WORDS.needsReason()} /> : null}
          </View>
          <Field
            label={REPORT_PERSON_WORDS.note()}
            value={note}
            onChangeText={setNote}
            maxLength={PERSON_NOTE_MAX}
            multiline
            textAlignVertical="top"
            accessibilityLabel={REPORT_PERSON_WORDS.note()}
            inputStyle={styles.note}
          />
          {params.card === undefined ? null : <ReportItems store={items} name={opened?.name} disabled={sending} />}
          {isChat ? (
            <ReportItems
              store={items}
              name={chatName}
              disabled={sending}
              title={REPORT_PERSON_WORDS.includeChat()}
              line={params.message === undefined ? REPORT_PERSON_WORDS.includeChatLine() : REPORT_PERSON_WORDS.includeLine()}
            />
          ) : null}
          {error ? <ErrorLine text={error} /> : null}
          <View style={styles.actions}>
            <Button
              label={REPORT_PERSON_WORDS.send()}
              onPress={() => void submit()}
              loading={sending}
              accessibilityHint={REPORT_PERSON_WORDS.sendHint()}
              testID="report-person-send"
            />
            <Button variant="secondary" label={REPORT_PERSON_WORDS.cancel()} onPress={close} haptic={null} testID="report-person-cancel" />
          </View>
        </>
      )}
      {sent ? <Button label={REPORT_PERSON_WORDS.done()} onPress={close} testID="report-person-done" /> : null}
    </SettingsDialog>
  );
}

function Thanks() {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  return (
    <Animated.View entering={FadeIn.duration(ms(reduced ? duration.crossfade : duration.fast))} style={styles.thanks}>
      <View style={[styles.check, { backgroundColor: colors.status.successSubtle }]}>
        <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={20} weight="semibold" tintColor={colors.status.successText} />
      </View>
      <Text variant="title.3" accessibilityRole="header" accessibilityLiveRegion="polite">
        {REPORT_PERSON_WORDS.thanks()}
      </Text>
      <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(REPORT_PERSON_WORDS.thanksLine())}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  head: { gap: 8 },
  reasons: { gap: 8 },
  reason: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 52,
    borderRadius: radius.row,
    borderCurve: "continuous",
  },
  words: { flex: 1, minWidth: 0, gap: 1 },
  note: { minHeight: 72 },
  actions: { gap: 10 },
  thanks: { gap: 8, paddingVertical: 8 },
  check: { width: 40, height: 40, borderRadius: radius.full, alignItems: "center", justifyContent: "center", marginBottom: 4 },
});
