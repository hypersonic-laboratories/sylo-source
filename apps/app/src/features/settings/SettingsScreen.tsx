/**
 * Settings, in Sylo's words: the most important things first, in cards of one kind of row (a plate, a title, a quiet line, what it holds, a chevron); Sign out last.
 *
 * The phone (and a narrow web window): the plan card and the model, then the same groups as the web's tabs (./shell/tabs.ts TAB_GROUPS)
 *
 *   ┌ ▣ Model                                                                        › ┐   which model answers
 *   <name>  ┌ Connectors · Autonomy · Computer use · Messaging channels · Phone calls · Apps, skills & souls ┐   what your Sylo does and reaches
 *   Vault   ┌ Wallet · Logins · Personal Info ┐
 *           ┌ Appearance · Language · Notifications · Custom words · What Sylo learned ┐
 *   Security┌ Account · Pod · Devices · Recovery words · Unlock Log · Data controls · Privacy ┐
 *           ┌ Help & support · Legal info ┐   ┌ Sign out ┐
 *
 * The web's two-pane modal: this route is the General tab: Usage (the plan, the model), Language and the keys, Startup, your Sylo's own small
 * settings, then Security at the foot. Appearance is the tab under it (./AppearanceScreen.tsx). The other tabs sit beside it in their groups.
 *
 * Nothing is listed twice: your Sylo's name (and what it calls you) is changed in Your Sylo → Customize, the connectors' own settings are
 * in Connectors, and what a call may do is in Autonomy. Only what works is listed (no dead rows); About lives in Legal info.
 *
 * Dev: /settings?sparks=near|out (a week nearly or wholly spent), /settings?notifications=undetermined|denied (the Notifications row).
 */
import { useLingui } from "@lingui/react/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { MOCK } from "@/api/config";
import { thisPageLogin } from "@/core/companion/web-login";
import { markFrame } from "@/core/perf/marks";
import { useAutonomySource, useAutonomyState } from "@/features/autonomy/use-autonomy";
import { CallsSoonSheet } from "@/features/calls/CallsSoonSheet";
import { useCallsComingSoon } from "@/features/calls/live";
import { useCalls } from "@/features/calls/store";
import { OpenAtLoginGroup } from "@/features/hands/LoginRow";
import { LEVEL } from "@/features/onboarding/autonomy/copy";
import { useConnectorsSource, useConnectorsState } from "@/features/onboarding/connect/use-connectors";
import { connectorsSummary } from "@/features/onboarding/connect/view";
import { PeopleSettingsRow, usePeopleRow } from "@/features/people/PeopleRow";
import { uncensoredFeature } from "@/features/uncensored/gate";
import { useVault } from "@/features/vault/store";
import { subtitle as wordsSubtitle } from "@/features/voice/words/copy";
import { NewMacBanner } from "@/features/yourmac/NewMacBanner";
import { PodPulse } from "@/fx";
import { useLocale } from "@/i18n/Provider";
import { useActiveLocale } from "@/i18n/updates";
import { HAS_TAB_BAR, TABS } from "@/nav/tabs";
import { usePresence } from "@/presence";
import { RELEASE } from "@/release";
import { useLook } from "@/state/look";
import { useAgentName } from "@/state/onboarding";
import { pretendLocation } from "../chat/permission/use-location";
import { DATA_CUT, useDataSource } from "./data/use-data";
import { dataHint } from "./data/view";
import { detailCount, detailsWords } from "./details/model";
import { useDetails } from "./details/store";
import { useDevPinned } from "./dev-pinned";
import { useDeviceCount } from "./device-count";
import { PEOPLE_PRIVACY } from "./glyphs";
import { LocationRow } from "./LocationRow";
import { learnedWords } from "./learned/model";
import { linkedChannels, useChannels } from "./messaging";
import { rowLine as modelRowLine } from "./model-connections";
import { useModel } from "./model-store";
import { NotificationsRow, pretendNotifications } from "./NotificationsRow";
import { podWord } from "./PodScreen";
import { type Glyph, Group, GroupTitle, Row, SettingsPage, ToggleRow } from "./parts";
import { shownSettings } from "./phone-settings";
import { PlanCard } from "./SparksMeter";
import { useSettingsShell } from "./shell/context";
import { LOG_OUT_ICON, TAB, tabTitle, useSettingsTabs } from "./shell/tabs";
import { CALLS_SOON } from "./soon";
import { usePlanStore } from "./sparks";
import { UpdateGroup } from "./UpdateRow";
import { voiceName } from "./voice";
import { cardCount, codeCount, LOOK_LINES, languageValueWord, loginCount, VERSION } from "./words";

export { VERSION };

const ACCOUNT: Glyph = { ios: "person.crop.circle", android: "account_circle", web: "account_circle" };
const POD: Glyph = { ios: "cube", android: "deployed_code", web: "deployed_code" };
const DETAILS: Glyph = { ios: "person.text.rectangle", android: "contact_page", web: "contact_page" };
const LEARNED: Glyph = { ios: "lightbulb", android: "lightbulb", web: "lightbulb" };
const CUSTOM_WORDS: Glyph = { ios: "character.cursor.ibeam", android: "spellcheck", web: "spellcheck" };
const MODEL: Glyph = { ios: "cpu", android: "memory", web: "memory" };
const RECOVERY: Glyph = { ios: "key", android: "key", web: "key" };
const SHORTCUTS: Glyph = { ios: "keyboard", android: "keyboard", web: "keyboard" };
const LANGUAGE: Glyph = { ios: "globe", android: "language", web: "language" };
const UNLOCK_LOG: Glyph = { ios: "list.bullet.rectangle", android: "receipt_long", web: "receipt_long" };

export function SettingsScreen() {
  useDevPinned();
  const params = useLocalSearchParams<{ sparks?: string; notifications?: string; location?: string }>();
  // the speed suite's mark: the frame that draws Settings after the sidebar's gear (core/perf/marks)
  useEffect(() => markFrame("settings", "paint"), []);
  useState(() => {
    if (!__DEV__ || !MOCK) return;
    if (params.sparks === "near") usePlanStore.getState().setUsed(228e6);
    if (params.sparks === "out") usePlanStore.getState().setUsed(250e6);
    // a phone's notification permission, pretended: the Notifications row as it reads before the person was asked, and after they refused
    if (params.notifications === "undetermined" || params.notifications === "denied") {
      pretendNotifications(params.notifications);
    }
    if (params.location === "undetermined" || params.location === "denied") pretendLocation(params.location);
  });
  // the words of the rows are kept by the compiler for the life of the component: the list starts over when the language changes (the key comes from the provider)
  const locale = useActiveLocale();
  return useSettingsShell().wide ? <General key={locale} /> : <SettingsList key={locale} />;
}

/** The pod's row, the same in both layouts. */
/** Settings' Advanced section with the Uncensored switch: from the feature's gate, so a build without the feature has none of it; the row itself shows only where the server offers it. */
function uncensoredRow() {
  const Switch = uncensoredFeature()?.UncensoredRow;
  return Switch === undefined ? null : <Switch />;
}

function PodRow() {
  const { t } = useLingui();
  const pod = usePresence((s) => s.snapshot.podState);
  const offline = usePresence((s) => s.snapshot.isOffline);
  return (
    <Row
      icon={POD}
      title={t`Pod`}
      detail={podWord(pod, offline)}
      trailing={<PodPulse size={12} />}
      href="/settings/pod"
      accessibilityHint={t`Where your pod is, and Seal now`}
    />
  );
}

/** Apps, skills & souls: what is installed on your Sylo, where each came from and what it may do. */
function InstalledRow() {
  const { t } = useLingui();
  return (
    <Row
      icon={{ ios: "square.stack.3d.up", android: "inventory_2", web: "inventory_2" }}
      title={t`Apps, skills & souls`}
      href={"/settings/installed" as Href}
      accessibilityHint={t`What is installed, and where it came from`}
    />
  );
}

// rows that draw nothing in some builds are left out where they are listed, so a group never keeps a hairline for a row that is not there
const HAS_RECOVERY = !MOCK && RELEASE.settings.recoveryWords;
const hasLearned = () => thisPageLogin(Platform.OS) !== "companion";

/** Recovery words: src/core's panel, on a build with a backend. */
function RecoveryRow() {
  const { t } = useLingui();
  if (MOCK || !RELEASE.settings.recoveryWords) return null;
  return (
    <Row icon={RECOVERY} title={t`Recovery words`} href={"/settings/recovery-words" as Href} accessibilityHint={t`Words that add a device to your account`} />
  );
}

/** The Unlock Log (features/unlock-log): the person's own log signed in, the sample log in the sample-data build. */
function UnlockLogRow() {
  const { t } = useLingui();
  if (!RELEASE.settings.unlockLog) return null;
  return <Row icon={UNLOCK_LOG} title={t`Unlock log`} href={"/settings/unlock-log" as Href} accessibilityHint={t`Every time your data was opened`} />;
}

/** Names and terms the person wants heard right in voice messages (features/voice/words). */
function CustomWordsRow() {
  const { t } = useLingui();
  return <Row icon={CUSTOM_WORDS} title={t`Custom words`} line={wordsSubtitle()} href={"/settings/custom-words" as Href} />;
}

/**
 * What your Sylo learned about working with the person (./learned): the notes it keeps from a look back twice a day, which the person can forget.
 * Listed on a full device, as Activity is (an older Sylo answers its page with "needs an update"), and not in a browser's companion login, which a Sylo
 * refuses these frames (rule 253) and which would show the page only to say so.
 */
function LearnedRow() {
  const words = learnedWords(useAgentName());
  if (!hasLearned()) return null;
  return <Row icon={LEARNED} title={words.row} line={words.rowLine} href={"/settings/learned" as Href} accessibilityHint={words.rowHint} />;
}

/** Autonomy (features/autonomy): the level your Sylo holds, as it last said it; the page's own words until it has. */
function AutonomyRow() {
  const { t } = useLingui();
  const name = useAgentName();
  const level = useAutonomyState(useAutonomySource()).shown?.level;
  const word = level === undefined ? undefined : LEVEL[level].title;
  return <Row icon={TAB.autonomy.icon} title={t`Autonomy`} line={word ?? t`How much ${name} does on its own`} href={"/settings/autonomy" as Href} />;
}

/**
 * Personal Info (./details): the emails, phones, addresses and ids your Sylo fills into forms and bookings. Listed on a companion login too, which
 * reads and changes them as a full device does (rule 830); how many there are shows once the list was read or pushed.
 */
function DetailsRow() {
  const words = detailsWords(useAgentName());
  const count = detailCount(useDetails((s) => (s.status === "ready" ? s.details.length : 0)));
  return <Row icon={DETAILS} title={words.row} line={count ?? words.rowLine} href={"/settings/details" as Href} accessibilityHint={words.rowHint} />;
}

/** Which model answers, right under the plan: Sylo's own, or the person's through their key (Settings › Model). */
function ModelRow() {
  const { t } = useLingui();
  const line = modelRowLine(
    useModel((s) => s.flow.held),
    useModel((s) => s.names),
  );
  return (
    <Row
      icon={MODEL}
      title={t`Model`}
      line={line}
      href={"/settings/model" as Href}
      accessibilityHint={t`Which model answers: Sylo’s, or one from your own API key`}
    />
  );
}

/** Phone calls: their page where they are live; greyed, with the Coming soon sheet on a tap, while they are tested (features/calls/live). */
function PhoneCallsRow({ voice, hint }: { voice: string; hint: string }) {
  const { t } = useLingui();
  const soon = useCallsComingSoon();
  const [sheet, setSheet] = useState(false);
  if (!soon) {
    return <Row icon={TAB.phone.icon} title={t`Phone calls`} detail={voice} href={TAB.phone.href} accessibilityHint={hint} />;
  }
  return (
    <>
      <Row icon={TAB.phone.icon} title={t`Phone calls`} detail={CALLS_SOON.detail} soon onPress={() => setSheet(true)} accessibilityHint={CALLS_SOON.hint} />
      {sheet ? <CallsSoonSheet onClose={() => setSheet(false)} /> : null}
    </>
  );
}

/** Settings' People row in a card of its own: nothing at all (no empty card) in a build or on a device without people. */
function PeopleGroup({ withLine = false }: { withLine?: boolean }) {
  if (!usePeopleRow()) return null;
  return (
    <Group>
      <PeopleSettingsRow withLine={withLine} />
    </Group>
  );
}

/** The phone's Settings: the most used things first, then the quiet groups, then Sign out. */
function SettingsList() {
  const { t } = useLingui();
  const locale = useLocale();
  const name = useAgentName();
  const logins = useVault((s) => s.logins.length);
  const cards = useVault((s) => s.cards.length);
  const codes = useVault((s) => s.codes.length);
  const connected = connectorsSummary(useConnectorsState(useConnectorsSource()));
  const channels = linkedChannels(useChannels((s) => s.links));
  const devices = useDeviceCount();
  const voice = useCalls((s) => shownSettings(s.settings).voice);
  // this Mac's tab, in the desktop app's narrow window: a row like the other tabs, once the Mac says it has hands
  const computerUse = useSettingsTabs().some((tab) => tab.id === "computer");
  // the designed Data controls whole (the download, the wipe) is only ever the sample-data build's: its row says so only there
  const designedData = useDataSource().Designed !== undefined;

  return (
    <SettingsPage
      title={t`Settings`}
      root
      footer={MOCK ? t`A preview of Sylo: your plan, your pod and ${name}’s work here are samples, so you can see how they’ll work.` : undefined}
    >
      <UpdateGroup />
      <NewMacBanner />
      <PlanCard />
      <Group>
        <ModelRow />
      </Group>
      {/* what your Sylo does and where it reaches, under its name, as the web's tabs are grouped (./shell/tabs.ts TAB_GROUPS) */}
      <Group title={name}>
        {RELEASE.settings.connectors ? (
          <Row
            icon={TAB.connectors.icon}
            title={t`Connectors`}
            line={connected && connected !== t`None` ? connected : t`Email, calendar and more for ${name} to reach`}
            href={TAB.connectors.href}
          />
        ) : null}
        <AutonomyRow />
        {computerUse ? (
          <Row icon={TAB.computer.icon} title={tabTitle("computer")} href={TAB.computer.href} accessibilityHint={t`What ${name} may do in this Mac’s apps`} />
        ) : null}
        {RELEASE.settings.messaging ? (
          <Row
            icon={TAB.messaging.icon}
            title={t`Messaging channels`}
            detail={channels.length ? channels.map((c) => c.name).join(", ") : t`None`}
            href={TAB.messaging.href}
            accessibilityHint={t`Text ${name} from other apps`}
          />
        ) : null}
        <PhoneCallsRow voice={voiceName(voice)} hint={t`The voice ${name} speaks in when it calls for you`} />
        <InstalledRow />
      </Group>
      <Group title={t`Vault`}>
        <Row icon={TAB.wallet.icon} title={t`Wallet`} line={cards ? cardCount(cards) : t`Cards for paying`} href={TAB.wallet.href} />
        {RELEASE.settings.logins ? (
          <Row
            icon={TAB.logins.icon}
            title={t`Logins`}
            line={
              logins || codes
                ? [logins ? loginCount(logins) : "", codes ? codeCount(codes) : ""].filter(Boolean).join(" · ")
                : t`Passwords and authenticator codes`
            }
            href={TAB.logins.href}
          />
        ) : null}
        {RELEASE.settings.details ? <DetailsRow /> : null}
      </Group>
      <Group>
        {/* no word after it: the highlight colour's name there ("Pink") read as if it were the appearance itself */}
        <Row icon={TAB.appearance.icon} title={t`Appearance`} href={TAB.appearance.href} />
        <Row icon={LANGUAGE} title={t`Language`} detail={languageValueWord(locale)} href={"/settings/language" as Href} />
        <NotificationsRow />
        <LocationRow />
        <CustomWordsRow />
        {hasLearned() ? <LearnedRow /> : null}
      </Group>
      <OpenAtLoginGroup />
      <Group title={t`Security`}>
        <Row icon={ACCOUNT} title={t`Account`} href={"/settings/account" as Href} accessibilityHint={t`Your sign-in, keys and security`} />
        <PodRow />
        <Row
          icon={TAB.devices.icon}
          title={t`Devices`}
          {...(devices === undefined ? {} : { detail: String(devices) })}
          href={TAB.devices.href}
          accessibilityHint={t`The phones, computers and browsers on your account`}
        />
        {HAS_RECOVERY ? <RecoveryRow /> : null}
        {RELEASE.settings.unlockLog ? <UnlockLogRow /> : null}
        <Row
          icon={TAB.data.icon}
          title={t`Data controls`}
          href={TAB.data.href}
          accessibilityHint={designedData ? t`Import, download or wipe what your pod holds` : dataHint(DATA_CUT, name)}
        />
        <Row icon={PEOPLE_PRIVACY} title={t`Privacy`} href={"/settings/privacy" as Href} accessibilityHint={t`Blocked people`} />
      </Group>
      {/* People: a row of its own, only in a build that links people (features/people) */}
      <PeopleGroup />
      <Group>
        <Row icon={TAB.help.icon} title={t`Help & support`} href={TAB.help.href} />
        <Row icon={TAB.legal.icon} title={t`Legal info`} detail={VERSION} href={TAB.legal.href} accessibilityHint={t`Privacy, terms, credits and notices`} />
      </Group>
      {RELEASE.uncensored ? uncensoredRow() : null}
      <Group>
        <Row icon={LOG_OUT_ICON} title={t`Sign out`} onPress={() => router.push("/settings/logout" as Href)} accessibilityHint={t`Asks first`} />
      </Group>
    </SettingsPage>
  );
}

/** The web's General tab: Usage (the plan card), Language, your Sylo's small settings, then Security at the foot. Appearance is its own tab. */
function General() {
  const { t } = useLingui();
  const locale = useLocale();
  const keyboardShortcuts = useLook((s) => s.keyboardShortcuts);
  const set = useLook((s) => s.set);
  const name = useAgentName();
  return (
    <SettingsPage
      title={t`General`}
      root
      footer={MOCK ? t`A preview of Sylo: your plan, your pod and ${name}’s work here are samples, so you can see how they’ll work.` : undefined}
    >
      <UpdateGroup />
      <NewMacBanner />
      <GroupTitle>{t`Usage`}</GroupTitle>
      <PlanCard flush />
      <Group>
        <ModelRow />
      </Group>
      <Group>
        <Row icon={LANGUAGE} title={t`Language`} detail={languageValueWord(locale)} href={"/settings/language" as Href} />
        {HAS_TAB_BAR ? (
          <ToggleRow
            icon={SHORTCUTS}
            title={t`Keyboard shortcuts`}
            line={LOOK_LINES.keyboardShortcuts(TABS.length)}
            value={keyboardShortcuts}
            onChange={(v) => set({ keyboardShortcuts: v })}
          />
        ) : null}
      </Group>
      <OpenAtLoginGroup title={t`Startup`} />
      <Group title={name}>
        <InstalledRow />
        <CustomWordsRow />
        {hasLearned() ? <LearnedRow /> : null}
      </Group>
      <Group title={t`Security`}>
        <Row icon={ACCOUNT} title={t`Account`} line={t`Your sign-in, keys and security`} href={"/settings/account" as Href} />
        <PodRow />
        {HAS_RECOVERY ? <RecoveryRow /> : null}
        {RELEASE.settings.unlockLog ? <UnlockLogRow /> : null}
        <Row icon={PEOPLE_PRIVACY} title={t`Privacy`} line={t`Blocked people`} href={"/settings/privacy" as Href} />
      </Group>
      <PeopleGroup withLine />
      {RELEASE.uncensored ? uncensoredRow() : null}
    </SettingsPage>
  );
}
