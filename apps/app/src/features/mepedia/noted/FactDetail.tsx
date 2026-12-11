/**
 * FactDetail: a fact, opened. The one sheet every way into a fact opens (the Facts list, a day's facts, Just learned, a page's notes and
 * its "Also noted", a sentence's citation, the globe's panel, the Journal, a source's facts): the same sections, acts and words wherever it
 * is pressed from. It reads what it needs itself (the notes' source, what is being done to the fact), so a caller hands it the fact and nothing
 * else. A sheet over the page from a tap on its row, the page behind it blurred and dimmed (@/ui/DetailSheet: a bottom sheet on a
 * phone, a card on a wide window). Nothing expands in the list; everything about the fact is here, in the order a person asks it.
 *
 *   Prefers the aisle seat on long flights                (a sensitive fact reads 'A sensitive fact' with ( Show ) under it, until shown)
 *   Max noted this on Tue, Oct 13 at 9:41 AM.
 *   From          💬 Main chat · Message · Tue                  ›
 *   Page          (M) Mira                                      ›
 *   About         ( 👤 Mira ) ( 📍 Lisbon )
 *   How much it matters     [ A little | Some | A lot ]
 *   ( Mark sensitive )   its note, under it
 *   ( Edit )
 *   ───────────────────────────────────────  (the foot: pinned under the scroll, so it is always in reach)
 *   ( 🗑 Hold to forget )         a hold, never a tap (ui/HoldToForget); when it fills, the fact's words come apart into dust
 *
 * - Edit turns the sheet into a field with the fact's words and Save: the words are changed through your Sylo, who keeps who wrote the
 *   fact and when. Nothing is said to have happened until your Sylo says so: Save and Forget close the sheet, and the row says "Saving…"
 *   or "Forgetting…" until the answer lands.
 * - A fact can be edited, marked, weighed or forgotten at any time, connected or not: an act asked while nothing can carry it is shown as
 *   done, kept on this device, and sent when the connection is back (the act itself starts the connection; ./live `#hold`). Forgetting is a
 *   hold: one tap forgets nothing, and a screen reader is asked first. When the hold fills the words come apart (fx/Dissolve; a plain fade under Reduce Motion), then the sheet closes on the row's
 *   "Forgetting…". Mark sensitive carries its own note under it.
 * - Where a source only reads (no `does`), the acts are left out; there is no other state in which the sheet refuses.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { duration, ms, useReducedMotion, useTheme } from "@/design";
import { useNow } from "@/features/things/useNow";
import { Dissolve, type DissolveHandle, dustSeed } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, DetailSheet, Field, HoldToForget, PressableScale, Text } from "@/ui";
import { FactCame, FactFaded, FactPages, FactWeight, SensitiveAct } from "../sources/FactReceipt";
import { useSyloWords } from "../use-sylo-words";
import { FactHistoryLines } from "./FactHistory";
import { factDetailView } from "./fact-detail";
import { HiddenFact, ShowFact } from "./HiddenFact";
import { useMepediaSource, useNotedState } from "./use-noted";
import { useRevealed } from "./use-revealed";
import { forgetOne, type NotedRowView, rowDoingWords } from "./view";

const PENCIL = { ios: "pencil", android: "edit", web: "edit" };

export type FactDetailProps = {
  row: NotedRowView;
  name: string;
  onClose: () => void;
};

export function FactDetail({ row, name, onClose }: FactDetailProps) {
  useLanguageUpdates();
  const syloWords = useSyloWords();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const { noted } = useMepediaSource();
  const does = noted.does;
  const state = useNotedState(noted);
  const now = useNow();
  const doing = state.doing?.get(row.id);
  // a sensitive fact is hidden until shown, here or in the row it opened from: one set for both (./revealed)
  const { shown, reveal } = useRevealed();
  const revealed = shown.has(row.id);
  const view = factDetailView({ line: row.line, doing, weighs: state.weighs === true, acts: does !== undefined, name, revealed, lines: state.lines, now });
  const [leaving, setLeaving] = useState(false);
  const [editing, setEditing] = useState(false);
  // the hold filled: the words come apart, the sheet closes, then the fact is asked to go (the row says "Forgetting…" until your Sylo
  // answers). Asked after, so an answer that lands mid-dust can't take the row, and this sheet with it, from under the words.
  const dust = useRef<DissolveHandle>(null);
  const [primed, setPrimed] = useState(false);
  const asked = useRef<"no" | "armed" | "sent">("no");
  const forgetNow = () => {
    if (asked.current !== "armed") return;
    asked.current = "sent";
    does?.forget(row.line);
  };
  // a sheet swiped away while its words are still coming apart still forgets: the hold was the yes
  const forgetLast = useRef(forgetNow);
  forgetLast.current = forgetNow;
  useEffect(() => () => forgetLast.current(), []);
  const [draft, setDraft] = useState(row.text);
  const said = doing === undefined ? undefined : rowDoingWords(doing, name);
  const hidden = row.hidden !== undefined && !revealed;

  // the sheet fades, then the list drops it (the web's idea sheet does the same)
  const close = (then?: () => void) => {
    setLeaving(true);
    setTimeout(() => {
      onClose();
      then?.();
    }, ms(duration.quick));
  };
  const trimmed = draft.trim();
  const save = () => {
    if (trimmed === "" || trimmed === row.text.trim()) return;
    does?.weigh(row.line, { text: trimmed });
    close();
  };

  const title = (
    <HiddenFact hidden={hidden} variant="title.3">
      {syloWords(row.text)}
    </HiddenFact>
  );

  // the hold to forget stays pinned under the scroll, whatever the window: it is always in reach, and what scrolls fades into it
  const foot =
    view.acts && !editing ? (
      <View style={styles.acts}>
        <HoldToForget
          label={view.forget.label}
          action={forgetOne().action}
          hint={forgetOne().hint}
          disabled={view.forget.disabled}
          onStart={() => setPrimed(true)}
          onConfirm={() => {
            asked.current = "armed";
            dust.current?.play();
          }}
        />
        {doing?.kind === "failed" ? (
          <Button label={t`Dismiss`} variant="secondary" haptic="select" onPress={() => does?.settle(row.id)} accessibilityLabel={t`Dismiss the message`} />
        ) : null}
      </View>
    ) : undefined;

  return (
    <DetailSheet label={t`Fact`} docks leaving={leaving} onDismiss={() => close()} foot={foot}>
      {editing ? (
        <>
          <Field
            label={t`Edit this fact`}
            value={draft}
            onChangeText={setDraft}
            multiline
            autoFocus
            maxLength={2000}
            inputStyle={styles.input}
            accessibilityHint={t`Changes the words of this fact`}
          />
          <View style={styles.editActs}>
            <Button label={t`Save`} onPress={save} disabled={trimmed === "" || trimmed === row.text.trim()} block />
            <DeclineButton
              label={t`Cancel`}
              onPress={() => {
                setDraft(row.text);
                setEditing(false);
              }}
            />
          </View>
        </>
      ) : (
        <>
          <View style={styles.words}>
            <Dissolve ref={dust} prepare={primed} seed={dustSeed(row.id)} reduced={reduced} onDone={() => close(forgetNow)}>
              {hidden ? (
                <PressableScale
                  onPress={() => reveal(row.id)}
                  pressScale="pressLarge"
                  accessibilityRole="button"
                  accessibilityLabel={row.hidden?.label}
                  accessibilityHint={view.show?.hint}
                >
                  {title}
                </PressableScale>
              ) : (
                title
              )}
            </Dissolve>
            <Text variant="callout" color="secondary" style={styles.tabular}>
              {row.origin}
            </Text>
            {view.show === undefined ? null : (
              <View style={styles.show}>
                <ShowFact onPress={() => reveal(row.id)} />
              </View>
            )}
          </View>
          <FactCame line={row.line} revealed={!hidden} leave={close} />
          {view.pages ? <FactPages line={row.line} about={row.about} leave={close} /> : null}
          <FactWeight line={row.line} doing={doing} />
          <FactFaded line={row.line} doing={doing} />
          {view.history === undefined ? null : <FactHistoryLines history={view.history} />}
          {said ? <Said words={said.words} problem={!said.busy} /> : null}
          {view.acts ? (
            <View style={styles.acts}>
              <SensitiveAct line={row.line} doing={doing} />
              <Button
                label={t`Edit`}
                variant="secondary"
                haptic="select"
                leading={<SymbolView name={PENCIL as SymbolViewProps["name"]} size={18} weight="medium" tintColor={colors.text.primary} />}
                onPress={() => {
                  // editing reads the words: a hidden fact is shown first
                  reveal(row.id);
                  setEditing(true);
                }}
                accessibilityHint={t`Changes the words of this fact`}
              />
            </View>
          ) : null}
        </>
      )}
    </DetailSheet>
  );
}

function Said({ words, problem }: { words: string; problem: boolean }) {
  return (
    <Text variant="footnote" color={problem ? "primary" : "secondary"} accessibilityLiveRegion="polite" aria-live="polite">
      {words}
    </Text>
  );
}

const styles = StyleSheet.create({
  words: { gap: 6 },
  show: { flexDirection: "row", marginTop: 4 },
  tabular: { fontVariant: ["tabular-nums"] },
  acts: { gap: 8 },
  editActs: { gap: 8 },
  input: { minHeight: 96, textAlignVertical: "top" },
});
