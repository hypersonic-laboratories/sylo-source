/**
 * The cards of the guided start in the conversation (client protocol, rules 291 to 295): `Connect("email")`, `Import()` and, in the lab, `PlaceAsk()`. Drawn in
 * the app's own words, never the block's (./view). Connect stands on the marker alone (./live): `asked` shows the taps, `connected`, `checked` and
 * `skipped` the outcome, and with no marker the primary tap stands alone. Import stands on the paste in the thread after it (./facts-stage): the taps
 * before a paste, "Bringing in your facts" while the import goes, and the outcome only once it ended; never back from what it showed last.
 *
 *   ┌──────────────────────────────┐        ┌──────────────────────────────────┐
 *   │ ✉ Connect your email         │        │ ↓ Bring in your facts            │
 *   │ [      Connect email       ]  │        │ (ChatGPT) Claude  Gemini  …      │
 *   │ Not now                      │        │ [ Copy prompt ] [ Open ChatGPT ] │
 *   └──────────────────────────────┘        │ Then paste its reply here.       │
 *     connected: ✓ Email connected          │             Not now              │
 *                you@example.com            └──────────────────────────────────┘
 *
 * The address an account is connected as is read here from the connect core; how many facts an import brought in is said only once your Sylo
 * has counted them, else the card says "your facts" and offers Mepedia.
 */

import { t } from "@lingui/core/macro";
import { connectName } from "@sylo/protocol/client/ui";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import { type CopyPhase, copyLabel } from "@/core/platform/copy-feedback";
import { radius, useTheme } from "@/design";
import { AssistantLogo } from "@/features/mepedia/AssistantLogo";
import { installedAssistantApps, preferredAssistantApp } from "@/features/mepedia/assistant-apps";
import type { ImportFrom } from "@/features/mepedia/assistants";
import { lookOf } from "@/features/onboarding/connect/look";
import { ProviderPlate } from "@/features/onboarding/connect/ProviderRow";
import { ConnectWatch, permissionsIntent, useConnectorsSource, useConnectorsState } from "@/features/onboarding/connect/use-connectors";
import { mailAccount } from "@/features/onboarding/guide/tasks";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, Field, PressableScale, Text } from "@/ui";
import { ONE_LINE } from "../../../ui/oneLine";
import { useFontScale } from "../../../ui/useFontScale";
import { isPlaceText, typedPlace } from "../../routines/place-text";
import { Decline, Pair, usePairHeight } from "../cards/parts";
import { ACT_MAX } from "../cards/size";
import { Arrive, UiPanel } from "../ui/parts";
import { chosenAssistant, EMAIL_PROVIDER, OTHER_ASSISTANTS, pickAssistant } from "./actions";
import { act } from "./device";
import { useFactsStage } from "./use-facts-stage";
import { useOnboarding } from "./use-onboarding";
import {
  allowAppView,
  assistantRowLabel,
  connectAppView,
  connectView,
  copiedLabel,
  copyPromptLabel,
  emailHead,
  importHint,
  importView,
  mailboxOf,
  notNowLabel,
  openAssistantLabel,
  placeLookingLine,
  placeView,
} from "./view";

const DOWNLOAD = { ios: "arrow.down.circle", android: "download", web: "download" } as const satisfies SymbolViewProps["name"];
const LINK = { ios: "link", android: "link", web: "link" } as const satisfies SymbolViewProps["name"];
const PIN = { ios: "mappin.and.ellipse", android: "location_on", web: "location_on" } as const satisfies SymbolViewProps["name"];
const CHECK = { ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" } as const satisfies SymbolViewProps["name"];
const WARN = { ios: "exclamationmark.circle.fill", android: "error", web: "error" } as const satisfies SymbolViewProps["name"];

function Disc({ name }: { name: SymbolViewProps["name"] }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.disc, { backgroundColor: colors.bg.sunken }]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <SymbolView name={name} size={16} weight="medium" tintColor={colors.text.secondary} />
    </View>
  );
}

/** A guided-start card's head: its glyph, bare and quiet as the outcome's check is, beside the line (a disc weighed more than the line needs). */
function Head({ icon, line }: { icon: SymbolViewProps["name"]; line: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.head}>
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <SymbolView name={icon} size={20} weight="medium" tintColor={colors.text.secondary} />
      </View>
      <Text variant="headline" style={styles.flex} accessibilityRole="header">
        {line}
      </Text>
    </View>
  );
}

/**
 * A card answered in front of the person becomes its outcome in place: the outcome fades in where the card stood (the block's own arrival, 150 ms
 * and 4 pt; none under Reduce Motion), so "Email connected" doesn't replace the taps in one frame. A card drawn already answered (history, a sync)
 * sits still. The import's wheel and its outcome are one shape that swaps in place (`Progress`), so they share a key and never fade between them.
 */
function Phase({ phase, children }: { phase: string; children: React.ReactNode }) {
  const [first] = useState(phase);
  const key = phase === "taps" ? "taps" : "after";
  return (
    <Arrive key={key} animate={key !== (first === "taps" ? "taps" : "after")}>
      {children}
    </Arrive>
  );
}

const skipHint = () => t`Skips this step. You can do it later`;

/** Why the last "Not now" did not go through, until the next tap. */
function Retry({ line }: { line: string | undefined }) {
  return line ? (
    <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" style={styles.retry}>
      {line}
    </Text>
  ) : null;
}

/** The quiet line, with the small wheel, while the phone looks for where the person is. */
function Looking({ line }: { line: string | undefined }) {
  const { colors } = useTheme();
  return line ? (
    <View style={styles.looking} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={colors.text.secondary} />
      <Text variant="footnote" color="secondary">
        {line}
      </Text>
    </View>
  ) : null;
}

function Outcome({ line, detail, icon = CHECK, children }: { line: string; detail?: string; icon?: SymbolViewProps["name"]; children?: React.ReactNode }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <UiPanel accessible accessibilityLabel={detail ? t`${line}, ${detail}` : line} style={styles.outcome}>
      <View style={styles.head}>
        <SymbolView name={icon} size={20} tintColor={colors.text.secondary} />
        <View style={styles.flex}>
          <Text variant="headline">{line}</Text>
          {detail ? (
            <Text variant="footnote" color="secondary" selectable>
              {detail}
            </Text>
          ) : null}
        </View>
      </View>
      {children}
    </UiPanel>
  );
}

/** An account's address, or "Connected" in its place for one a browser is told of, which has none. */
function heldless(account: { readonly label: string; readonly held?: true } | undefined): string | undefined {
  return account === undefined ? undefined : account.held === true ? t`Connected` : account.label;
}

/** The address of the mailbox this device holds (the newest working one, Gmail's or any other mailbox's): read from the connect core, never from the block. */
function ConnectedEmail({ line }: { line: string }) {
  const account = mailAccount(useConnectorsState(useConnectorsSource()));
  // a browser is told no address
  const address = account?.held === true ? undefined : account?.label;
  return <Outcome line={line} detail={address} />;
}

export function UiConnect() {
  useLanguageUpdates();
  const { marker, answers } = useOnboarding();
  const mailbox = mailboxOf(useConnectorsState(useConnectorsSource()));
  const view = connectView({ marker, answer: answers.byStep.email, failed: answers.failed.email === true, mailbox });
  return <Phase phase={view.phase}>{view.phase === "outcome" ? <ConnectOutcome view={view} /> : <ConnectTaps view={view} />}</Phase>;
}

function ConnectOutcome({ view }: { view: Extract<ReturnType<typeof connectView>, { phase: "outcome" }> }) {
  return view.address ? <ConnectedEmail line={view.line} /> : <Outcome line={view.line} detail={view.detail} />;
}

function ConnectTaps({ view }: { view: Extract<ReturnType<typeof connectView>, { phase: "taps" }> }) {
  const head = emailHead(useConnectorsState(useConnectorsSource()).providers, EMAIL_PROVIDER);
  return (
    <UiPanel style={styles.card} accessibilityState={{ disabled: !view.live }}>
      {/* the sheet Connect opens is all of Settings there is over Chat: this card keeps its connection watched, so it starts on a phone */}
      <ConnectWatch />
      {/* the mailboxes Connect can open, each by its own mark, and what they cover or their names (emailHead) */}
      <View style={styles.head}>
        <View style={styles.marks}>
          {head.marks.map((provider) => (
            <ProviderPlate key={provider} provider={provider} size={32} />
          ))}
        </View>
        <View style={styles.flex}>
          <Text variant="headline" accessibilityRole="header">
            {view.line}
          </Text>
          <Text variant="footnote" color="secondary">
            {head.covers}
          </Text>
        </View>
      </View>
      {/* the act and a small "Not now" beside it on one line (parts' Actions): the card is one short line of answers */}
      <Retry line={view.retry} />
      <Pair>
        <View style={styles.flex}>
          <Button size="card" label={view.connect.label} onPress={act.connect} disabled={!view.live} />
        </View>
        {view.notNow === "none" ? null : (
          <Decline label={notNowLabel()} onPress={() => act.notNow("email")} disabled={view.notNow !== "ready"} hint={skipHint()} />
        )}
      </Pair>
    </UiPanel>
  );
}

/**
 * The card for `Connect("<app id>")` (client protocol, rule 291, from 1.191): the app's mark and name, what it covers, and one tap that opens the
 * connect sheet for it, as Settings → Connectors does. Drawn from what this device holds of the app alone, so it shows the outcome once the app is
 * connected, on any device, and a lapsed one is connected again. It has no Not now: there is no step to skip.
 */
export function UiConnectApp({ provider }: { provider: string }) {
  useLanguageUpdates();
  const state = useConnectorsState(useConnectorsSource());
  const listed = state.providers.find((each) => each.id === provider);
  // an id this build does not list or know draws no name of the block's: only the app's own table names an app
  const known = listed !== undefined || lookOf(provider).covers !== "";
  const name = known ? (listed?.name ?? connectName(provider)) : undefined;
  const mine = state.accounts.filter((account) => account.provider === provider);
  const view = connectAppView({
    name,
    covers: lookOf(provider, name, listed?.backend).covers,
    connected: heldless(mine.find((account) => !account.lapsed)),
    lapsed: mine.find((account) => account.lapsed)?.id,
  });
  if (view.phase === "outcome")
    return (
      <Phase phase={view.phase}>
        <Outcome line={view.line} detail={view.detail} />
      </Phase>
    );
  return (
    <Phase phase={view.phase}>
      <UiPanel style={styles.card} accessibilityLabel={view.covers === "" ? view.line : t`${{ line: view.line }}. ${{ covers: view.covers }}`}>
        <ConnectWatch />
        <View style={styles.head}>
          {name === undefined ? <Disc name={LINK} /> : <ProviderPlate provider={provider} name={name} size={32} />}
          <View style={styles.flex}>
            <Text variant="headline" accessibilityRole="header">
              {view.line}
            </Text>
            {view.covers === "" ? null : (
              <Text variant="footnote" color="secondary">
                {view.covers}
              </Text>
            )}
          </View>
        </View>
        <Button size="card" label={view.connect.label} onPress={() => act.connectApp(provider, listed !== undefined, view.again)} />
      </UiPanel>
    </Phase>
  );
}

/**
 * The card that turns a connected app's level on (`Connect("allow-<app>-<level>")`, rule 291): a tap to that app's Permissions, where the switch, its
 * passkey check and its result are the panel's own. With no live account of the app, or an app this build doesn't list, it is the app's Connect card.
 */
export function UiAllowApp({ provider, level }: { provider: string; level: "draft" | "act" }) {
  useLanguageUpdates();
  const { companion } = useOnboarding();
  const state = useConnectorsState(useConnectorsSource());
  const listed = state.providers.find((each) => each.id === provider);
  const live = state.accounts.filter((account) => account.provider === provider && !account.lapsed);
  if (listed === undefined || live.length === 0) return <UiConnectApp provider={provider} />;
  const view = allowAppView({ name: listed.name, level, mail: listed.mail, accounts: live, companion });
  if (view.phase === "outcome")
    return (
      <Phase phase={view.phase}>
        <Outcome line={view.line} detail={view.detail} />
      </Phase>
    );
  const open = () => {
    // one account opens on its own panel; several open the app's, each with its switch
    permissionsIntent.set(provider, live.length === 1 && live[0] !== undefined ? { account: live[0].id } : {});
    openSettingsPage("connector-permissions");
  };
  return (
    <Phase phase={view.phase}>
      <UiPanel style={styles.card} accessibilityLabel={t`${{ line: view.line }}. ${{ covers: view.covers }}`}>
        <ConnectWatch />
        <View style={styles.head}>
          <ProviderPlate provider={provider} name={listed.name} size={32} />
          <View style={styles.flex}>
            <Text variant="headline" accessibilityRole="header">
              {view.line}
            </Text>
            <Text variant="footnote" color="secondary">
              {view.covers}
            </Text>
          </View>
        </View>
        {view.open ? <Button size="card" label={view.open.label} onPress={open} /> : null}
      </UiPanel>
    </Phase>
  );
}

export function UiImport({ cardId }: { cardId?: string }) {
  useLanguageUpdates();
  const { marker, answers } = useOnboarding();
  // the stage comes from the thread, there on the first draw, and only moves on: done once the import ended, never on the marker alone
  const shown = useFactsStage(cardId, marker);
  const view = importView({ marker, stage: shown.stage, answer: answers.byStep.import, brought: shown.brought, failed: answers.failed.import === true });
  const [copyPhase, setCopyPhase] = useState<CopyPhase>("idle");
  const [app, setApp] = useState(preferredAssistantApp([]));
  // the assistant picked from the row: what the two taps and the line under them are for; none picked is the installed app
  const [picked, setPicked] = useState<ImportFrom | undefined>(undefined);
  useEffect(() => {
    let current = true;
    void installedAssistantApps().then((installed) => {
      if (current) setApp(preferredAssistantApp(installed));
    });
    return () => {
      current = false;
    };
  }, []);
  if (view.phase === "progress")
    return (
      <Phase phase={view.phase}>
        <Progress line={view.line} detail={view.detail} />
      </Phase>
    );
  if (view.phase === "outcome") {
    return (
      <Phase phase={view.phase}>
        <Outcome line={view.line} detail={view.detail} icon={view.failed ? WARN : CHECK}>
          {view.seeInMepedia ? (
            <Button variant="secondary" size="card" label={t`See in Mepedia`} onPress={act.seeInMepedia} style={styles.again} block={false} />
          ) : null}
        </Outcome>
      </Phase>
    );
  }
  const chosen = chosenAssistant(picked, app);
  return (
    <Phase phase={view.phase}>
      <UiPanel style={styles.card} accessibilityState={{ disabled: !view.live }}>
        <Head icon={DOWNLOAD} line={view.line} />
        {/* which app first, as one row: the two steps under it are for the one chosen (none picked: the installed app, with the prompt every one answers) */}
        <Assistants
          live={view.live}
          chosen={chosen}
          onPick={(from) => {
            const next = pickAssistant(picked, app, from);
            if (next === picked) return;
            setPicked(next);
            setCopyPhase("idle");
          }}
        />
        <View style={styles.steps}>
          <Steps
            copy={copyPhase === "copied" ? copiedLabel() : copyLabel(copyPhase, copyPromptLabel())}
            open={openAssistantLabel(chosen)}
            live={view.live}
            onCopy={() => {
              // "Copied" only once it was: a browser that refuses the clipboard says Tap to copy, and the next tap writes again
              void act.copyPrompt(picked).then(
                (landed) => setCopyPhase(landed ? "copied" : "refused"),
                () => setCopyPhase("refused"),
              );
            }}
            onOpen={() => void act.openAssistant(picked)}
          />
          <Text variant="footnote" color="secondary">
            {picked === undefined ? view.hint : importHint(picked)}
          </Text>
        </View>
        {view.notNow === "none" ? null : (
          <>
            <Retry line={view.retry} />
            <Pair alone>
              <Decline label={notNowLabel()} onPress={() => act.notNow("import")} disabled={view.notNow !== "ready"} hint={skipHint()} />
            </Pair>
          </>
        )}
      </UiPanel>
    </Phase>
  );
}

const NO_STORE = (): (() => void) => () => undefined;

/** The place your connection suggests, as the routines listing holds it, to start the typed field from; the person's own words are not offered back. */
function useNetworkPlace(): string | undefined {
  const chat = useSession((s) => s.chat);
  return useSyncExternalStore(
    chat?.subscribe ?? NO_STORE,
    () => chat?.getSnapshot().routines?.routines.find((each) => each.place?.by === "network")?.place?.text,
    () => undefined,
  );
}

/** Where the person is based (change `opening_place`): Enable location on a phone, Type it in anywhere, Not now. Either way what is sent is words, a `place_set`. */
export function UiPlaceAsk() {
  useLanguageUpdates();
  const { marker, answers, companion, placeStage } = useOnboarding();
  const guess = useNetworkPlace();
  const view = placeView({
    marker,
    answer: answers.byStep.place,
    locatable: Platform.OS === "ios" || Platform.OS === "android",
    companion,
    failed: answers.failed.place === true,
  });
  if (view.phase === "outcome")
    return (
      <Phase phase={view.phase}>
        <Outcome line={view.line} />
      </Phase>
    );
  const busy = placeStage.stage === "looking" || placeStage.stage === "sending";
  const live = view.live && !busy;
  const field = placeStage.stage === "typing" || (placeStage.stage === "sending" && placeStage.typed);
  return (
    <Phase phase={view.phase}>
      <UiPanel style={styles.card} accessibilityState={{ disabled: !live }}>
        <Head icon={PIN} line={view.line} />
        {field ? (
          <PlaceField
            note={placeStage.stage === "typing" ? placeStage.note : undefined}
            start={placeStage.stage === "typing" ? (placeStage.prefill ?? guess ?? "") : ""}
            live={live}
          />
        ) : null}
        <Retry line={view.retry} />
        <Looking line={placeLookingLine(placeStage.stage)} />
        {field || view.typeIt === null ? null : (
          <View style={styles.buttons}>
            {view.enable ? (
              <Button size="card" label={view.enable.label} onPress={() => void act.locatePlace()} disabled={!live} style={styles.half} block={false} />
            ) : null}
            <Button
              size="card"
              {...(view.enable ? { variant: "secondary" as const } : {})}
              label={view.typeIt.label}
              onPress={() => act.typePlace(guess)}
              disabled={!live}
              style={styles.half}
              block={false}
            />
          </View>
        )}
        {view.notNow === "none" ? null : (
          <Pair alone>
            <Decline label={notNowLabel()} onPress={() => act.notNow("place")} disabled={view.notNow !== "ready" || busy} hint={skipHint()} />
          </Pair>
        )}
      </UiPanel>
    </Phase>
  );
}

/** The typed place and its Save; mounted when the holder opens the field, so `start` is read once and a later mount starts from the holder's words again. */
function PlaceField({ note, start, live }: { note: string | undefined; start: string; live: boolean }) {
  const [text, setText] = useState(start);
  const typed = typedPlace(text);
  const save = () => {
    if (typed !== undefined && isPlaceText(typed)) act.setPlace(typed);
  };
  return (
    <View style={styles.card}>
      {note === undefined ? null : (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite">
          {note}
        </Text>
      )}
      <Field
        value={text}
        onChangeText={setText}
        placeholder={t`City, region, country`}
        maxLength={80}
        autoFocus
        accessibilityLabel={t`Where you are based`}
        returnKeyType="done"
        onSubmitEditing={save}
        editable={live}
      />
      <Button size="card" label={t`Save`} onPress={save} disabled={!live || typed === undefined || !isPlaceText(typed)} />
    </View>
  );
}

/**
 * The import going, after the paste: a turning wheel where the outcome's check will be, and no tap. Following it in Tasks is your Sylo's message's,
 * just under the card, so the card offers no second way there. Said to a screen reader as it changes.
 */
function Progress({ line, detail }: { line: string; detail: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <UiPanel accessible accessibilityLabel={t`${line}, ${detail}`} accessibilityLiveRegion="polite" style={styles.outcome}>
      <View style={styles.head}>
        <View style={styles.glyph}>
          <ActivityIndicator size="small" color={colors.text.secondary} />
        </View>
        <View style={styles.flex}>
          <Text variant="headline">{line}</Text>
          <Text variant="footnote" color="secondary">
            {detail}
          </Text>
        </View>
      </View>
    </UiPanel>
  );
}

/**
 * The card's two steps as one row of equals: Copy prompt the act, Open the step after it, the same 44 pt face, round ends and label, sharing the
 * width. At large text sizes they stack, each the row's width; side by side, a label that wraps makes both as tall as the taller.
 */
function Steps({ copy, open, live, onCopy, onOpen }: { copy: string; open: string; live: boolean; onCopy: () => void; onOpen: () => void }) {
  const stacked = useFontScale() >= 1.3;
  const pair = usePairHeight(`${copy}|${open}`);
  const minHeight = stacked ? undefined : pair.h;
  return (
    <View style={stacked ? styles.stepsStacked : styles.stepsRow}>
      <View style={stacked ? null : styles.step} onLayout={stacked ? undefined : pair.onLayout}>
        <Button size="card" even label={copy} disabled={!live} onPress={onCopy} minHeight={minHeight} />
      </View>
      <View style={stacked ? null : styles.step} onLayout={stacked ? undefined : pair.onLayout}>
        <Button variant="secondary" size="card" even label={open} disabled={!live} onPress={onOpen} minHeight={minHeight} />
      </View>
    </View>
  );
}

/**
 * Whether a wrapping row's items all sat on its first line at the last layout, from each item's top. A row breaks its lines from each item's own width,
 * before any grows, so letting the items grow or not never moves one to another line: the answer does not flip back and forth.
 */
function useOneLine(count: number) {
  const tops = useRef<(number | undefined)[]>([]);
  const [one, setOne] = useState(true);
  const onLayout = (i: number) => (e: LayoutChangeEvent) => {
    tops.current[i] = e.nativeEvent.layout.y;
    const seen = tops.current.slice(0, count);
    if (seen.length < count || seen.some((y) => y === undefined)) return;
    const first = seen[0] as number;
    const all = seen.every((y) => Math.abs((y as number) - first) < 1);
    if (all !== one) setOne(all);
  };
  // the 2×2 never reads as one line, so a wider row (a resized window, a turned phone) tries the single row again
  const width = useRef<number | undefined>(undefined);
  const onRowLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (width.current !== undefined && w > width.current + 1) {
      tops.current = [];
      setOne(true);
    }
    width.current = w;
  };
  return { one, onLayout, onRowLayout };
}

/**
 * The assistants to bring facts in from, one chosen: a radio group of pills, the chosen one lit in the accent's wash with its rim, as the app's filter pills
 * are (search, Mepedia's kinds), so Copy prompt below stays the card's one filled shape. Each pill is drawn 36 high and pressed 44 high, and the row
 * fills one line when all four fit and otherwise sits two to a row, never cutting a name.
 */
function Assistants({ live, chosen, onPick }: { live: boolean; chosen: ImportFrom; onPick: (from: ImportFrom) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const line = useOneLine(OTHER_ASSISTANTS.length);
  return (
    <View style={styles.chips} onLayout={line.onRowLayout} accessibilityRole="radiogroup" accessibilityLabel={assistantRowLabel()}>
      {OTHER_ASSISTANTS.map((from, i) => {
        const on = from === chosen;
        return (
          <PressableScale
            key={from}
            onPress={live && !on ? () => onPick(from) : undefined}
            disabled={!live}
            haptic={on ? undefined : "select"}
            pressScale="pressSmall"
            accessibilityRole="radio"
            accessibilityLabel={from}
            accessibilityState={{ selected: on, checked: on, disabled: !live }}
            onLayout={line.onLayout(i)}
            containerStyle={[styles.chipTap, line.one ? styles.chipGrow : styles.chipHalf]}
            style={[
              styles.chip,
              {
                backgroundColor: on ? colors.accent.subtle : colors.bg.sunken,
                borderColor: on ? colors.accent.border : colors.border.subtle,
                boxShadow: on ? `inset 0 0 0 1px ${colors.accent.border}` : undefined,
                opacity: live ? 1 : 0.5,
              },
            ]}
          >
            {/* the app's own mark beside its name, so the one to open is found at a glance (decorative: the name is beside it) */}
            <AssistantLogo from={from} size={LOGO} />
            <Text variant="subheadline.strong" style={{ color: on ? colors.accent.text : colors.text.primary }} {...ONE_LINE}>
              {from}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

/** An assistant's mark in its pill (pt): a step under the 15 pt name, so the name stays what is read. */
const LOGO = 18;

const styles = StyleSheet.create({
  card: { gap: 12 },
  outcome: { gap: 10 },
  flex: { flex: 1, maxWidth: ACT_MAX },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  marks: { flexDirection: "row", alignItems: "center", gap: 6 },
  // the wheel takes the 20 pt the check takes, so the line does not move when the import ends
  glyph: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  disc: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  retry: { textAlign: "center" },
  looking: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  again: { alignSelf: "flex-start" },
  // the steps and the line under them read as one: closer to each other than to the row above or Not now below
  steps: { gap: 8 },
  stepsRow: { flexDirection: "row", gap: 8 },
  stepsStacked: { gap: 8 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  half: { flexGrow: 1 },
  step: { flex: 1, minWidth: 0 },
  // the four fill the card's width as one row (each grows from its name), and wrap a pill whole only when the text is large
  chips: { flexDirection: "row", flexWrap: "wrap", columnGap: 4, rowGap: 8 },
  // each pill is drawn 36 high and pressed 44 high: the reach is padding taken back by a margin, so the rows sit 8 apart and their reaches meet
  chipTap: { paddingVertical: 4, marginVertical: -4, maxWidth: "100%" },
  // the pills grow to fill the row while all four sit on it; once they can't, they sit two to a row (an even 2×2), so no pill is left alone on a line
  chipGrow: { flexGrow: 1 },
  chipHalf: { flexGrow: 1, flexBasis: "45%" },
  chip: {
    minHeight: 36,
    flexDirection: "row",
    gap: 6,
    paddingStart: 9,
    paddingEnd: 12,
    borderRadius: radius.full,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
});
