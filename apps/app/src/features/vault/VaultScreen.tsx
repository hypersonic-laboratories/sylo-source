/**
 * The Vault's two lists, each its own page in Settings: Wallet (your cards) and Logins (your saved logins). Your Sylo fills them in on
 * sites during an errand; the model never sees them, and each page says so first.
 *
 *   Logins                                       Wallet
 *   🔒 Filled from your Vault. …                 🔒 Filled from your Vault. …
 *   ⊕ Add a login                                [ the cards, as a wallet ]
 *   ┌ (T) torontohydro.com            › ┐        ⊕ Add a card
 *   │                                   │        Stop paying                 ( )
 *   │     y···@outlook.com              │
 *   └ Last used Sep 3 ──────────────────┘
 *   Sites your Sylo never signs in to    ›       one quiet row to its own page (NeverFill)
 *
 * - Cards look like cards (CardFace): tilt and glare follow your finger; the stack is a list of buttons.
 * - Stop paying: one switch under the cards stops your Sylo paying, on every device, until a phone turns it off (pay-stop.ts).
 * - Deleting happens on an item's page (a hold); the page you come back to shows "Deleted … · Undo".
 * - Empty: a short note, and the one way to add the first one. Seeded content sits still; Undo brings an item back with Appear while the
 *   rest make room (`settle`), or a fade under Reduce Motion.
 *
 * Dev: /settings/logins?state=empty|one · ?source=loading|offline|unavailable|update (a signed-in build's Vault as it can stand) · &slow=2|5|10
 * · &rm=1 (Reduce Motion) · &y=<offset>|end. Same on /settings/wallet.
 */
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useIsFocused, useLocalSearchParams } from "expo-router";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { windowNative } from "@/core/desktop/native-window";
import type { ImportProgress } from "@/core/vault/vault-core";
import { radius, useTheme } from "@/design";
import { cardName } from "@/features/chat/cards/requests/parts";
import { SearchField } from "@/features/library/parts";
import { CONTROL_AIR } from "@/features/settings/page-air";
import { pageList, SettingsPage, ToggleRow } from "@/features/settings/parts";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useListMotion } from "@/features/things/motion";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageFrame } from "@/nav/frame";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Clay, lastWordsTogether, PressableScale, Segmented, Text } from "@/ui";
import { Toast } from "@/ui/Toast";
import { useBiometryName } from "@/ui/useBiometryName";
import { CARD_RATIO, CardFace } from "./CardFace";
import { useCodesUnlock } from "./codes-unlock";
import { cardSummary } from "./format";
import { answerRepeatsNote, type ImportPlace, importNote } from "./import-where";
import { importProgressWords } from "./import-words";
import { ANIMATE_UP_TO, codesMatching, loginsMatching, rowEnters } from "./logins-search";
import { ActionRow, ClaimNote, CodeRow, CodesPrompt, LinkRow, LoginRow, ROW_TEXT, VaultGroup } from "./parts";
import { usePayStopControl } from "./pay-stop";
import { type ImportResult, useVault, type VaultSource } from "./store";
import type { VaultCardEntry, VaultLogin } from "./types";
import { CODES_LOCK, unlockLine } from "./useCode";

/** A card is never wider than this (on the web and iPad a 640 pt card would be a placemat). */
const CARD_MAX = 360;

/** About the height of a login row (its site, its account line and its padding): the list measures each row as it draws it. */
const LOGIN_ROW_ESTIMATE = 83;

/** Which list a page shows: Settings has the cards (Wallet) and the logins (Logins) as two tabs. */
export type VaultPart = "cards" | "logins";

/**
 * One list's content, for a page that brings its own title: the claim, the empty state, the list and its way to add one. Opening an item or
 * adding one goes to Settings' routes unless the page passes its own `onOpen` / `onAdd`. Put a `VaultUndoToast` over the page (outside its
 * scroll), so a delete can be undone where it's seen.
 */
export function VaultSection({ onOpen, onAdd }: { onOpen?: (id: string) => void; onAdd?: (kind: "card" | "login") => void }) {
  useLanguageUpdates();
  const motion = useListMotion();
  const name = sentenceCase(useAgentName());
  const cards = useVault((s) => s.cards);
  const source = useVault((s) => s.cardSource);
  const status = cardStatusLine(source);
  const empty = cards.length === 0;

  const column = usePageFrame().columnWidth;
  const cardW = Math.min(column, CARD_MAX);
  const open = onOpen ?? ((id: string) => openSettingsPage(`vault/${id}`));
  const add = onAdd ?? ((kind: "card" | "login") => openSettingsPage(`vault/add-${kind}`));
  // Things' beat (features/things/motion): a delete leaves first (150, 4 pt up), the rest settle into
  // the gap a beat later on `settle`, and Undo's return arrives once the gap has opened; fades and a
  // cut under Reduce Motion. Every view in the column carries the reflow, so nothing snaps
  const settle = motion.settle;
  const enter = motion.enter;
  const leave = motion.exit;
  const emptyWords = EMPTY.cards(name);

  return (
    <>
      <ClaimNote style={styles.claim} />
      {status ? (
        <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out" style={styles.status}>
          {lastWordsTogether(status)}
        </Text>
      ) : null}
      {empty && source !== "loading" && source !== "unavailable" ? (
        <View style={styles.empty}>
          <Clay name="card-hidden" size={56} />
          <Text variant="headline" align="center" accessibilityRole="header">
            {emptyWords.title}
          </Text>
          <Text variant="subheadline" color="secondary" align="center" lineBreakStrategyIOS="push-out">
            {lastWordsTogether(emptyWords.line)}
          </Text>
        </View>
      ) : null}

      <LayoutAnimationConfig skipEntering>
        <View style={styles.section}>
          {cards.length ? <Wallet cards={cards} width={cardW} onOpen={open} settle={settle} enter={enter} leave={leave} /> : null}
          <Animated.View layout={settle}>
            <VaultGroup>
              <ActionRow title={t`Add a card`} onPress={() => add("card")} hint={t`Saves a card to your Vault`} />
            </VaultGroup>
          </Animated.View>
          <Animated.View layout={settle}>
            <StopPaying name={name} />
          </Animated.View>
        </View>
      </LayoutAnimationConfig>

      {source === "sample" ? (
        <Animated.View layout={settle}>
          <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.footer}>
            <Trans>Prototype: nothing is encrypted yet.</Trans>
          </Text>
        </Animated.View>
      ) : null}
    </>
  );
}

/** The Logins page's two tabs: the logins, then the authenticator codes (Settings' Connectors: search, then the switch). */
export type LoginsTab = "logins" | "codes";
const TABS: readonly { id: LoginsTab; label: string }[] = [
  {
    id: "logins",
    get label() {
      return t`Logins`;
    },
  },
  {
    id: "codes",
    get label() {
      return t`Codes`;
    },
  },
];

/**
 * The Logins page, laid out as Connectors: the search, the switch between the logins and the codes, then the tab. The logins are drawn as they
 * scroll into view and never all at once (a Vault of ten thousand costs what its screenful does), under Add a login at the top of their card;
 * the import and the sites never signed in to follow them. The codes are a card of their own with Add first. The search finds in either tab.
 * Put a `VaultUndoToast` over the page (outside its scroll), so a delete can be undone where it's seen.
 */
export function VaultLoginsPage({ title, onOpen, onAdd }: { title: string; onOpen?: (id: string) => void; onAdd?: (kind: "card" | "login") => void }) {
  useLanguageUpdates();
  const motion = useListMotion();
  const name = sentenceCase(useAgentName());
  const params = useLocalSearchParams<{ tab?: string }>();
  const now = useNow();
  const logins = useVault((s) => s.logins);
  const codes = useVault((s) => s.codes);
  const source = useVault((s) => s.source);
  const imported = useImport();
  const [tab, setTab] = useState<LoginsTab>(params.tab === "codes" ? "codes" : "logins");
  // a link to the page while it is open (`?tab=codes`) moves the switch too
  useEffect(() => {
    if (params.tab === "codes" || params.tab === "logins") setTab(params.tab);
  }, [params.tab]);
  const [query, setQuery] = useState("");
  // the typed query reaches the list a beat later, so a keystroke never waits on a thousand rows being filtered
  const asked = useDeferredValue(query);
  const shown = useMemo(() => loginsMatching(logins, asked), [logins, asked]);
  const shownCodes = useMemo(() => codesMatching(codes, asked), [codes, asked]);
  // one check for the whole tab while it is in front (crypto objects spec, rule 229); nothing to unlock with no code kept
  const focused = useIsFocused();
  const unlock = useCodesUnlock(CODES_LOCK, tab === "codes" && focused && codes.length > 0, t`Show your authenticator codes`);
  const bio = useBiometryName();
  const codesOpen = unlock.phase === "open";
  const noMatch = asked.trim() !== "" && (tab === "logins" ? shown.length === 0 : shownCodes.length === 0);
  useEffect(() => {
    if (noMatch) {
      // said aloud on every platform (a live region is Android's alone)
      AccessibilityInfo.announceForAccessibility(tab === "logins" ? t`No login matches that.` : t`No code matches that.`);
    }
  }, [noMatch, tab]);
  // the rows that were there before this render: a row mounted by scrolling is not new, one added since is
  const known = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const login of logins) {
      known.current.add(login.id);
    }
  }, [logins]);
  // one pass over the codes, not one for every row
  const withCode = useMemo(() => new Set(codes.flatMap((code) => (code.login === undefined ? [] : [code.login]))), [codes]);
  const status = statusLine(source);
  const empty = logins.length === 0;
  // one function for every row, so a row draws again only when its own login does (LoginRow is memoised)
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const open = useCallback((id: string) => (openRef.current ?? ((at: string) => openSettingsPage(`vault/${at}`)))(id), []);
  const add = onAdd ?? ((kind: "card" | "login") => openSettingsPage(`vault/add-${kind}`));
  const settle = motion.settle;
  const enter = motion.enter;
  const leave = motion.exit;
  const animate = logins.length <= ANIMATE_UP_TO;
  const emptyWords = EMPTY.logins(name);
  const { colors } = useTheme();
  const onLogins = tab === "logins";
  const rows = onLogins ? shown : NO_LOGINS;

  const head = (
    <>
      <SearchField label={onLogins ? t`Search logins` : t`Search codes`} value={query} onChange={setQuery} style={styles.search} />
      <View style={styles.tabs}>
        <Segmented label={t`Logins or codes`} options={TABS} value={tab} onChange={setTab} />
      </View>
      {status ? (
        <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out" style={styles.status}>
          {lastWordsTogether(status)}
        </Text>
      ) : null}
      {noMatch ? (
        <Text variant="footnote" color="secondary" style={styles.status}>
          {onLogins ? t`No login matches that.` : t`No code matches that.`}
        </Text>
      ) : null}
      {onLogins ? (
        <>
          {empty && source !== "loading" && source !== "unavailable" ? (
            <View style={styles.empty}>
              <Clay name="card-hidden" size={56} />
              <Text variant="headline" align="center" accessibilityRole="header">
                {emptyWords.title}
              </Text>
              <Text variant="subheadline" color="secondary" align="center" lineBreakStrategyIOS="push-out">
                {lastWordsTogether(emptyWords.line)}
              </Text>
            </View>
          ) : null}
          {/* adding is the first row of the logins' own card, so a long list never pushes it away */}
          <View style={[styles.addTop, { backgroundColor: colors.bg.surface }, rows.length === 0 && styles.addAlone]}>
            <ActionRow title={t`Add a login`} onPress={() => add("login")} hint={t`Saves a login to your Vault`} />
            {rows.length > 0 ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
          </View>
        </>
      ) : (
        <Animated.View layout={settle}>
          {codes.length > 0 ? (
            <CodesPrompt phase={unlock.phase} line={unlockLine(unlock.refused, bio)} onUnlock={() => void unlock.unlock()} onLock={() => unlock.lock()} />
          ) : null}
          <VaultGroup inset={ROW_TEXT} note={t`Codes also fill on the sites you keep them for. Their keys never leave your devices.`}>
            <ActionRow
              title={t`Add an authenticator code`}
              onPress={() => openSettingsPage("vault/add-code")}
              hint={t`Keeps a site’s authenticator code in your Vault`}
            />
            {shownCodes.map((code) => (
              <CodeRow key={code.id} code={code} open={codesOpen} onRemove={() => void useVault.getState().removeCode(code.id)} />
            ))}
          </VaultGroup>
        </Animated.View>
      )}
    </>
  );
  const tail = onLogins ? (
    <>
      <Animated.View layout={animate ? settle : undefined}>
        <VaultGroup note={importNote(importPlace())}>
          <ActionRow
            title={imported.busy ? t`Importing…` : t`Import from another password manager`}
            onPress={() => void imported.run()}
            hint={t`Opens your files to pick a password manager’s export`}
          />
          <LinkRow title={t`Sites ${name} never signs in to`} onPress={() => openSettingsPage("never-fill")} />
        </VaultGroup>
        {imported.busy ? <ImportProgressNote progress={imported.progress} onStop={imported.stop} /> : null}
        {imported.result && !imported.busy && !answerRepeatsNote(imported.result, importPlace()) ? <ImportNote result={imported.result} /> : null}
      </Animated.View>
      <ClaimNote style={styles.claimFoot} />
      {source === "sample" ? (
        <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.footer}>
          <Trans>Prototype: nothing is encrypted yet.</Trans>
        </Text>
      ) : null}
    </>
  ) : (
    <ClaimNote style={styles.claimFoot} />
  );
  const last = rows.length - 1;
  return (
    <LayoutAnimationConfig skipEntering>
      <SettingsPage
        title={title}
        list={pageList({
          data: rows,
          keyExtractor: (login: VaultLogin) => login.id,
          renderRow: (login: VaultLogin, index: number) => (
            <Animated.View
              layout={animate ? settle : undefined}
              entering={rowEnters(animate, known.current, login.id) ? enter : undefined}
              exiting={animate ? leave : undefined}
              style={[styles.loginRow, { backgroundColor: colors.bg.surface }, index === last && styles.loginLast]}
            >
              <LoginRow login={login} now={now} hasCode={withCode.has(login.id)} onOpen={open} />
              {index < last ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
            </Animated.View>
          ),
          footer: tail,
          estimate: LOGIN_ROW_ESTIMATE,
          extraData: { now, withCode, animate, colors, last },
        })}
      >
        {head}
      </SettingsPage>
    </LayoutAnimationConfig>
  );
}

const NO_LOGINS: readonly VaultLogin[] = [];

/** A browser tab, the desktop app's window or a phone: the web build is the first two, told apart by the window's native side (core/desktop/native-window). */
function importPlace(): ImportPlace {
  if (Platform.OS !== "web") return "phone";
  return windowNative() === undefined ? "tab" : "desktop";
}

/** Dev: `?import=done|file` shows an import's words without a file (a headless browser can't pick one). */
const SAMPLE_IMPORTS: Record<string, ImportResult> = {
  done: {
    ok: true,
    kept: "Kept 41 logins and 3 authenticator codes.",
    leftOut: ["2 logins were already in your Vault", "1 login is for sites nothing is filled on", "1 entry isn’t for a website"],
  },
  file: { ok: false, message: "That file isn’t an export your Vault reads. Export a CSV from your password manager." },
};

/**
 * "Import from another password manager": the chooser, the Vault's import with how far it is, and what it came to, for the note under the
 * button. `stop` ends it between two batches of saves; what was saved stays, and importing the file again skips it.
 */
function useImport(): { busy: boolean; progress?: ImportProgress; result?: ImportResult; run: () => Promise<void>; stop: () => void } {
  const params = useLocalSearchParams<{ import?: string }>();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | undefined>(undefined);
  const [result, setResult] = useState<ImportResult | undefined>(undefined);
  const stopper = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (__DEV__ && params.import && SAMPLE_IMPORTS[params.import]) setResult(SAMPLE_IMPORTS[params.import]);
  }, [params.import]);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProgress(undefined);
    const controller = new AbortController();
    stopper.current = controller;
    try {
      const done = await useVault.getState().importExport({ onProgress: setProgress, signal: controller.signal });
      setResult("cancelled" in done ? undefined : done);
    } catch {
      setResult({ ok: false, message: t`The import stopped unexpectedly. What was saved stays: import the file again to add the rest.` });
    } finally {
      // However it ended (a throw included), the button and the line under it are not left as an import in progress.
      stopper.current = undefined;
      setBusy(false);
      setProgress(undefined);
    }
  };
  return { busy, ...(progress ? { progress } : {}), ...(result ? { result } : {}), run, stop: () => stopper.current?.abort() };
}

/** While an import runs, under its button: how far it is, said as it moves, and a way to stop it. */
function ImportProgressNote({ progress, onStop }: { progress?: ImportProgress; onStop: () => void }) {
  useLanguageUpdates();
  const [stopping, setStopping] = useState(false);
  return (
    <View style={styles.importNote} accessibilityLiveRegion="polite">
      <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out">
        {stopping ? t`Stopping after this batch…` : importProgressWords(progress)}
      </Text>
      {progress?.stage === "saving" && !stopping ? (
        <PressableScale
          onPress={() => {
            setStopping(true);
            onStop();
          }}
          accessibilityRole="button"
          accessibilityLabel={t`Stop importing`}
          style={styles.importErase}
        >
          <Text variant="footnote" color="accent">
            <Trans>Stop importing</Trans>
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

/** What an import kept and left out, under its button, and on a computer a way to delete the export file the person picked. */
function ImportNote({ result }: { result: ImportResult }) {
  useLanguageUpdates();
  const [erased, setErased] = useState<"idle" | "busy" | "done" | "failed">("idle");
  useEffect(() => setErased("idle"), [result]);
  if ("cancelled" in result) return null;
  const erase = result.ok ? result.erase : undefined;
  const lines = result.ok ? [result.kept, ...result.leftOut.map((line) => `${line}.`)] : [result.message];
  if (erased === "done") lines.push(t`The export file is deleted.`);
  if (erased === "failed") lines.push(t`The export file couldn’t be deleted. Delete it yourself in Finder.`);
  const askErase = async () => {
    if (!erase || erased === "busy") return;
    setErased("busy");
    setErased((await erase().catch(() => false)) ? "done" : "failed");
  };
  return (
    <View style={styles.importNote} accessibilityLiveRegion="polite">
      {lines.map((line, index) => (
        <Text
          key={line}
          variant="footnote"
          color={result.ok ? (index === 0 ? "primary" : "secondary") : "plain" in result ? "primary" : "danger"}
          lineBreakStrategyIOS="push-out"
        >
          {line}
        </Text>
      ))}
      {erase && erased !== "done" ? (
        <PressableScale onPress={() => void askErase()} accessibilityRole="button" accessibilityLabel={t`Delete the export file`} style={styles.importErase}>
          <Text variant="footnote" color="accent">
            {erased === "busy" ? t`Deleting…` : t`Delete the export file`}
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

/** "Deleted … · Undo" after a delete (6 s, 30 s with VoiceOver); place it over the page or pane, outside its scroll. */
export function VaultUndoToast({ bottom, life }: { bottom: number; life?: number }) {
  const undoable = useVault((s) => s.undoable);
  return (
    <Toast
      message={undoable?.message ?? null}
      onDone={() => useVault.getState().dismissUndo()}
      action={{ label: t`Undo`, onPress: () => useVault.getState().undo() }}
      bottom={bottom}
      life={life}
    />
  );
}

/** What a signed-in build's Vault says of how it stands, above its logins; nothing once it's read. */
function statusLine(source: VaultSource): string | undefined {
  switch (source) {
    case "loading":
      return t`Opening your Vault on this phone…`;
    case "offline":
      return t`Your Vault can’t be reached right now. This is what it held when it was last opened.`;
    case "unavailable":
      return t`Your logins are kept on your phone, sealed: open Sylo there to see them.`;
    case "update":
      return t`Your Vault was made by a newer Sylo. Update the app to open it.`;
    default:
      return undefined;
  }
}

/** What a signed-in build's Wallet says of how its cards stand, above them; nothing once they're read. */
function cardStatusLine(source: VaultSource): string | undefined {
  switch (source) {
    case "loading":
      return t`Opening your cards on this phone…`;
    case "offline":
      return t`Your cards can’t be reached right now. These are the ones kept when they were last opened.`;
    case "unavailable":
      return t`Your cards are kept on your phone, sealed: open Sylo there to see them.`;
    default:
      return statusLine(source);
  }
}

/** The one switch that stops your Sylo paying (rule 662 of the client protocol): on every device, until a phone turns it off. */
function StopPaying({ name }: { name: string }) {
  useLanguageUpdates();
  const stop = usePayStopControl();
  const line = stop.on
    ? stop.canResume
      ? t`${name} pays for nothing until you turn this off.`
      : t`${name} pays for nothing. Turn this off from your phone.`
    : t`Stops ${name} paying for anything, with any card, on every device.`;
  return (
    <VaultGroup>
      <ToggleRow
        title={t`Stop paying`}
        line={stop.pending ? t`Telling ${name}…` : line}
        value={stop.on}
        onChange={(on) => stop.set(on)}
        disabled={!stop.available || (stop.on && !stop.canResume)}
        busy={stop.pending}
      />
    </VaultGroup>
  );
}

/** What an empty Vault (or an empty part of it) says: what the place is, and what fills it. */
const EMPTY: Record<VaultPart, (name: string) => { title: string; line: string }> = {
  cards: (name) => ({ title: t`No cards yet`, line: t`Save a card here, and ${name} pays with it once you say yes.` }),
  logins: (name) => ({ title: t`No logins yet`, line: t`Save a login here, and ${name} signs in with it when an errand needs it.` }),
};

/**
 * The wallet: the cards behind show their top edge (nickname and brand), the first card is in front,
 * whole. Each card is a button that opens it; tilt and glare follow the finger on every one.
 */
function Wallet({
  cards,
  width,
  onOpen,
  settle,
  enter,
  leave,
}: {
  cards: VaultCardEntry[];
  width: number;
  onOpen: (id: string) => void;
  settle: ReturnType<typeof useListMotion>["settle"];
  enter: ReturnType<typeof useListMotion>["enter"];
  leave: ReturnType<typeof useListMotion>["exit"];
}) {
  useLanguageUpdates();
  const height = Math.round(width / CARD_RATIO);
  // the edge a card behind shows: its padding, the nickname line and a breath (scaled with the card)
  const edge = Math.round(56 * (width / 340));
  // drawn back to front: the last card is at the top, the first in front
  const order = [...cards].reverse();
  return (
    <View style={[styles.wallet, { width }]} accessibilityRole="list" accessibilityLabel={t`Your cards`}>
      {order.map((c, i) => (
        <Animated.View key={c.id} entering={enter} exiting={leave} layout={settle} style={{ marginTop: i === 0 ? 0 : edge - height, zIndex: i }}>
          <PressableScale
            onPress={() => onOpen(c.id)}
            pressScale="pressLarge"
            accessibilityRole="button"
            accessibilityLabel={cardSummary(cardName(c), c.nickname, c.expires)}
            accessibilityHint={t`Opens the card`}
          >
            <CardFace card={c} width={width} tilt />
          </PressableScale>
        </Animated.View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  claim: { marginTop: 8 },
  claimFoot: { marginTop: 16, marginHorizontal: 16 },
  status: { marginTop: 12, marginHorizontal: 16 },
  // the prototype line, where Settings pages keep their small print (16 in, 24 under the last group)
  footer: { marginTop: 24, marginHorizontal: 16 },
  empty: { alignItems: "center", gap: 6, paddingTop: 24, paddingHorizontal: 24 },
  section: { marginTop: 24 },
  sectionTitle: { marginHorizontal: 16, marginBottom: 10 },
  wallet: { alignSelf: "center", marginBottom: -12 },

  importNote: { marginTop: 8, marginHorizontal: 16, gap: 2 },
  // a quiet link under the counts, with room to press
  importErase: { alignSelf: "flex-start", paddingVertical: 8 },
  // Settings' group heading (6 above its card)
  groupTitle: { marginHorizontal: 16, marginBottom: 6 },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  // a login in the list: the card's rows each carry their own ground and the card's corners at its ends, so the list can draw a window of them
  loginRow: { overflow: "hidden" },
  search: { marginTop: CONTROL_AIR },
  tabs: { marginTop: 12 },
  addTop: { marginTop: 24, overflow: "hidden", borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card, borderCurve: "continuous" },
  addAlone: { borderBottomLeftRadius: radius.card, borderBottomRightRadius: radius.card },
  loginLast: { borderBottomLeftRadius: radius.card, borderBottomRightRadius: radius.card, borderCurve: "continuous" },
  // under every login, from where the words start (the Add row follows the last one)
  hairline: { height: StyleSheet.hairlineWidth, marginStart: ROW_TEXT },
});
