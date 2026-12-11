/**
 * A routine, up close (Tasks → Routines): the app's one sheet (@/ui/DetailSheet) over the page it was opened from (/routine/[id]), as a task's is. It opens on how
 * the routine stands, and each part opens what it is about (./RoutineHub.tsx draws them):
 *
 *   ROUTINE                                              Done
 *   Morning plan
 *   ● Next run in 16 min
 *     Tue, 3 Nov at 8:00 AM
 *   ┌ Instructions: what it does, in a sentence ─────── › ┐
 *   ┌ Schedule: when it runs ── 💬 ┐ ┌ Last run: when ── › ┐
 *   Pause                                              ( o)    It skips its times until you resume it.
 *   Signed on this device, Oct 29. Reads your notes and your chat.
 *   Delete routine
 *
 * - Schedule opens Chat with the start of the person's own sentence in the message box ("Change my Morning plan routine to run "), which they finish in their own
 *   words; your Sylo then proposes the change as a card they sign. There is no schedule editor: a time is said, never stepped. Nothing is sent.
 * - Instructions opens the words in full, which Done saves (client protocol, rule 992): the words alone are sent as they are and sign nothing. A routine that changed
 *   elsewhere meanwhile is refused as stale and the page shows it as it is now. A change that doesn't go through says so and keeps everything typed. A routine whose
 *   words this device can't sign for (one that names skills) is changed only in Chat.
 * - Last run opens the recent runs. They and the signature come from the Unlock Log this device already checks (./facts.ts).
 * - Run now (under the status, on this part only) runs it once, outside its times, and says where that stands in one line under the button: asking and running
 *   (the button busy), done and said, nothing new, did not finish, already running, or cannot run. What it finds arrives in Chat; the page never echoes it.
 * - Pause and resume happen at once, with their own switch: it turns and the page says "Pausing…" or "Resuming…" until your Sylo shows it.
 * - Delete asks first, in place, and says why: it cancels the routine's keys and can't be taken back. The yes is then a hold (as a delete's is:
 *   HoldToConfirm), and "Keep it" is as big and as easy. Nothing is deleted by one tap, a swipe or a default. A routine that is being deleted stays here,
 *   saying so, until it leaves the list; then the page closes.
 * - A routine that isn't listed (a stale link, or one that has been deleted) has no page: it closes once the list has arrived to say so.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, useLocalSearchParams } from "expo-router";
import type { SymbolViewProps } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { announce, useScreenFocused } from "@/design";
import { HoldToConfirm } from "@/features/chat/approval/HoldToConfirm";
import { Note } from "@/features/chat/cards/parts";
import { TextAction } from "@/features/settings/parts";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { openInChat } from "@/features/things/handoff";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/updates";
import { RELEASE } from "@/release";
import { useAgentName } from "@/state/onboarding";
import { Button, DeclineButton, DetailSheet, lastWordsTogether, PressableScale, Switch, Text, useSheetClose } from "@/ui";
import { titleWords } from "../../fx/plain-title";
import { canSave, draftOf, type EditDraft, followed, isChanged, wordsChanged } from "./edit";
import { gistOf, ranNowAfter, signedWords } from "./facts";
import { useRoutineFacts } from "./facts-source";
import {
  changeRoutineDraft,
  defaultCaption,
  detailFoot,
  type RoutineDetail,
  type RoutineRow,
  type RoutinesView,
  RUN_NOW_WORDS,
  runNowBusy,
  runNowLine,
  runNowShown,
  stopQuestion,
} from "./model";
import { PlaceLine } from "./PlaceLine";
import { LastRunTile, RunsPage, SCHEDULE_TRAIL, StatusBlock, Tile, TitleLine, WordsPage } from "./RoutineHub";
import { useRoutinesSource } from "./source";

/** How long a routine may be absent from a ready list before the sheet leaves, and from one this build cannot fill (ms). */
const SHEET_WIDTH = 520;
const SETTLE_MS = 400;
const UNAVAILABLE_MS = 4000;
const SLEEP: SymbolViewProps["name"] = { ios: "moon", android: "bedtime", web: "bedtime" };
const WAITS: SymbolViewProps["name"] = { ios: "hourglass", android: "hourglass_empty", web: "hourglass_empty" };

/** What the page says when your Sylo refused a change because the routine moved on elsewhere: not a failure, so it is told quietly. */
export const staleNote = (): string => t`This routine was changed somewhere else. Here is how it is now.`;

/** What the page says when a change didn't go through: what to do, never a code. */
export function saveProblem(outcome: { readonly outcome: string; readonly code?: string }): string {
  switch (outcome.outcome) {
    case "offline":
      return t`No connection to your Sylo. What you changed is still here: try Done again.`;
    case "unsigned":
      return outcome.code === "cancelled" ? t`Nothing was saved: the check on this device was dismissed.` : t`This device couldn't sign that. Try Done again.`;
    default:
      if (outcome.code === "stale") return staleNote();
      return outcome.code === "locked"
        ? t`Your Sylo can't change it right now. Try Done again in a moment.`
        : t`That didn't go through. Try Done again in a moment.`;
  }
}

export function RoutineSheet() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const name = useAgentName();
  const { view, pause, resume, stop, edit, runNow } = useRoutinesSource(useNow(), name);
  const row = view.groups.flatMap((group) => group.rows).find((each) => each.id === id);
  // a link straight to the page (the address bar, a reload) has nothing under it: Tasks takes its place
  const { leaving, close } = useSheetClose("/things" as Href);

  // nothing to show: leave once the list has arrived to say so (a routine deleted from another device, or a stale link). A list can say
  // "ready" and still be empty for a moment as it loads (a reload, or the sample build's states), so it gets a beat; a build with no
  // routines core never fills, and waits longer in case the session is still on its way
  const missing = (view.status === "ready" || view.status === "unavailable") && !row?.detail;
  useEffect(() => {
    if (!missing) return;
    const timer = setTimeout(close, view.status === "unavailable" ? UNAVAILABLE_MS : SETTLE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing, view.status]);

  // the list not here yet (not synced, offline) or no routines on this build: the sheet comes up and says so, with its way out. Drawing nothing left an
  // invisible layer over the page with no close until the list came, if it ever did
  if (!row?.detail) return view.status === "ready" ? null : <Waiting empty={view.empty} leaving={leaving} close={close} />;
  return (
    <Page
      key={row.id}
      row={row}
      detail={row.detail}
      leaving={leaving}
      close={close}
      onPause={() => pause(row.id)}
      onResume={() => resume(row.id)}
      onStop={() => stop(row.id)}
      onRun={() => runNow(row.id)}
      onSave={(change) => edit(row.id, change)}
    />
  );
}

/** The sheet while there is no routine to show: what the list says of itself (not listed yet, or not on this device), and the sheet's own close. */
function Waiting({ empty, leaving, close }: { empty: RoutinesView["empty"]; leaving: boolean; close: () => void }) {
  return (
    <DetailSheet label={empty?.title ?? t`Routines`} leaving={leaving} onDismiss={() => close()} maxWidth={SHEET_WIDTH}>
      <View style={styles.waiting}>
        <Text variant="headline">{empty?.title ?? t`Routines`}</Text>
        {empty ? (
          <Text variant="subheadline" color="secondary">
            {empty.line}
          </Text>
        ) : null}
      </View>
    </DetailSheet>
  );
}

/**
 * What the page is editing, kept above the sheet: the Unlock Log opens over this route, and the sheet is not drawn while another page is in front (a sheet is a
 * window of its own, over everything), so what was typed is here when it comes back.
 */
function useEditForm(detail: RoutineDetail) {
  // What the page started from: the routine as it was listed when it opened, and its root. Changes are measured against this, never against the live list, so a page
  // left open while the routine changed elsewhere sends only what the person touched, and your Sylo refuses it as stale when the routine has moved on (rule 992).
  const [start, setStart] = useState(() => ({ base: draftOf(detail), root: detail.root }));
  const [draft, setDraft] = useState<EditDraft>(start.base);
  const [reload, setReload] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  return { start, setStart, draft, setDraft, reload, setReload, problem, setProblem };
}

type EditForm = ReturnType<typeof useEditForm>;

type PageProps = {
  row: RoutineRow;
  detail: RoutineDetail;
  leaving: boolean;
  close: (then?: () => void) => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onRun: () => void;
  onSave: BodyProps["onSave"];
};

function Page({ row, detail, leaving, close, onPause, onResume, onStop, onRun, onSave }: PageProps) {
  const form = useEditForm(detail);
  // the Unlock Log opens over this page, not in its place: Back from it is this page, as it was left
  const inFront = useScreenFocused();
  if (!inFront) return null;
  return (
    <DetailSheet label={titleWords(row.title)} leaving={leaving} onDismiss={() => close()} maxWidth={SHEET_WIDTH}>
      <Body
        row={row}
        detail={detail}
        form={form}
        onSchedule={() => close(() => openInChat(changeRoutineDraft(titleWords(row.title)), { kind: "routine", label: titleWords(row.title) }))}
        onPause={onPause}
        onResume={onResume}
        onStop={onStop}
        onRun={onRun}
        onSave={onSave}
        onDone={() => close()}
        onUnlockLog={RELEASE.settings.unlockLog ? () => openSettingsPage("unlock-log") : undefined}
      />
    </DetailSheet>
  );
}

type BodyProps = {
  row: RoutineRow;
  detail: RoutineDetail;
  form: EditForm;
  onSchedule: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onRun: () => void;
  onSave: (change: { replaces: string; title?: string; instructions?: string }) => Promise<{ outcome: string; code?: string }>;
  onDone: () => void;
  onUnlockLog: (() => void) | undefined;
};

type Part = "hub" | "words" | "runs";

function Body({ row, detail, form, onSchedule, onPause, onResume, onStop, onRun, onSave, onDone, onUnlockLog }: BodyProps) {
  useLanguageUpdates();
  const [asking, setAsking] = useState(false);
  const [part, setPart] = useState<Part>("hub");
  const { start, setStart, draft, setDraft, reload, setReload, problem, setProblem } = form;
  const { base } = start;
  const [saving, setSaving] = useState(false);
  const facts = useRoutineFacts(row.id, detail.ranNowAt);
  const now = useNow();
  const question = stopQuestion(titleWords(row.title));
  // a routine that began being deleted while its question was up has no question any more (model's detailFoot), and none waiting to come back
  const foot = detailFoot(detail, asking);
  const isStale = asking && foot !== "question";
  useEffect(() => {
    if (isStale) setAsking(false);
  }, [isStale]);
  // the question is said as it appears (iOS reads no live region); it stands in for the words above it, so the sheet gets no taller (a sheet
  // that sizes itself to its content once, as on Android, would cut the buttons off)
  const isQuestion = foot === "question";
  useEffect(() => {
    if (isQuestion) announce(`${question.title} ${question.line}`, { shownIn: "live-region" });
  }, [isQuestion, question.title, question.line]);

  // where the run now stands is said as it changes (iOS reads no live region)
  const runLine = runNowLine(detail.run);
  useEffect(() => {
    if (runLine !== undefined) announce(runLine, { shownIn: "live-region" });
  }, [runLine]);

  // the words come once keys can open them: until then there is nothing to change, and Done is not offered
  const editable = detail.canEdit && detail.instructions !== undefined;
  const changed = editable && isChanged(draft, base);
  // the routine changed elsewhere: a page the person has not touched follows it, and one they have waits for Done, which your Sylo then refuses as stale; either way
  // the page then shows the routine as it is now
  const follow = followed(start, draft, detail, reload);
  useEffect(() => {
    if (follow) {
      setStart(follow);
      setDraft(follow.base);
      setReload(false);
    }
  }, [follow]);
  const save = async () => {
    if (!changed) return onDone();
    if (!canSave(draft)) return setProblem(t`A routine needs a name and what it does.`);
    setSaving(true);
    setProblem(undefined);
    const answer = await onSave({ replaces: start.root, ...wordsChanged(draft, base) });
    setSaving(false);
    if (answer.outcome === "done") return onDone();
    if (answer.code === "stale") setReload(true);
    setProblem(saveProblem(answer));
  };

  const words = editable ? draft.instructions : detail.instructions;
  if (!isQuestion && part === "runs") return <RunsPage runs={facts.runs} ranNow={ranNowAfter(facts)} now={now} onBack={() => setPart("hub")} />;
  if (!isQuestion && part === "words" && words !== undefined) {
    return (
      <View style={styles.body}>
        <WordsPage detail={detail} value={words} onChange={(instructions) => setDraft({ ...draft, instructions })} onBack={() => setPart("hub")} />
        {detail.changeInChat ? <Note text={t`Change this one in Chat.`} /> : null}
      </View>
    );
  }

  const gist = gistOf(words);
  const rowTitle = titleWords(row.title);
  const signed = [facts.signed === undefined ? undefined : `${signedWords(facts.signed)}.`, readsLine(detail.reads)]
    .filter((part) => part !== undefined)
    .join(" ");
  return (
    <View style={styles.body}>
      <View style={styles.top}>
        <View style={styles.head}>
          <Text variant="caption" color="tertiary" style={styles.tag}>
            <Trans>ROUTINE</Trans>
          </Text>
          {isQuestion ? null : editable ? (
            <TextAction
              label={saving ? t`Saving…` : t`Done`}
              name={changed ? t`Save ${rowTitle} and close` : t`Close`}
              onPress={() => void save()}
              disabled={saving}
              hint={changed ? t`Saves your changes` : t`Nothing changed`}
            />
          ) : null}
        </View>
        {isQuestion ? (
          <Text variant="title.2" accessibilityRole="header" wholeWords>
            {titleWords(row.title)}
          </Text>
        ) : (
          <TitleLine title={editable ? draft.title : titleWords(row.title)} onChange={editable ? (title) => setDraft({ ...draft, title }) : undefined} />
        )}
        {detail.origin === "default" && !isQuestion ? (
          <Text variant="footnote" color="tertiary">
            {defaultCaption()}
          </Text>
        ) : null}
      </View>
      {isQuestion ? null : (
        <>
          <StatusBlock status={detail.status} pending={changed ? t`Edited. Done saves your changes.` : undefined} />
          {runNowShown(row, part, foot) ? (
            <View style={styles.run}>
              <Button
                variant="secondary"
                block={false}
                label={RUN_NOW_WORDS.label}
                loading={runNowBusy(detail.run)}
                onPress={onRun}
                style={styles.runButton}
                accessibilityHint={RUN_NOW_WORDS.hint}
              />
              {runLine === undefined ? null : (
                <Text variant="footnote" color="tertiary" accessibilityLiveRegion="polite" aria-live="polite">
                  {runLine}
                </Text>
              )}
            </View>
          ) : null}
          {problem ? (
            <Text variant="subheadline" color={problem === staleNote() ? "secondary" : "danger"} accessibilityLiveRegion="polite" aria-live="polite">
              {problem}
            </Text>
          ) : null}
          {row.needs ? <Note glyph={WAITS} text={row.needs} /> : null}
          <View style={styles.cards}>
            <Tile
              label={t`Instructions`}
              lines={[gist ?? t`Your Sylo can't read these right now.`]}
              clamp={3}
              onPress={words === undefined ? undefined : () => setPart("words")}
              hint={t`Shows what it does in full`}
            />
            <View style={styles.pair}>
              <Tile
                slot
                label={t`Schedule`}
                trail={SCHEDULE_TRAIL}
                lines={[detail.days, detail.rest, ...(detail.elsewhere === undefined ? [] : [detail.elsewhere])]}
                onPress={onSchedule}
                hint={t`Opens Chat with the start of a message to finish. Nothing is sent.`}
              />
              <LastRunTile runs={facts.runs} ranNow={ranNowAfter(facts)} now={now} onPress={() => setPart("runs")} />
            </View>
          </View>
          <PlaceLine routine={row.id} />
          {detail.action === null ? <Note glyph={SLEEP} text={detail.note} tone="secondary" /> : null}
        </>
      )}
      {foot === "question" ? (
        <View style={styles.ask} accessibilityLiveRegion="polite" aria-live="polite">
          <Text variant="headline" accessibilityRole="header">
            {question.title}
          </Text>
          <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
            {lastWordsTogether(question.line)}
          </Text>
          <View style={styles.askButtons}>
            {/* the yes for what can't be taken back is a hold, as a delete's is; "Keep it" is the smaller, lighter decline, and no haptic */}
            <HoldToConfirm
              label={t`Hold to delete`}
              action={t`Delete ${rowTitle}`}
              hint={t`Hold until it fills. It can't be undone.`}
              onConfirm={() => {
                setAsking(false);
                onStop();
              }}
            />
            <DeclineButton label={t`Keep it`} onPress={() => setAsking(false)} accessibilityHint={t`Nothing changes.`} />
          </View>
        </View>
      ) : foot === "controls" ? (
        <View style={styles.controls}>
          {detail.action ? (
            <View style={styles.pause}>
              <View style={styles.pauseWords}>
                <Text variant="body">
                  <Trans>Pause</Trans>
                </Text>
                <Text variant="footnote" color="tertiary">
                  <Trans>It skips its times until you resume it.</Trans>
                </Text>
              </View>
              <Switch
                value={detail.action === "resume"}
                onValueChange={(on) => (on ? onPause() : onResume())}
                accessibilityLabel={t`Pause ${rowTitle}`}
                accessibilityHint={
                  detail.action === "pause" ? t`It skips its times until you resume it. It stays signed.` : t`It runs again from its next time.`
                }
              />
            </View>
          ) : null}
          {signed === "" ? null : onUnlockLog ? (
            // where the routine card said each release shows; its own words stay the card's
            <PressableScale
              onPress={onUnlockLog}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={signed}
              accessibilityHint={t`Opens the Unlock Log, the record of every time your data was opened`}
            >
              <Text variant="footnote" color="tertiary">
                {signed}
              </Text>
            </PressableScale>
          ) : (
            <Text variant="footnote" color="tertiary">
              {signed}
            </Text>
          )}
          {detail.canStop ? (
            <View style={styles.ends}>
              <TextAction
                label={t`Delete routine`}
                name={t`Delete ${rowTitle}`}
                tone="danger"
                onPress={() => setAsking(true)}
                hint={t`Asks first. It can't be undone.`}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** What the routine reads, in one sentence: "Reads your notes and your connected accounts." */
function readsLine(reads: readonly string[]): string | undefined {
  const names = reads.map((read) => read.replace(/^Your /, "your ").replace(/,.*$/, "")).filter((read) => read !== "");
  if (names.length === 0) return undefined;
  const head = names.slice(0, -1).join(", ");
  const last = names.at(-1) ?? "";
  const list = names.length === 1 ? last : t`${head} and ${last}`;
  return t`Reads ${list}.`;
}

const styles = StyleSheet.create({
  body: { gap: 16 },
  waiting: { gap: 6, paddingBottom: 8 },
  top: { gap: 4 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  tag: { letterSpacing: 0.6 },
  run: { gap: 6 },
  // the button hugs its label and sits at the start, over its line (a hugging button centers itself)
  runButton: { alignSelf: "flex-start" },
  cards: { gap: 10 },
  // the two cards share the row: equal widths, and as tall as the taller of them
  pair: { flexDirection: "row", alignItems: "stretch", gap: 10 },
  ask: { gap: 6 },
  askButtons: { gap: 8, marginTop: 6 },
  controls: { gap: 12 },
  pause: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  pauseWords: { flex: 1, gap: 2 },
  ends: { flexDirection: "row", alignItems: "center" },
});
