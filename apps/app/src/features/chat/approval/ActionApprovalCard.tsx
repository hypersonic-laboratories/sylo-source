/**
 * ActionApprovalCard: an approval, answered on its own card: sending as you, changing your calendar, sharing, deleting, paying. The yes is
 * said here, never on a row: a tap for what Undo or a second message could mend, a hold for what can't be taken back.
 * The money slide (ApprovalCard: a slide, then Face ID) is the sample chat's only.
 *
 *   ╭──────────────────────────────────────╮  panel 28, the needs-you beam while it waits; no mascot
 *   │ (✈) Sylo wants to send a message     │  CardHead: a glyph by kind heading the title and
 *   │     maya@example.com                 │  the account it acts through under it
 *   │ To       Priya Desai                 │  Facts (`rows`): every one
 *   │ Subject  Thursday                    │
 *   │ ╭──────────────────────────────────╮ │
 *   │ │ Running about 10 minutes late…   │ │  Detail: exactly what the yes allows, all of it
 *   │ ╰──────────────────────────────────╯ │  (Show all past six lines; never clipped)
 *   │ ◷ Sylo waits for your answer until … │
 *   │ [ Send                             ] │  `commit` (a delete: Hold to delete, `heavy`)
 *   │ [ Not now                          ] │
 *   │        Allow for this errand         │  the quiet third, only where there is one to give
 *   │           Always approve             │  a card a pre-approval could cover: opens the account's pre-approval settings
 *   ╰──────────────────────────────────────╯
 *
 *   <ActionApprovalCard ask={ask} fresh light="moving" />
 *
 * - It draws an `Ask` (./ask.ts) and nothing else: a real approval reaches it through ./live.ts (the dock above the composer, ApprovalDock),
 *   the sample chat's through ./SampleApproval.tsx. The card never asks which.
 * - A message to a contact is headed by who it goes to, drawn as the People screens draw them: their photo or initials, never a creature.
 * - Glyphs by kind: send a paper plane, calendar a calendar with a plus, share people and arrows, delete a bin, pay a card, a call a
 *   phone, other a checked shield.
 * - "Not now" is a step smaller and plainer than the yes (36 pt against 44, medium against semibold), and no haptic.
 * - Answered, it becomes its receipt in place (CardShell); an answer taken back, or one your Sylo didn't take, brings the card back as it
 *   was, with why under its details.
 * - A card this device gives no yes to (it can't read it, or it changed while it waited) says so, and offers the no alone: one "Not now",
 *   and nothing that approves. No card is left with nothing to press.
 * - Whole, at any length: it stands in the conversation, which scrolls past it as it does past a reply; nothing scrolls inside it.
 * - No arrival haptic: you didn't cause it.
 */

import { t } from "@lingui/core/macro";
import type { SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { PersonDisc } from "@/features/people/PersonDisc";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, leftToRight, Text } from "@/ui";
import { askHead, askPreview } from "../asks/preview";
import { ASK_ART as ART } from "../asks/preview-art";
import { CardShell } from "../cards/CardShell";
import { HonestLine } from "../cards/HonestLine";
import { Actions, CardHead, Detail, Facts, Note, Quiet } from "../cards/parts";
import type { Ask, AskGlyph } from "./ask";
import { ExpandButton } from "./DraftBody";
import { HoldToConfirm } from "./HoldToConfirm";

const GLYPH: Record<AskGlyph, SymbolViewProps["name"]> = {
  send: { ios: "paperplane", android: "send", web: "send" },
  mail: { ios: "envelope", android: "mail", web: "mail" },
  calendar: { ios: "calendar.badge.plus", android: "calendar_add_on", web: "calendar_add_on" },
  share: { ios: "person.fill.and.arrow.left.and.arrow.right", android: "share", web: "share" },
  delete: { ios: "trash", android: "delete", web: "delete" },
  pay: { ios: "creditcard", android: "credit_card", web: "credit_card" },
  call: { ios: "phone", android: "call", web: "call" },
  login: { ios: "key", android: "key", web: "key" },
  locked: { ios: "lock", android: "lock", web: "lock" },
  level: { ios: "dial.medium", android: "tune", web: "tune" },
  other: { ios: "checkmark.shield", android: "verified_user", web: "verified_user" },
};

const CLOCK: SymbolViewProps["name"] = { ios: "clock", android: "schedule", web: "schedule" };

/** Labels longer than this many letters ("Subject", "In reply to") get the wider column, so none breaks inside a word. */
const SHORT_LABEL = 6;
const WIDE_LABELS = 84;

export type ActionApprovalCardProps = {
  ask: Ask;
  /** It just arrived: it Appears. One that was already there (the app reopened, a thread opened) simply sits. */
  fresh?: boolean;
  /** Whether its needs-you light may move: one light moves on a screen, the rest hold still. */
  light?: "moving" | "still";
  /** Over a picture or the Sylo sky, the cards' glass (CardShell): a card in the conversation. */
  glass?: boolean;
  /** An ask at the conversation's end, by its id: its ending is kept there (CardShell's `keep`). */
  keep?: string;
  /** What its receipt opens: the whole of it, or its head alone (a Locked ask: the names Locked hides are never kept outside it). */
  keeps?: "whole" | "head";
};

export function ActionApprovalCard({ ask, fresh = false, light = "still", glass = false, keep, keeps = "whole" }: ActionApprovalCardProps) {
  useLanguageUpdates();
  const answers = ask.answers;
  const waits = ask.outcome === null;
  // the hold and its Not now stay one height at large text sizes (Actions does the same for the rest)
  const wide = ask.rows.some((row) => row.label.length > SHORT_LABEL);
  const draft = ask.draft;
  // a command the yes runs is shown whole, above the answers: the yes is only reached past its last line
  const whole = ask.wholeDetail === true;
  const detail = ask.detail ? (
    // a command is drawn left to right whatever letters it holds (a drawing only; the yes is for the words as they are)
    <Detail text={whole ? leftToRight(ask.detail) : ask.detail} unfolded={whole || ask.unfolded === true} mono={whole} />
  ) : null;
  return (
    <CardShell
      outcome={ask.outcome}
      receipts={ask.receipts}
      fresh={fresh}
      glass={glass}
      {...(keep === undefined ? {} : { keep, preview: keeps === "whole" ? askPreview(ask) : askHead(ask) })}
      beam={{ active: waits, moving: light === "moving" && waits }}
      accessibilityLabel={ask.label}
    >
      <View style={styles.body}>
        <View>
          {ask.person ? (
            <View style={styles.personHead}>
              <PersonDisc name={ask.person.name} account={ask.person.account} photo={ask.person.photo} />
              <View style={styles.personWords}>
                <CardHead title={ask.title} surface={ask.surface} />
              </View>
            </View>
          ) : (
            <CardHead
              title={ask.title}
              surface={ask.surface}
              site={ask.surface ? undefined : ask.site}
              {...(ART[ask.glyph] ? { art: ART[ask.glyph] } : { glyph: GLYPH[ask.glyph] })}
            />
          )}
          {draft ? <ExpandButton onPress={draft.onOpenEditor} /> : null}
        </View>
        {ask.reason ? (
          <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
            {ask.reason}
          </Text>
        ) : null}
        {/* what the yes runs comes first when it is read to its end: the facts about where follow it, so it is the first thing in view */}
        {whole ? detail : null}
        {ask.rows.length ? <Facts rows={ask.rows} labelWidth={wide ? WIDE_LABELS : undefined} /> : null}
        {draft?.leftOff ? <LeftOff addresses={draft.leftOff.addresses} onAdd={draft.leftOff.onAdd} /> : null}
        {whole ? null : detail}
        {ask.problem ? (
          // why a live region: the line arrives after an answer didn't go through, under the buttons' reader (Android and the web; iOS is told by the dock)
          <View accessibilityLiveRegion="polite">
            <Note glyph={{ ios: "exclamationmark.circle", android: "error", web: "error" }} text={ask.problem} tone={answers ? "danger" : "secondary"} />
          </View>
        ) : null}
      </View>

      {!answers ? (
        ask.notNow ? (
          // the no alone: there is no yes on this card to stand beside it
          <View style={styles.actions}>
            <Button variant="secondary" size="card" label={t`Not now`} onPress={ask.notNow.onDecline} haptic={null} accessibilityHint={ask.notNow.keeps} />
          </View>
        ) : null
      ) : answers.hold && !answers.yesOff ? (
        <View style={styles.actions}>
          <View>
            {/* keyed by what the yes is for: a hold under way when the card comes to ask for something else starts over, and completes nothing */}
            <HoldToConfirm key={answers.reading} label={answers.commit} action={answers.act} hint={answers.commitHint} onConfirm={answers.onApprove} />
          </View>
          {/* "Not now" under the hold, as tall as it, in the quiet fill, and no haptic */}
          <Button variant="secondary" size="card" even label={t`Not now`} onPress={answers.onDecline} haptic={null} accessibilityHint={answers.keeps} />
          {answers.always ? (
            <Quiet act={{ label: t`Always approve`, haptic: "select", hint: answers.always.hint, onPress: answers.always.onPress }} disabled={false} />
          ) : null}
        </View>
      ) : (
        <Actions
          primary={{
            label: answers.commit,
            haptic: "commit",
            hint: answers.commitHint,
            disabled: answers.yesOff === true,
            onPress: answers.onApprove,
          }}
          extra={
            answers.errand
              ? { label: t`Allow for this errand`, haptic: "commit", hint: answers.errand.hint, onPress: answers.errand.onPress }
              : draft
                ? {
                    label: t`Edit`,
                    haptic: "select",
                    hint: t`Change who it goes to, the subject or the message, on its own screen`,
                    onPress: draft.onOpenEditor,
                  }
                : undefined
          }
          notNow={answers.onDecline}
          notNowHint={answers.keeps}
          also={answers.always ? { label: t`Always approve`, haptic: "select", hint: answers.always.hint, onPress: answers.always.onPress } : undefined}
        />
      )}
      {/* how long it waits: small and centred under the answers, one row when it fits, else a sentence a row (../cards/HonestLine) */}
      {ask.until ? <HonestLine glyph={CLOCK} text={ask.until} /> : null}
    </CardShell>
  );
}

/** A reply's card names who it left off, because only a message's text names them, with one tap to put each on the Cc line. */
function LeftOff({ addresses, onAdd }: { addresses: readonly string[]; onAdd: (address: string) => void }) {
  useLanguageUpdates();
  const list = addresses.join(", ");
  return (
    <View style={styles.leftOff}>
      <Note glyph={{ ios: "person.crop.circle.badge.xmark", android: "info", web: "info" }} text={t`Left off: ${list}`} tone="secondary" />
      {addresses.map((address) => (
        <Quiet
          key={address}
          disabled={false}
          act={{
            label: addresses.length === 1 ? t`Add to Cc` : t`Add ${address} to Cc`,
            haptic: "select",
            hint: t`Puts ${address} on the Cc line of this email`,
            onPress: () => onAdd(address),
          }}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  // Actions' own rhythm, for the hold and its "Not now"
  actions: { gap: 8, marginTop: 2 },
  // the panel's own rhythm between its pieces (CardShell)
  body: { gap: 12 },
  leftOff: { gap: 2 },
  // CardHead's own row, with the person's disc where its glyph stands
  personHead: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  personWords: { flex: 1 },
});
