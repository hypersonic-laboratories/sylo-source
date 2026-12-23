/**
 * Computer use's shared pieces, drawn with Settings' own (features/settings/parts, Segmented): the status card, an app's icon, a setting's
 * row with its Allow · Ask · Deny, the rows for macOS's permissions, and the quiet line that says what the Mac answered.
 *
 * Every control sends one request and then shows what the Mac says (store.ts `ask`): a choice that would loosen shows as waiting until the
 * Mac's own confirmation is answered, and goes back by itself when the answer is no.
 */

import { t } from "@lingui/core/macro";
import { router, useLocalSearchParams, usePathname } from "expo-router";
import { SymbolView } from "expo-symbols";
import { Children, Fragment, isValidElement, type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Image, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import type { HandsPermissions, HandsState, OpClass, Pane, Verdict } from "@/core/desktop/hands-commands";
import { cssEase, duration, radius, setA11yOverride, useReducedMotion, useTheme } from "@/design";
import { CHROME_HERE, chromeSteps } from "@/features/chrome/here";
import { browserRowOf } from "@/features/chrome/model";
import { useChromeLink } from "@/features/chrome/use-chrome";
import { CHROME } from "@/features/chrome/words";
import { GlyphPlate } from "@/features/settings/Plate";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { type Glyph, STACK_AT, TextAction } from "@/features/settings/parts";
import { type Segment, Segmented } from "@/features/settings/Segmented";
import { useWellFill } from "@/features/settings/shell/dialog";
import { useLanguageUpdates } from "@/i18n/updates";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Button, lastWordsTogether, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { changeOf, choices, controlKey, draftFor, type FullKind, refusalNote, rowAction, shown, standing } from "./model";
import { type Notice, needsReopen } from "./notices";
import { ask, dismissNotice, hands, refreshHands, reopenSylo, say, useHands } from "./store";
import {
  APPS_ACCESS,
  BROWSER_ACCESS,
  enable,
  NOTICE,
  notKept,
  optionalTag,
  PERMISSION,
  POINTING,
  REOPEN,
  START_OVER,
  settingsAction,
  unconfirmed,
  verdictLine,
  verdictWord,
  waitingLine,
} from "./words";

/** Dev: `?rm=1` forces Reduce Motion for a headless look at these pages (as the app's shell does for its own routes). */
export function useDevReducedMotion() {
  const { rm } = useLocalSearchParams<{ rm?: string }>();
  useEffect(() => {
    if (__DEV__ && rm === "1") setA11yOverride({ reduceMotion: true });
  }, [rm]);
}

const APP_GLYPH: Glyph = { ios: "app", android: "apps", web: "apps" };
const FOLDER_GLYPH: Glyph = { ios: "folder", android: "folder", web: "folder" };
const HIDDEN = { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true } as const;

/** An app's own icon as the Mac gave it (an inline picture, never fetched), in the 40 pt slot a row's plate takes; a glyph where there is none. */
export function TargetIcon({ icon, kind = "app" }: { icon: string | undefined; kind?: "app" | "folder" }) {
  if (!icon) return <GlyphPlate icon={kind === "folder" ? FOLDER_GLYPH : APP_GLYPH} />;
  return (
    <View style={styles.iconSlot} {...HIDDEN}>
      <Image source={{ uri: icon }} style={styles.icon} resizeMode="contain" />
    </View>
  );
}

/** Words that arrive: a status that changed fades in (200 ms), so a grant in System Settings shows without a jump. */
const ARRIVE = {
  animationName: { from: { opacity: 0 }, to: { opacity: 1 } },
  animationDuration: duration.crossfade,
  animationTimingFunction: cssEase.out,
} as const;

/** What the Mac answered, beside the controls that asked (`at`, or any control under it): said once, quietly, to a screen reader too. */
export function Note({ at, inset = true }: { at: string; inset?: boolean }) {
  const note = useHands((s) => s.note);
  const mine = note && (note.at === at || note.at.startsWith(`${at}:`)) ? note : null;
  return (
    <View role="status" aria-live="polite" accessibilityLiveRegion="polite" style={mine ? [styles.note, inset && styles.noteInset] : null}>
      {mine ? (
        <Animated.View key={mine.text} style={ARRIVE}>
          <Text variant="footnote" color="secondary">
            {lastWordsTogether(mine.text)}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** After a request: what to say about its answer, if anything. */
export function sayAnswer(at: string, answer: { ok: true; saved?: boolean } | { ok: false; code: Parameters<typeof refusalNote>[0] } | null): void {
  if (!answer) return;
  if (answer.ok) say(at, answer.saved === false ? notKept() : undefined);
  else say(at, refusalNote(answer.code));
}

const DOT = 10;

/**
 * The status card: what this Mac is doing for your Sylo, in a word and a line, and the one thing to do about it.
 *
 *   ● On · Working in Mail
 *     Activity shows each step as it happens.
 */
export function StatusCard({
  tone,
  title,
  line,
  action,
}: {
  tone: "on" | "waiting" | "off";
  title: string;
  line: string;
  action?: { label: string; onPress: () => void; busy?: boolean; disabled?: boolean; quiet?: boolean; hint?: string };
}) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const fontScale = useFontScale();
  // the button goes under the words where they'd squeeze each other: a narrow window, or large text
  const stacked = width < 480 || fontScale >= STACK_AT;
  const dot = tone === "on" ? colors.status.successSolid : tone === "waiting" ? colors.status.warningSolid : colors.text.disabled;
  return (
    <View style={[styles.card, stacked && styles.cardStacked, { backgroundColor: colors.bg.surface }]}>
      <View style={styles.cardWords} accessible accessibilityLabel={`${title}. ${line}`}>
        <View style={styles.cardTitle}>
          <View style={[styles.dot, { backgroundColor: dot }]} />
          <Animated.View key={title} style={[styles.flex, ARRIVE]}>
            <Text variant="headline">{title}</Text>
          </Animated.View>
        </View>
        <Text variant="footnote" color="secondary" style={styles.cardLine}>
          {lastWordsTogether(line)}
        </Text>
      </View>
      {action ? (
        <Button
          label={action.label}
          onPress={action.onPress}
          variant={action.quiet ? "secondary" : "ink"}
          loading={action.busy}
          disabled={action.disabled}
          accessibilityHint={action.hint}
          block={stacked}
          style={stacked ? undefined : styles.cardButton}
        />
      ) : null}
    </View>
  );
}

/**
 * One kind of action in a folder, and its setting.
 *
 *   Make and change files             ( Allow | Ask | Deny )
 *   Asks you first
 */
export function PolicyRow({ kind, id, cls, title, actual }: { kind: "folder"; id: string; cls: OpClass; title: string; actual: Verdict }) {
  const { width } = useWindowDimensions();
  const fontScale = useFontScale();
  const busy = useHands((s) => s.busy);
  const draft = useHands((s) => s.draft);
  const key = controlKey(kind, id, cls);
  const { verdict, tentative } = shown(actual, draft, key);
  const options: Segment<Verdict>[] = choices(cls).map((v) => ({ value: v, label: verdictWord()[v] }));
  // the track goes under the words where a row can't hold both: a narrow window, or large text
  const stacked = width < 560 || fontScale >= STACK_AT;

  const segmentsId = `hands-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const choose = async (to: Verdict) => {
    const change = changeOf(kind, id, cls, to);
    if (!change || to === actual) return;
    sayAnswer(key, await ask(key, () => hands.setPolicy([change]), draftFor(key, actual, to)));
    // a choice that didn't hold: the keyboard's place goes back with the thumb, to the segment that is set
    if (Platform.OS !== "web" || !document.activeElement?.id.startsWith(`${segmentsId}-`)) return;
    const now = useHands.getState().state;
    const target = now?.folders.find((one) => one.folder === id);
    const set = target && cls in target ? (target as unknown as Record<string, Verdict>)[cls] : undefined;
    if (set) document.getElementById(`${segmentsId}-${set}`)?.focus();
  };

  return (
    <View style={[styles.row, stacked && styles.rowStacked]}>
      <View style={styles.rowWords}>
        <Text variant="body">{title}</Text>
        <View role="status" aria-live="polite" accessibilityLiveRegion="polite">
          <Text variant="footnote" color="secondary">
            {tentative ? waitingLine() : verdictLine(cls, verdict)}
          </Text>
        </View>
      </View>
      <Segmented
        id={segmentsId}
        label={title}
        options={options}
        value={verdict}
        onChange={(to) => void choose(to)}
        tentative={tentative}
        disabled={busy !== null}
      />
    </View>
  );
}

const PANE: Record<"accessibility" | "screenRecording" | "calendars" | "contacts", Pane> = {
  accessibility: "accessibility",
  screenRecording: "screenRecording",
  calendars: "calendars",
  contacts: "contacts",
};

/** A status word at a row's end that fades in when it changes; green with a check once allowed. */
function StatusWord({ text, ok, pill }: { text: string; ok: boolean; pill?: boolean }) {
  const { colors } = useTheme();
  return (
    <Animated.View key={text} style={[styles.status, ARRIVE, pill && ok ? [styles.statusPill, { backgroundColor: colors.status.successSubtle }] : null]}>
      {ok ? <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={14} weight="semibold" tintColor={colors.status.successText} /> : null}
      <Text variant="body" style={[styles.statusText, { color: ok ? colors.status.successText : colors.text.secondary }]}>
        {text}
      </Text>
    </Animated.View>
  );
}

/**
 * A permission row's one button: a real 44 pt pill with an edge in the secondary text colour (at least 3:1 against the row in light and dark,
 * which no border token reaches), so it reads as a button, not a link. A spinner takes the label's place while its answer is awaited.
 */
function RowButton({
  label,
  onPress,
  busy,
  disabled,
  accessibilityLabel,
  accessibilityHint,
}: {
  label: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  accessibilityLabel: string;
  accessibilityHint: string;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={disabled || busy ? undefined : onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      style={[styles.rowButton, { borderColor: disabled ? colors.border.subtle : colors.text.secondary }]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={colors.text.primary} />
      ) : (
        <Text variant="callout" style={{ color: disabled ? colors.text.disabled : colors.text.primary, fontWeight: "600" }}>
          {label}
        </Text>
      )}
    </PressableScale>
  );
}

/** Beside a row's title (Full Disk Access's Optional, Browser access's Recommended): nothing else here waits on it. */
function OptionalTag({ text = optionalTag() }: { text?: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.tag, { backgroundColor: colors.bg.canvas, borderColor: colors.text.tertiary }]}>
      <Text variant="footnote" color="secondary">
        {text}
      </Text>
    </View>
  );
}

/** Each permission's tile, in Settings' own plate. */
const FULL_GLYPH: Record<FullKind, Glyph> = {
  accessibility: { ios: "accessibility", android: "accessibility", web: "accessibility" },
  screenRecording: { ios: "record.circle", android: "visibility", web: "visibility" },
  fullDiskAccess: { ios: "internaldrive", android: "database", web: "database" },
};

/**
 * One permission as a card row: its tile, its name as System Settings says it, one line on what it lets your Sylo do, and one verb. Enable
 * opens that pane of System Settings with the guide over it (the Mac draws an arrow at Sylo's switch and takes it back by itself once the
 * switch is on); a row that is on shows Allowed. While the guide points, the row says so and offers it again.
 */
export function FullPermissionRow({ kind, state }: { kind: FullKind; state: Pick<HandsState, "permissions"> }) {
  useLanguageUpdates();
  const name = useAgentName();
  const busy = useHands((s) => s.busy);
  const asked = useHands((s) => s.asked.includes(kind));
  const at = `permission:${kind}`;
  const words = PERMISSION[kind];
  const action = rowAction(kind, state, asked);
  const word = standing(kind, state);

  // Enable: System Settings opens at the pane, and the guide with it. A pane opened is asked too: a grant made there, for Screen Recording
  // and Full Disk Access, waits for Sylo to reopen (ReopenRow).
  const turnOn = async () => {
    const answer = await ask(at, () => hands.openSettings(kind));
    if (answer?.ok) useHands.setState((s) => ({ asked: s.asked.includes(kind) ? s.asked : [...s.asked, kind] }));
    sayAnswer(at, answer);
  };

  // Start over: macOS forgets what it holds for Sylo here, so the next Enable is a fresh ask. For a switch that shows on in System Settings
  // while macOS still says no, which an entry left by another copy of Sylo does.
  const startOver = async () => {
    const answer = await ask(at, () => hands.resetPermission(kind));
    if (answer?.ok) useHands.setState((s) => ({ asked: s.asked.filter((one) => one !== kind) }));
    sayAnswer(at, answer);
    if (answer?.ok) say(at, START_OVER.done);
  };

  const pointing = asked && action !== "none";
  return (
    <View style={styles.full}>
      <GlyphPlate icon={FULL_GLYPH[kind]} />
      <View style={styles.fullWords}>
        <View style={styles.fullTitle}>
          <Text variant="body">{words.title}</Text>
          {kind === "fullDiskAccess" && action !== "none" ? <OptionalTag /> : null}
        </View>
        <Text variant="footnote" color="secondary">
          {lastWordsTogether(words.short(name))}
        </Text>
        {pointing ? (
          <Animated.View key="pointing" style={[styles.pointing, ARRIVE]}>
            <Text variant="footnote" color="secondary" style={styles.flex}>
              {lastWordsTogether(POINTING.line)}
            </Text>
            <TextAction label={POINTING.again} onPress={() => void turnOn()} disabled={busy !== null} />
            <TextAction label={START_OVER.action} onPress={() => void startOver()} disabled={busy !== null} hint={START_OVER.hint} />
          </Animated.View>
        ) : null}
      </View>
      {action === "none" ? (
        <StatusWord text={word.text} ok={word.ok} pill />
      ) : pointing ? null : (
        <View style={styles.fullEnd}>
          {word.text === unconfirmed() ? (
            <Text variant="footnote" color="tertiary">
              {word.text}
            </Text>
          ) : null}
          <RowButton
            label={enable()}
            busy={busy === at}
            disabled={busy !== null && busy !== at}
            accessibilityLabel={`${enable()}, ${words.title}, ${word.text}`}
            accessibilityHint={t`Opens System Settings`}
            onPress={() => void turnOn()}
          />
        </View>
      )}
    </View>
  );
}

/**
 * Browser access: Sylo in the person's own Chrome, drawn as a permission row so it is plain that browsing there goes through the Sylo
 * extension, not through control of the Chrome app. It is the first row (the easiest, with no macOS prompt, and the one that gets past sites
 * that block the cloud browser), tagged Recommended, and nothing waits on it. Add and Connect open its guide (Sylo in Chrome, the page or dialog
 * the person is in reach of): why it matters, the store, what Chrome does next, and the approval here. Done once the extension is paired.
 */
export function BrowserAccessRow() {
  useLanguageUpdates();
  const name = useAgentName();
  const link = useChromeLink();
  const pathname = usePathname();
  const row = browserRowOf(link.stage);
  const open = () => router.push(chromeSteps(pathname));
  const label = row === "connect" ? BROWSER_ACCESS.connect : BROWSER_ACCESS.add;
  return (
    <View style={styles.full}>
      <GlyphPlate icon={BROWSER_GLYPH} />
      <View style={styles.fullWords}>
        <View style={styles.fullTitle}>
          <Text variant="body">{BROWSER_ACCESS.title}</Text>
          {row === "done" ? null : <OptionalTag text={CHROME.recommended} />}
        </View>
        <Text variant="footnote" color="secondary">
          {lastWordsTogether(row === "connect" ? BROWSER_ACCESS.waiting(link.asks) : BROWSER_ACCESS.short(name))}
        </Text>
        {/* a Chrome of the account is connected on another computer: this one is still to set up, and the row says where the other is, quietly */}
        {row !== "done" && link.elsewhere !== undefined ? (
          <Text variant="footnote" color="tertiary" accessibilityLabel={CHROME.elsewhere(link.elsewhere.name)}>
            {lastWordsTogether(CHROME.elsewhere(link.elsewhere.name))}
          </Text>
        ) : null}
      </View>
      {row === "done" ? (
        <StatusWord text={link.stage === "connected" ? BROWSER_ACCESS.done.connected : BROWSER_ACCESS.done.added} ok pill />
      ) : (
        <View style={styles.fullEnd}>
          <RowButton
            label={label}
            accessibilityLabel={`${label}, ${BROWSER_ACCESS.title}`}
            accessibilityHint={t`Opens the steps to add Sylo to Chrome`}
            onPress={open}
          />
        </View>
      )}
    </View>
  );
}

const BROWSER_GLYPH: Glyph = { ios: "globe", android: "language", web: "language" };

/**
 * Apps: one verb that has macOS ask, in turn, whether Sylo may work in each of the common apps. The Mac says only that the questions were
 * shown, never what the person answered, so the row then says Asked and nothing more; pressing it again shows no question twice (macOS holds the
 * answers). Optional, like Full Disk Access: nothing waits on it.
 */
export function AppsAccessRow() {
  useLanguageUpdates();
  const name = useAgentName();
  const busy = useHands((s) => s.busy);
  const asked = useHands((s) => s.asked.includes("apps"));
  const at = "permission:apps";
  // The questions wait for the person on the Mac, one app after another. This row waits for them on its own, so the page's other buttons stay
  // theirs to press meanwhile (the shared `busy` would hold them all, as a request that answers at once does).
  const [waiting, setWaiting] = useState(false);
  const allow = async () => {
    if (waiting || busy !== null) return;
    setWaiting(true);
    try {
      const answer = await hands.requestPermission({ kind: "apps" });
      await refreshHands();
      // this copy of Sylo can't have macOS ask (`unavailable`): nothing was shown, so nothing is marked asked
      if (answer.ok) useHands.setState((s) => ({ asked: s.asked.includes("apps") ? s.asked : [...s.asked, "apps"] }));
      else if (answer.code !== "unavailable") sayAnswer(at, answer);
    } finally {
      setWaiting(false);
    }
  };
  return (
    <View style={styles.full}>
      <GlyphPlate icon={APPS_GLYPH} />
      <View style={styles.fullWords}>
        <View style={styles.fullTitle}>
          <Text variant="body">{APPS_ACCESS.title}</Text>
          {asked ? null : <OptionalTag />}
        </View>
        <Text variant="footnote" color="secondary">
          {lastWordsTogether(APPS_ACCESS.short(name))}
        </Text>
      </View>
      {asked ? (
        <StatusWord text={APPS_ACCESS.done} ok pill />
      ) : (
        <View style={styles.fullEnd}>
          <RowButton
            label={APPS_ACCESS.allow}
            busy={waiting}
            disabled={busy !== null}
            accessibilityLabel={`${APPS_ACCESS.allow}, ${APPS_ACCESS.title}`}
            accessibilityHint={t`macOS asks about each app in turn`}
            onPress={() => void allow()}
          />
        </View>
      )}
    </View>
  );
}

const APPS_GLYPH: Glyph = { ios: "square.grid.2x2", android: "apps", web: "apps" };

/** The permissions whose grant macOS applies only to a Sylo started after it. */
const AT_LAUNCH = ["screenRecording", "fullDiskAccess"] as const;

/** Which of those this page asked for (its prompt or its pane) while the status still says no: the grant may be waiting for Sylo to reopen. */
export function useNeedsReopen(permissions: HandsPermissions | undefined): readonly (typeof AT_LAUNCH)[number][] {
  const asked = useHands((s) => s.asked);
  return permissions ? AT_LAUNCH.filter((kind) => needsReopen(permissions[kind], asked.includes(kind))) : [];
}

/**
 * Under the rows, once a grant may be waiting: macOS applies it only to a Sylo started after it. Reopen asks the window to quit and
 * start again; where it can't, the person is told to.
 */
export function ReopenRow({ waiting }: { waiting: readonly (typeof AT_LAUNCH)[number][] }) {
  useLanguageUpdates();
  const busy = useHands((s) => s.busy);
  const reopen = async () => {
    if (!(await reopenSylo())) say("permission:reopen", REOPEN.quit);
  };
  return (
    <View style={styles.full}>
      <View style={styles.fullWords}>
        <Text variant="body">{REOPEN.title}</Text>
        <Text variant="footnote" color="secondary">
          {lastWordsTogether(REOPEN.line(waiting.map((kind) => PERMISSION[kind].title)))}
        </Text>
      </View>
      <RowButton
        label={REOPEN.action}
        disabled={busy !== null}
        accessibilityLabel={REOPEN.title}
        accessibilityHint={t`Sylo quits and opens again`}
        onPress={() => void reopen()}
      />
    </View>
  );
}

/** The rows' order on the page: the optional one last, as in the approved mock (FULL_KINDS keeps the order the checks run in). */
const ROW_ORDER: readonly FullKind[] = ["accessibility", "screenRecording", "fullDiskAccess"];

/**
 * Full permission's rows, the same in setup and in Settings: Browser access first (the easiest, and it comes before the macOS grants whose
 * reopening would take the person out of it), then Accessibility, Screen Recording, Full Disk Access (the optional one last), then Apps and
 * Reopen Sylo when a grant waits.
 */
export function usePermissionRows(state: HandsState): ReactNode[] {
  const waiting = useNeedsReopen(state.permissions);
  const rows: ReactNode[] = ROW_ORDER.map((kind) => <FullPermissionRow key={kind} kind={kind} state={state} />);
  if (CHROME_HERE) rows.unshift(<BrowserAccessRow key="browser" />);
  rows.push(<AppsAccessRow key="apps" />);
  if (waiting.length) rows.push(<ReopenRow key="reopen" waiting={waiting} />);
  return rows;
}

/** What a notice names, in a sentence: the permission's title. */
function missingTitle(notice: Notice): string {
  const missing = notice.missing;
  return missing.kind === "unknown" ? "" : PERMISSION[missing.kind].title;
}

/**
 * A permission found missing, told once: turned off in System Settings, or needed by a step your Sylo took on this Mac. It leaves when put
 * away or when the permission is back; the next one waiting shows after it.
 *
 *   ● Accessibility was turned off.                         [ Open Settings ]  ×
 */
export function PermissionNotice() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const { width } = useWindowDimensions();
  const fontScale = useFontScale();
  const notice = useHands((s) => s.notices[0]);
  const busy = useHands((s) => s.busy);
  if (!notice) return null;
  const title = missingTitle(notice);
  const Name = sentenceCase(name);
  const text = notice.missing.kind === "unknown" ? NOTICE.unknown(Name) : notice.how === "off" ? NOTICE.off(title) : NOTICE.needed(Name, title);
  const pane: Pane | undefined =
    notice.missing.kind === "unknown" ? undefined : notice.missing.kind === "fullDiskAccess" ? notice.missing.kind : PANE[notice.missing.kind];
  const open = async () => {
    if (!pane) return;
    const answer = await ask("notice", () => hands.openSettings(pane));
    sayAnswer("notice", answer);
    // a grant made there, for Screen Recording or Full Disk Access, waits for Sylo to reopen (ReopenRow), as it does from the row
    const kind = notice.missing.kind;
    if (answer?.ok && (kind === "screenRecording" || kind === "fullDiskAccess")) {
      useHands.setState((s) => ({ asked: s.asked.includes(kind) ? s.asked : [...s.asked, kind] }));
    }
  };
  const stacked = width < 480 || fontScale >= STACK_AT;
  return (
    <View role="alert" accessibilityRole="alert" style={[styles.card, styles.notice, stacked && styles.cardStacked, { backgroundColor: colors.bg.surface }]}>
      <View style={[styles.cardTitle, styles.flex]}>
        <View style={[styles.dot, { backgroundColor: colors.status.warningSolid }]} />
        <Animated.View key={text} style={[styles.flex, ARRIVE]}>
          <Text variant="body">{lastWordsTogether(text)}</Text>
        </Animated.View>
        {stacked ? <Dismiss /> : null}
      </View>
      <View style={styles.noticeActions}>
        {pane ? (
          <Button
            label={settingsAction()}
            variant="secondary"
            onPress={() => void open()}
            loading={busy === "notice"}
            disabled={busy !== null && busy !== "notice"}
            accessibilityHint={t`Opens System Settings`}
            block={stacked}
            style={stacked ? styles.flex : styles.cardButton}
          />
        ) : null}
        {stacked ? null : <Dismiss />}
      </View>
    </View>
  );
}

function Dismiss() {
  const { colors } = useTheme();
  return (
    <PressableScale onPress={dismissNotice} pressScale="pressSmall" accessibilityRole="button" accessibilityLabel={NOTICE.dismiss} style={styles.dismiss}>
      <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={14} weight="semibold" tintColor={colors.text.secondary} />
    </PressableScale>
  );
}

/**
 * A card of rows inside setup's dialog. Settings' Group draws its card in the page's surface, which a raised dialog already is, so here the
 * rows sit in a well (the dialog's own fill for wells and chips). `inset`: where the hairlines start.
 */
export function Well({ children, inset = 16 }: { children: ReactNode; inset?: number }) {
  const { colors } = useTheme();
  const fill = useWellFill();
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View style={[styles.well, { backgroundColor: fill }]}>
      {rows.map((row, i) => (
        <Fragment key={row.key ?? i}>
          {i > 0 ? <View style={[styles.hairline, { marginStart: inset, backgroundColor: colors.separator }]} /> : null}
          {row}
        </Fragment>
      ))}
    </View>
  );
}

/** Setup's progress: five short segments, the ones behind you and the one you're on filled. */
export function Progress({ at, of, label }: { at: number; of: number; label: string }) {
  const { colors } = useTheme();
  const well = useWellFill();
  const reduced = useReducedMotion();
  return (
    <View style={styles.progress} role="progressbar" aria-label={label} aria-valuemin={1} aria-valuemax={of} aria-valuenow={at} accessibilityLabel={label}>
      {Array.from({ length: of }, (_, i) => (
        <View key={i} style={[styles.progressSeg, { backgroundColor: well }]}>
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              styles.progressFill,
              { backgroundColor: colors.text.primary, opacity: i < at ? 1 : 0 },
              { transitionProperty: "opacity", transitionDuration: reduced ? 0 : duration.quick, transitionTimingFunction: cssEase.out },
            ]}
          />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  iconSlot: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  icon: { width: 36, height: 36 },
  note: { marginTop: 8 },
  noteInset: { marginHorizontal: 16 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    marginTop: BLOCK_AIR,
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderRadius: radius.card,
    borderCurve: "continuous",
  },
  cardStacked: { flexDirection: "column", alignItems: "stretch" },
  cardWords: { flex: 1, minWidth: 0, gap: 2 },
  cardTitle: { flexDirection: "row", alignItems: "center", gap: 10 },
  cardLine: { marginStart: DOT + 10 },
  cardButton: { minWidth: 112 },
  notice: { paddingVertical: 12 },
  noticeActions: { flexDirection: "row", alignItems: "center", gap: 4 },
  dismiss: { width: 36, height: 36, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
  // Settings' row (features/settings/parts): the same height, insets and gap, with a track at its end
  row: { flexDirection: "row", alignItems: "center", minHeight: 52, paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  rowStacked: { flexDirection: "column", alignItems: "flex-start", gap: 10 },
  rowWords: { flex: 1, minWidth: 0, gap: 2 },
  status: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  statusText: { flexShrink: 1, textAlign: "right" },
  // a permission's row: the words, and its one button (44 pt) or its Allowed, side by side while they fit, and the button under the words when not
  full: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 72,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  pointing: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, marginTop: 4 },
  fullWords: { flex: 1, minWidth: 200, gap: 2 },
  fullTitle: { flexDirection: "row", alignItems: "center", gap: 8 },
  fullEnd: { flexDirection: "row", alignItems: "center", gap: 10 },
  statusPill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16 },
  tag: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, borderWidth: 1 },
  rowButton: {
    minWidth: 104,
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: 22,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  well: { borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden" },
  hairline: { height: StyleSheet.hairlineWidth },
  progress: { flexDirection: "row", gap: 6 },
  progressSeg: { flex: 1, height: 4, borderRadius: 2, overflow: "hidden" },
  progressFill: { borderRadius: 2 },
});
