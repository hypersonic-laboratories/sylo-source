/**
 * What Sylo keeps: the person's say over what goes into their notes. It is the first part of Memory (./MemoryScreen, /mepedia/memory), which
 * names the page and draws the facts' own rows (the export, Forget everything) after it.
 *
 *   What Sylo keeps
 *   ┌ Remember new things                     (on) ┐
 *   │ Say when it remembers                   (on) │
 *   └───────────────────────────────────────────────┘
 *   Leave out
 *   ┌ Sylo won’t add a note that has one of these … ┐
 *   │ ( health × ) ( work gossip × )                │
 *   │ [ Add a topic                        Add ]    │
 *   │ A word or a few: letters, numbers, …          │
 *   └───────────────────────────────────────────────┘
 *   ┌ Rebuild Mepedia                               ┐   a sheet confirms it first (./rebuild): what it does, how long, what it costs
 *   └───────────────────────────────────────────────┘
 *   This setting is the same on every device …         what it does, and what it doesn't, in small print
 *
 * - It draws one interface (./keeping/source) and never asks who fills it: the person's setting as their Sylo keeps it (./keeping/live),
 *   or the sample chat's choices (./keeping/sample). Every word is worked out in ./keeping/view.
 * - A control shows what the source's keeper answered, never what was pressed: a switch stays where it is and says "Turning off…"
 *   until the answer, then reads as answered. One change goes at a time, and nothing else takes a press meanwhile.
 * - Every state that takes no change says why, in a sentence over the controls, and the controls are off in it: not connected, your
 *   Sylo sealed, an older Sylo, the setting never sent, and a setting your Sylo can't read, which offers "Set it again".
 * - A topic that can't be added says why under the field as it is typed, and what is typed stays there until it is on the list:
 *   through a refusal, and through a change arriving from another device.
 * - When the controls move by themselves (a change arrives from another device, a topic leaves the list, a sentence appears over
 *   them), a press in the next half second does nothing: the control under the finger may not be the one it was aimed at.
 * - A screen reader hears each change as it lands, a change that arrives from elsewhere, and why one wasn't made.
 *
 * Dev: /mepedia/memory?keeping=<state> (./keeping/dev-keeping, the sample-data build) · &focus=1 (Add a topic, keyboard up).
 */

import { t } from "@lingui/core/macro";
import { Stack, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, StyleSheet, type TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { announce, concentric, haptic, radius, useTheme } from "@/design";
import { takesPress } from "@/features/chat/cards/rest";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { Group, GroupTitle, Row, SettingsPage, ToggleRow } from "@/features/settings/parts";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, DeclineButton, Field, lastWordsTogether, PressableScale, Text } from "@/ui";
import { Skeleton, SkeletonBlock, SkeletonText } from "@/ui/Skeleton";
import { Toast } from "@/ui/Toast";
import { Dialog } from "./Dialog";
import { DreamsGroup } from "./dreams/DreamsGroup";
import type { KeepingChange, KeepingSource } from "./keeping/source";
import { failedWords, type KeepingView, keepingSays, keepingView, placesOf } from "./keeping/view";
import type { RebuildSource } from "./rebuild/source";
import { rebuilding, rebuildView } from "./rebuild/view";

export function KeepingScreen({
  source,
  rebuild,
  preview = false,
  title,
  heading,
  children,
}: {
  source: KeepingSource;
  rebuild?: RebuildSource | undefined;
  preview?: boolean;
  /** The page's name where the setting is one part of a page (Memory, ./MemoryScreen). Left out: the setting's own. */
  title?: string;
  /** What stands over the switches there: the setting's own name, which the page no longer carries. */
  heading?: string;
  /** What the page holds after the setting. Drawn whatever the setting is doing: it never waits for it. */
  children?: ReactNode;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const name = useAgentName();
  const params = useLocalSearchParams<{ focus?: string }>();
  const state = useSyncExternalStore(source.subscribe, source.getState, source.getState);
  const [draft, setDraft] = useState("");
  const [asked, setAsked] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const view = useMemo(() => keepingView(state, { name, draft, asked, preview }), [state, name, draft, asked, preview, i18n.locale]);
  const { shown } = state;
  // part of a page: its name stands over it whatever it is doing. Over the switches it is their group's own heading; with no switches to
  // draw (the setting on its way, a sentence in their place) it stands alone, in the same place. And its small print stays under it, where
  // the page alone would put it at its foot
  const switches = view.remember !== undefined && view.say !== undefined;
  const lone = heading !== undefined && !switches;
  const footed = preview && children === undefined;

  // when the controls last moved by themselves: the setting read otherwise, or a sentence came, went or changed above them (over
  // the page, or under the switches, where what became of a change to one is said and pushes the list down). A press sooner than a
  // rest after that may have been aimed at another control, or at a setting the person hasn't read
  const movedAt = useRef<number | undefined>(undefined);
  const places = placesOf(view);
  const drawn = useRef({ shown, places });
  // noted as the draw is committed, before it is on screen: no press can come between the controls moving and the rest beginning
  useLayoutEffect(() => {
    if (drawn.current.shown !== shown || drawn.current.places !== places) movedAt.current = Date.now();
    drawn.current = { shown, places };
  }, [shown, places]);
  const ask = (change: KeepingChange): void => {
    if (shown === undefined || !takesPress(movedAt.current, Date.now())) return;
    source.does.change(shown, change);
  };

  // what happened, said once: a change from here that landed (and a topic that is on the list now leaves the field), or one that
  // arrived from another device, which is also shown, since the controls moved under the person's eyes
  const saidSeq = useRef(state.said?.seq);
  useEffect(() => {
    const said = state.said;
    if (said === undefined || said.seq === saidSeq.current) return;
    saidSeq.current = said.seq;
    const words = keepingSays(said);
    if (said.kind === "moved") setToast(words);
    else {
      if (said.change.kind === "leave") {
        setDraft("");
        setAsked(false);
      }
      announce(words);
    }
  }, [state.said]);

  // why a change wasn't made, said aloud as well as shown where it was asked
  const failed = useRef(state.failed);
  useEffect(() => {
    if (state.failed !== undefined && state.failed !== failed.current) {
      haptic("warning");
      announce(failedWords(state.failed, name), { assertive: true, shownIn: "live-region" });
    }
    failed.current = state.failed;
  }, [state.failed, name]);

  // what became of the last change is let go with the page
  const does = source.does;
  useEffect(() => () => does.settle(), [does]);

  return (
    <View style={styles.fill}>
      <SettingsPage title={title ?? view.title} footer={footed ? view.print.join(" ") : undefined}>
        <Stack.Screen options={{ title: title ?? view.title }} />
        {lone ? <GroupTitle>{heading}</GroupTitle> : null}
        <Skeleton loading={view.loading} label={view.loadingLabel} bones={<KeepingBones under={lone} />}>
          {view.notice ? (
            <View style={[styles.notice, lone && styles.under, { backgroundColor: colors.bg.surface }]}>
              <Text variant="subheadline" accessibilityLiveRegion="polite" aria-live="polite" lineBreakStrategyIOS="push-out">
                {lastWordsTogether(view.notice.line)}
              </Text>
              {view.again ? (
                <Button
                  label={view.again.label}
                  block={false}
                  haptic="select"
                  loading={view.again.busy}
                  disabled={view.again.disabled}
                  onPress={() => ask({ kind: "again" })}
                  accessibilityHint={view.again.hint}
                  style={styles.again}
                />
              ) : null}
            </View>
          ) : null}
          {view.remember && view.say ? (
            <Group {...(heading === undefined ? {} : { title: heading })}>
              <ToggleRow
                title={view.remember.title}
                line={view.remember.line}
                value={view.remember.value}
                disabled={view.remember.disabled}
                busy={view.remember.busy}
                onChange={(on) => ask({ kind: "remember", on })}
              />
              <ToggleRow
                title={view.say.title}
                line={view.say.line}
                value={view.say.value}
                disabled={view.say.disabled}
                busy={view.say.busy}
                onChange={(on) => ask({ kind: "say", on })}
              />
            </Group>
          ) : null}
          {view.switchesSaid ? <Said {...view.switchesSaid} /> : null}
          {view.leaveOut ? (
            <Group title={t`Leave out`} note={view.leaveOut.note}>
              <LeaveOut
                leaveOut={view.leaveOut}
                draft={draft}
                onDraft={(text) => {
                  setDraft(text);
                  setAsked(false);
                  if (state.failed?.change.kind === "leave") does.settle();
                }}
                onAdd={() => {
                  setAsked(true);
                  if (view.leaveOut?.add.ready) ask({ kind: "leave", topic: draft });
                }}
                onRemove={(topic) => ask({ kind: "allow", topic })}
                focus={__DEV__ && params.focus === "1"}
              />
            </Group>
          ) : null}
          {footed ? null : (
            <View style={styles.print}>
              {view.print.map((line) => (
                <Text key={line} variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
                  {lastWordsTogether(line)}
                </Text>
              ))}
              {view.disclosure ? (
                <>
                  <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
                    {lastWordsTogether(view.disclosure.line)}
                  </Text>
                  <PressableScale
                    onPress={() => openSettingsPage("ai-data")}
                    haptic="select"
                    pressScale="pressSmall"
                    accessibilityRole="link"
                    accessibilityLabel={view.disclosure.link}
                    accessibilityHint={view.disclosure.hint}
                    style={styles.link}
                  >
                    <Text variant="footnote" style={{ color: colors.text.link }}>
                      {view.disclosure.link}
                    </Text>
                  </PressableScale>
                </>
              ) : null}
            </View>
          )}
          <DreamsGroup name={name} />
          {rebuild ? <RebuildGroup source={rebuild} name={name} /> : null}
        </Skeleton>
        {children}
      </SettingsPage>
      <Toast message={toast} onDone={() => setToast(null)} bottom={insets.bottom + 12} />
    </View>
  );
}

/**
 * Rebuild Mepedia: one row that asks for the pages to be written again, after a sheet that says what it does, how long it takes and
 * what it costs. What became of the ask is said under the row, as the switches' own are.
 */
/** How often the page asks how a rebuild is going while it is shown. */
const REFRESH_MS = 30_000;

function RebuildGroup({ source, name }: { source: RebuildSource; name: string }) {
  const state = useSyncExternalStore(source.subscribe, source.getState, source.getState);
  const available = useSyncExternalStore(source.subscribe, source.available, source.available);
  const [asking, setAsking] = useState(false);
  // a press while pages are being written: answered in a line, and nothing is asked
  const [again, setAgain] = useState(false);
  const view = useMemo(() => rebuildView(state, name, again), [state, name, again, i18n.locale]);
  useEffect(() => {
    setAgain(false);
  }, [state]);
  // what became of the ask is let go with the page
  useEffect(() => () => source.settle(), [source]);
  // how far the rebuild has got is asked for on opening the page, and again while one goes on
  useEffect(() => {
    source.refresh();
  }, [source]);
  const going = rebuilding(state);
  useEffect(() => {
    if (!going) return;
    const timer = setInterval(() => source.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [source, going]);
  // spoken once, as it lands
  const spoken = useRef(view.said?.words);
  useEffect(() => {
    if (view.said !== undefined && view.said.words !== spoken.current) announce(view.said.words, { assertive: view.said.failed, shownIn: "live-region" });
    spoken.current = view.said?.words;
  }, [view.said]);
  // a connection whose Sylo does not take the ask shows no row: a tap could only end in a message nobody can act on
  if (!available) return null;
  return (
    <>
      <Group>
        <Row
          title={view.row.title}
          line={view.row.line}
          busy={view.row.busy}
          onPress={() => {
            if (rebuilding(state)) {
              const words = rebuildView(state, name, true).said?.words;
              setAgain(true);
              if (words !== undefined) {
                // spoken here, every press; the effect below speaks only what changes on its own
                spoken.current = words;
                announce(words, { shownIn: "live-region" });
              }
              return;
            }
            setAsking(true);
          }}
          accessibilityHint={view.row.hint}
        />
      </Group>
      {view.said ? <Said {...view.said} /> : null}
      {asking ? (
        <Dialog title={view.sheet.title} onClose={() => setAsking(false)}>
          <Text variant="body" color="secondary">
            {view.sheet.what}
          </Text>
          <Text variant="body" color="secondary">
            {view.sheet.time}
          </Text>
          <Text variant="body" color="secondary">
            {view.sheet.cost}
          </Text>
          <View style={styles.sheetActions}>
            <Button
              label={view.sheet.confirm}
              haptic="select"
              onPress={() => {
                setAsking(false);
                source.start();
              }}
            />
            <DeclineButton label={view.sheet.decline} onPress={() => setAsking(false)} />
          </View>
        </Dialog>
      ) : null}
    </>
  );
}

/** What became of the last change that wasn't made, or why one on its way waits: under the controls it was asked from. */
function Said({ words, failed }: { words: string; failed: boolean }) {
  return (
    <Text
      variant="footnote"
      color={failed ? "danger" : "secondary"}
      accessibilityLiveRegion="polite"
      aria-live="polite"
      lineBreakStrategyIOS="push-out"
      style={styles.said}
    >
      {lastWordsTogether(words)}
    </Text>
  );
}

/**
 * The topics left out, added and removed in the person's words. Add lives in the field's end (a 56 pt field beside a 50 pt pill never
 * lined up), and the field takes the card's concentric corner.
 */
function LeaveOut({
  leaveOut,
  draft,
  onDraft,
  onAdd,
  onRemove,
  focus = false,
}: {
  leaveOut: NonNullable<KeepingView["leaveOut"]>;
  draft: string;
  onDraft: (text: string) => void;
  onAdd: () => void;
  onRemove: (topic: string) => void;
  focus?: boolean;
}) {
  const { colors } = useTheme();
  const { add, topics } = leaveOut;
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  // dev `?focus=1`: the field takes focus a beat after layout (the keyboard-up state)
  useEffect(() => {
    if (!focus) return;
    const t = setTimeout(() => field.current?.focus(), 1200);
    return () => clearTimeout(t);
  }, [focus]);
  const off = add.disabled || add.busy;
  return (
    <View style={styles.leaveOut}>
      <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(leaveOut.lede)}
      </Text>
      {topics.length ? (
        <View style={styles.chips} role="list">
          {topics.map((each) => (
            <PressableScale
              key={each.topic}
              onPress={each.disabled ? undefined : () => onRemove(each.topic)}
              disabled={each.disabled}
              haptic="select"
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={each.label}
              accessibilityHint={each.hint}
              accessibilityState={{ disabled: each.disabled, busy: each.busy }}
              aria-busy={each.busy}
              hitSlop={CHIP_SLOP}
              style={[styles.chip, { backgroundColor: colors.bg.sunken }]}
            >
              <Text variant="subheadline" style={[styles.chipText, { color: each.disabled ? colors.text.secondary : colors.text.primary }]}>
                {each.topic}
              </Text>
              {each.busy ? (
                // on its way: a spinner where the mark was, in the mark's own room, so the chip keeps its width and no chip moves.
                // The chip's label says "Removing…".
                <View style={styles.going}>
                  <ActivityIndicator size="small" color={colors.text.secondary} style={styles.spinner} />
                </View>
              ) : (
                <SymbolView
                  name={{ ios: "xmark", android: "close", web: "close" }}
                  size={11}
                  weight="semibold"
                  tintColor={each.disabled ? colors.text.disabled : colors.text.tertiary}
                />
              )}
            </PressableScale>
          ))}
        </View>
      ) : null}
      {leaveOut.full ? (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" aria-live="polite">
          {leaveOut.full}
        </Text>
      ) : (
        <Field
          ref={field}
          value={draft}
          onChangeText={onDraft}
          editable={!off}
          placeholder={add.placeholder}
          returnKeyType="done"
          autoCapitalize="none"
          onSubmitEditing={onAdd}
          accessibilityLabel={add.label}
          accessibilityHint={add.helper}
          accessibilityState={{ disabled: off, busy: add.busy }}
          helper={add.helper}
          error={add.problem ?? null}
          corner={concentric("card", PAD)}
          trailing={
            // dimmed, never disabled, while there is nothing to add (don't disable to signal invalid input)
            <PressableScale
              onPress={off ? undefined : onAdd}
              disabled={off}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={add.add}
              accessibilityHint={t`Leaves this topic out from now on`}
              accessibilityState={{ disabled: off || !add.ready, busy: add.busy }}
              aria-busy={add.busy}
              hitSlop={ADD_SLOP}
              style={styles.add}
            >
              <Text variant="headline" style={{ color: add.ready && !off ? colors.accent.text : colors.text.disabled }}>
                {add.add}
              </Text>
            </PressableScale>
          }
        />
      )}
      {leaveOut.said ? <Said {...leaveOut.said} /> : null}
    </View>
  );
}

/** The page while the setting is on its way: the two switches and the list's card, where they will be. */
function KeepingBones({ under = false }: { under?: boolean }) {
  return (
    <View style={[styles.bones, under && styles.under]}>
      <View style={styles.bone}>
        <SkeletonText variant="body" lines={1} widths={["52%"]} />
        <SkeletonText variant="footnote" lines={2} widths={["100%", "64%"]} />
      </View>
      <View style={styles.bone}>
        <SkeletonText variant="body" lines={1} widths={["46%"]} />
        <SkeletonText variant="footnote" lines={2} widths={["100%", "58%"]} />
      </View>
      <SkeletonBlock width={88} height={12} style={styles.boneTitle} />
      <View style={styles.bone}>
        <SkeletonText variant="subheadline" lines={2} widths={["100%", "72%"]} />
        <SkeletonBlock width={"100%"} height={48} />
      </View>
    </View>
  );
}

/** The card's inset (its field takes the concentric corner); Add's slop reaches the field's height. */
const PAD = 16;
const ADD_SLOP = { top: 6, bottom: 6, left: 8, right: 16 };
/** A chip is 34 pt: 5 above and below make 44, and 4 at each side meet in the 8 pt gap between two chips, never overlap. */
const CHIP_SLOP = { top: 5, bottom: 5, left: 4, right: 4 };

const styles = StyleSheet.create({
  fill: { flex: 1 },
  notice: { marginTop: BLOCK_AIR, padding: PAD, gap: 12, borderRadius: radius.card, borderCurve: "continuous" },
  // right under the setting's name, which keeps the gap of its own
  under: { marginTop: 0 },
  again: { alignSelf: "flex-start" },
  said: { marginTop: 8, marginHorizontal: 16 },
  sheetActions: { gap: 10, marginTop: 4 },
  leaveOut: { padding: PAD, gap: 12 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    flexDirection: "row",
    gap: 6,
    minHeight: 34,
    maxWidth: "100%",
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: radius.full,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
  chipText: { flexShrink: 1 },
  // the mark's 11 pt, with the system's 20 pt spinner drawn at that size inside it
  going: { width: 11, height: 11, alignItems: "center", justifyContent: "center" },
  spinner: { transform: [{ scale: 0.55 }] },
  add: { minHeight: 44, justifyContent: "center", paddingStart: 4 },
  print: { marginTop: 24, marginHorizontal: 16, gap: 6 },
  link: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
  bones: { marginTop: 24, gap: 20, paddingHorizontal: 16 },
  bone: { gap: 6 },
  boneTitle: { marginTop: 12 },
});
