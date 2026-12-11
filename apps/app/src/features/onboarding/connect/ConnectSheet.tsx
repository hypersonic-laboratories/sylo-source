/**
 * Before the provider's own sign-in opens: that your Sylo connects it through Composio, where it does; what is being connected; and what
 * your Sylo may do with it. The person picks the level here
 * (read · read and draft · read, draft and send), and Continue starts the connection. On the web that is in the same press, so the
 * browser lets the sign-in window open; on a phone the source holds it until this sheet has gone down (the provider's row says
 * "Getting ready…" meanwhile), so the system's sign-in sheet has nothing to rise over. The shared DetailSheet (@/ui) over Settings → Connectors
 * (and over onboarding's connect step): a bottom sheet on a phone, a card over the dimmed page on the web.
 *
 *   ─────                                                     first, where the press asked for the person's email and their Sylo offers
 *   Connect your email                                        more than one mailbox (./MailboxPick): which one
 *   Choose where your email is.
 *   ┌ [G] Gmail      Gmail and Google Workspace         › ┐   a press on a row goes on to that mailbox's steps, below
 *   └ [O] Outlook    Outlook.com and Microsoft 365      › ┘
 *   [ Cancel ]
 *
 *   ─────                                                     then, at every Connect of a provider your Sylo connects through Composio
 *   [your Sylo] ⇄ [Composio] ⇄ [G]
 *   Your Sylo uses Composio to connect Gmail
 *   🔒 Composio keeps your Gmail sign-in. Your Sylo never holds your password or a token for it.
 *   ✋ Your Sylo uses it only for what you ask, and only as far as you allow on the next step.
 *   ⇄  What your Sylo asks of Gmail, and what comes back, goes through Composio’s servers on the way.
 *   Google’s page will say Composio is asking for access. That’s expected.     only where it does (Composio's own app)
 *   [ Continue ]                                                        only moves on to the next step
 *   [ Cancel   ]
 *
 *   ─────                                                     then, or at once for a provider it connects itself
 *   [G]
 *   Connect Gmail
 *   You sign in on Google’s page, so Sylo never sees your password.
 *   What Sylo may do
 *   ┌ Read ✓                 Search your mail and read messages.            ┐
 *   │ Read and draft         Also save drafts in the account, for you to send. │
 *   └ Read, draft and send   Also send for you, each time only after your yes in Chat. ┘
 *   Google’s page may list more than you choose here, but Sylo keeps to your choice. …
 *   [ Continue to Google ]
 *   [ Cancel             ]
 *
 * - The answers are the sheet's foot (DetailSheet's `foot`), pinned under the scroll: at large text, where the sheet is taller than the screen,
 *   Continue and Cancel stay in view and never have to be scrolled to.
 * - Consent surface: no mascot, nothing that persuades; the two answers are the same size. Cancel, a swipe, Escape or the backdrop
 *   connects nothing and starts nothing.
 * - Which mailbox is the person's to say: with more than one offered none comes chosen, the rows are the same, and their order is the
 *   order their Sylo offers them. With one offered the sheet opens on it. The mailbox, once picked (or the only one as the sheet opened),
 *   stays the sheet's: to pick another, Cancel and press Connect again.
 * - The level starts on the most the provider offers (the read-and-write one): the same for every connector. The person can pick less. It is changed
 *   later by connecting the account again, which is how a connection's level changes.
 * - What happens next is said on the provider's row, where the person pressed: getting ready, waiting on the provider's page, connecting,
 *   and how it ended.
 * - `source` is where it connects (./use-connectors: the person's real accounts, or the sample store in the sample-data build).
 *   `onCancel` hears a sheet closed without connecting (onboarding's step says "Nothing was connected." then); `onCancelPick`, one closed
 *   before a mailbox was picked.
 * - Dev: `?autoplay=connect|cancel` answers after a beat (connect goes through both steps); `?step=level` opens it past the first step;
 *   `?y=end` parks it at its end (AX5).
 */

import { t } from "@lingui/core/macro";
import type { PermissionLevel } from "@sylo/protocol/connectors/record";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, findNodeHandle, Platform, type Text as RNText, ScrollView, StyleSheet, View } from "react-native";
import { haptic, layout, radius, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { useLanguageUpdates } from "@/i18n/Provider";
import { SyloPresence } from "@/presence";
import { RELEASE } from "@/release";
import { useAgentName } from "@/state/onboarding";
import { Button, DeclineButton, DetailSheet, FINE_POINTER, lastWordsTogether, PressableScale, Text, useSheetClose } from "@/ui";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { catalogueProvider } from "./catalogue/connectable";
import { COMPOSIO_LOGO } from "./logos";
import { MailboxPick } from "./MailboxPick";
import { ProviderPlate } from "./ProviderRow";
import { type ConnectorsSource, startingLevel } from "./source";
import { connectIntent, useConnectorsState } from "./use-connectors";
import { composioIntroWords, connectWords, holding, levelChoice, mailboxes, mailboxPickWords } from "./view";

const WEB = Platform.OS === "web";
const PAD_X = 24;
/** How long the sheet takes to go down on iOS and Android, with room to spare. */
const SHEET_GONE_MS = 500;

export function ConnectSheet({
  source,
  onCancel,
  onCancelPick,
}: {
  source: ConnectorsSource;
  onCancel?: (provider: string) => void;
  /** Closed at the first step, before a mailbox was picked: nothing was connected, and there is no provider to name. */
  onCancelPick?: () => void;
}) {
  useLanguageUpdates();
  const { colors: c } = useTheme();
  const params = useLocalSearchParams<{ provider?: string; autoplay?: string; step?: string; y?: string }>();
  const scroll = useRef<ScrollViewInstance>(null);
  const devScroll = useDevScroll(params.y, scroll);
  const name = useAgentName();
  const state = useConnectorsState(source);
  // what the row's press asked for; a link straight here names its provider in its address, or gets the first one
  const [intent] = useState(() => connectIntent.get());
  const named = intent !== undefined && "provider" in intent ? intent : undefined;
  // the press asked for the person's email, not for a provider: the mailbox is the only one offered, or the one they pick here
  const asksEmail = intent !== undefined && "email" in intent;
  const mail = mailboxes(state.providers);
  const [mailbox, setMailbox] = useState(() => (asksEmail && mail.length === 1 ? mail[0]?.id : undefined));
  const provider = asksEmail
    ? state.providers.find((p) => p.id === mailbox)
    : (state.providers.find((p) => p.id === (named?.provider ?? params.provider)) ??
      (named?.provider === undefined && params.provider === undefined
        ? undefined
        : !RELEASE.settings.catalogueConnect
          ? undefined
          : catalogueProvider(named?.provider ?? params.provider ?? "")) ??
      state.providers[0]);
  const picking = asksEmail && provider === undefined && mail.length > 0;
  const pick = picking ? mailboxPickWords(mail, name) : undefined;
  const again = named?.again ? state.accounts.find((a) => a.id === named.again && a.provider === provider?.id) : undefined;
  const [level, setLevel] = useState<PermissionLevel>(() => startingLevel(provider?.levels ?? []));
  const answered = useRef(false);
  const asked = useRef(provider?.id);
  const words = provider ? connectWords(provider, name, again, state.companion === true) : undefined;
  const intro = provider ? composioIntroWords(provider, name) : undefined;
  // the first step only says who connects it: Continue there only moves on, so the sign-in still opens inside the last step's press
  const [step, setStep] = useState<"intro" | "level">(() => (__DEV__ && params.step === "level" ? "level" : "intro"));
  const onIntro = !picking && intro !== undefined && step === "intro";
  // a step comes in where the last one was: the second tap of a double tap would land on it (the intro's Continue on the level step's,
  // opening the sign-in before the choice was seen; a mailbox's row on a level), so a press that soon after the step changed is taken as
  // part of the first
  const steppedAt = useRef(Number.NEGATIVE_INFINITY);
  const sameTap = () => Date.now() - steppedAt.current < DOUBLE_TAP_MS;
  const choose = (id: string) => {
    const picked = mail.find((p) => p.id === id);
    if (answered.current || !picked) return;
    steppedAt.current = Date.now();
    asked.current = picked.id;
    setLevel(startingLevel(picked.levels));
    setMailbox(picked.id);
  };

  // the sheet fades out before the route goes
  const { leaving, close } = useSheetClose();
  const go = () => {
    if (answered.current || !provider || sameTap()) return;
    answered.current = true;
    if (WEB) {
      // first, and inside the press: a browser opens the sign-in window only from one
      source.connect(provider.id, level, 0, again?.id);
      close();
      return;
    }
    // a phone needs no press to show the system's sign-in sheet, but can't raise it over a sheet that is still going down: the
    // source holds the connection until this one has gone. It is the source's to hold, not this sheet's (which is unmounted by
    // then): the provider's row says "Getting ready…" at once, nothing else can be started meanwhile, and it starts once
    source.connect(provider.id, level, SHEET_GONE_MS, again?.id);
    close();
  };
  const cancel = () => {
    if (answered.current) return;
    answered.current = true;
    if (provider) onCancel?.(provider.id);
    else if (picking) onCancelPick?.();
    close();
  };

  // Swiping the sheet away is an answer too: nothing is connected. What the row asked for is this sheet's alone.
  useEffect(
    () => () => {
      connectIntent.clear();
      if (answered.current) return;
      if (asked.current) onCancel?.(asked.current);
      else if (asksEmail) onCancelPick?.();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // nothing this build can connect (a stale link): the sheet has nothing to ask
  const nothing = !provider && !picking;
  useEffect(() => {
    if (nothing && router.canGoBack()) router.back();
  }, [nothing]);

  // the next step starts at its top, and a screen reader (the web: the keyboard) starts at its title
  const titleRef = useRef<RNText>(null);
  const showing = picking ? "pick" : onIntro ? "intro" : "level";
  const shown = useRef(showing);
  useEffect(() => {
    if (shown.current === showing) return;
    shown.current = showing;
    scroll.current?.scrollTo({ y: 0, animated: false });
    const t = setTimeout(() => {
      const node = titleRef.current;
      if (!node) return;
      if (WEB) (node as unknown as { focus?: (o?: object) => void }).focus?.({ preventScroll: true });
      else {
        const tag = findNodeHandle(node);
        if (tag) AccessibilityInfo.setAccessibilityFocus(tag);
      }
    }, 60);
    return () => clearTimeout(t);
  }, [showing]);

  useEffect(() => {
    if (!__DEV__ || !params.autoplay) return;
    const t = setTimeout(() => {
      if (params.autoplay === "connect") {
        haptic(picking || onIntro ? "select" : "commit");
        // dev: the mailbox the address names, else the first, stands in for the person's pick
        if (picking) choose(mail.find((p) => p.id === params.provider)?.id ?? mail[0]?.id ?? "");
        else if (onIntro) setStep("level");
        else go();
      } else if (params.autoplay === "cancel") cancel();
    }, 2200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picking, onIntro]);

  // none where this device can't connect accounts yet, nor while one is still getting ready; one waiting on the provider's page is ended by this one
  const unavailable = holding(state);

  const heading = (said: string) => (
    <Text ref={titleRef} variant="title.1" accessibilityRole="header" {...(WEB ? ({ tabIndex: -1 } as object) : null)} style={styles.title}>
      {said}
    </Text>
  );

  let label: string;
  let body: ReactNode;
  // pinned under the scroll (DetailSheet's foot), so at large text the answers are on the screen without scrolling to them
  // keyed by step: the next step's Continue is a new button, not the last one with other words (its label's measure carried over and clipped it)
  let foot: ReactNode;
  if (pick) {
    label = pick.title;
    body = (
      <>
        <View style={styles.head}>
          {heading(pick.title)}
          <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
            {lastWordsTogether(pick.lede)}
          </Text>
        </View>
        <MailboxPick rows={pick.rows} hint={pick.hint} onPick={choose} />
      </>
    );
    // the rows are the ways on, so the foot holds the one way out
    foot = (
      <View key="pick" style={styles.actions}>
        <DeclineButton label={pick.cancel} onPress={cancel} accessibilityHint={t`Nothing is connected`} />
      </View>
    );
  } else if (!provider || !words) {
    return null;
  } else if (onIntro && intro) {
    label = intro.title;
    body = (
      <>
        <View style={styles.head}>
          <Handoff provider={provider.id} name={provider.name} />
          {heading(intro.title)}
        </View>

        <View style={styles.facts}>
          {intro.facts.map((fact) => (
            <View key={fact.key} style={styles.fact}>
              <View style={[styles.factMark, { backgroundColor: c.bg.sheetWell }]} accessible={false} importantForAccessibility="no-hide-descendants">
                <SymbolView name={FACT_SYMBOLS[fact.key]} size={16} weight="medium" tintColor={c.text.secondary} />
              </View>
              <Text variant="body" lineBreakStrategyIOS="push-out" style={styles.factText}>
                {lastWordsTogether(fact.text)}
              </Text>
            </View>
          ))}
          {intro.named ? (
            <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.named}>
              {lastWordsTogether(intro.named)}
            </Text>
          ) : null}
        </View>
      </>
    );
    foot = (
      <View key="intro" style={styles.actions}>
        <Button
          label={intro.go}
          onPress={() => {
            if (sameTap()) return;
            steppedAt.current = Date.now();
            setStep("level");
          }}
          haptic="select"
          testID="connect-intro-go"
        />
        <DeclineButton label={intro.cancel} onPress={cancel} accessibilityHint={t`Nothing is connected`} />
      </View>
    );
  } else {
    label = words.title;
    body = (
      <>
        <View style={styles.head}>
          <ProviderPlate provider={provider.id} name={provider.name} />
          {heading(words.title)}
          <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
            {lastWordsTogether(words.lede)}
          </Text>
          {words.before ? (
            <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
              {lastWordsTogether(words.before)}
            </Text>
          ) : null}
        </View>

        <View style={styles.choose}>
          <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.chooseTitle}>
            {words.choose}
          </Text>
          <View role="radiogroup" aria-label={words.choose} style={[styles.choices, { backgroundColor: c.bg.sheetWell, borderColor: c.border.subtle }]}>
            {provider.levels.map((l, i) => {
              const choice = levelChoice(l, provider.mail, provider.levels, provider.id);
              return (
                <Fragment key={l}>
                  {i > 0 ? <View style={[styles.hairline, { backgroundColor: c.separator }]} /> : null}
                  <LevelChoice
                    title={choice.title}
                    line={choice.line}
                    selected={l === level}
                    onPress={() => {
                      // the second tap of a double tap on a mailbox's row never changes the level
                      if (sameTap()) return;
                      if (l !== level) haptic("select");
                      setLevel(l);
                    }}
                  />
                </Fragment>
              );
            })}
          </View>
          <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.small}>
            {lastWordsTogether(words.small)}
          </Text>
        </View>
      </>
    );
    foot = (
      <View key="level" style={styles.actions}>
        <Button label={words.go} onPress={go} haptic="commit" disabled={unavailable} accessibilityHint={words.goHint} testID="connect-go" />
        {/* the decline is smaller and lighter than the act, and no haptic: closing the sheet changes nothing */}
        <DeclineButton label={words.cancel} onPress={cancel} accessibilityHint={t`Nothing is connected`} />
      </View>
    );
  }

  return (
    // its own scroll (a ref for the dev's `?y=end`), capped by the sheet: at accessibility sizes the sheet is taller than the screen, so the
    // answers are its foot, which stays in view above the scroll
    <DetailSheet label={label} leaving={leaving} onDismiss={cancel} maxWidth={layout.onboardingColumn + PAD_X * 2} scroll={false} foot={foot}>
      <ScrollView ref={scroll} {...devScroll} alwaysBounceVertical={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheet}>
        {body}
      </ScrollView>
    </DetailSheet>
  );
}

const FACT_SYMBOLS = {
  keeps: { ios: "lock", android: "lock", web: "lock" },
  asks: { ios: "hand.raised", android: "front_hand", web: "front_hand" },
  through: { ios: "arrow.left.arrow.right", android: "swap_horiz", web: "swap_horiz" },
} as const;

const HANDOFF = 56;
/** How soon after a step changed a press on the next one is the same double tap (ms). */
const DOUBLE_TAP_MS = 400;

/** Who is in the connection, left to right: Sylo, Composio, the app. Decorative: the title says it. */
function Handoff({ provider, name }: { provider: string; name: string }) {
  const { colors, isDark } = useTheme();
  const ink = colors.text.tertiary;
  return (
    <View style={styles.handoff} accessible={false} importantForAccessibility="no-hide-descendants" aria-hidden>
      <View
        style={[
          styles.handoffTile,
          { backgroundColor: isDark ? colors.bg.sheetWell : "#FFFFFF", borderColor: isDark ? "rgba(255,255,255,.14)" : "rgba(0,0,0,.12)" },
        ]}
      >
        {/* the person's own Sylo, as everywhere else it appears (a still: nothing moves on a consent sheet), not the brand's shield */}
        <SyloPresence size={44} mood="idle" live={false} moving={false} glow={false} ring="none" accessibilityLabel="" />
      </View>
      <SymbolView name={{ ios: "arrow.left.arrow.right", android: "swap_horiz", web: "swap_horiz" }} size={16} tintColor={ink} />
      <View style={[styles.handoffTile, { borderColor: isDark ? "rgba(255,255,255,.14)" : "rgba(0,0,0,.12)" }]}>
        <Image source={COMPOSIO_LOGO.source} contentFit="contain" accessible={false} style={styles.handoffImage} />
      </View>
      <SymbolView name={{ ios: "arrow.left.arrow.right", android: "swap_horiz", web: "swap_horiz" }} size={16} tintColor={ink} />
      <ProviderPlate provider={provider} name={name} size={HANDOFF} />
    </View>
  );
}

/** One level of the choice (a radio group's member): its name, what it adds, and a check on the chosen one. */
function LevelChoice({ title, line, selected, onPress }: { title: string; line?: string; selected: boolean; onPress: () => void }) {
  const { colors, isDark } = useTheme();
  const [hovered, setHovered] = useState(false);
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressLarge"
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      accessibilityLabel={line ? `${title}. ${line}` : title}
      onHoverIn={FINE_POINTER ? () => setHovered(true) : undefined}
      onHoverOut={FINE_POINTER ? () => setHovered(false) : undefined}
      style={[styles.choice, INSET_RING]}
      containerStyle={hovered ? { backgroundColor: isDark ? colors.bg.surfaceRaised : colors.bg.muted } : undefined}
    >
      <View style={styles.choiceText}>
        <Text variant="body">{title}</Text>
        {line ? (
          <Text variant="footnote" color="secondary">
            {line}
          </Text>
        ) : null}
      </View>
      {/* the check's room is kept on every row, so choosing never rewraps the words beside it */}
      <View style={styles.check}>
        {selected ? (
          <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={17} weight="semibold" tintColor={colors.accent.text} />
        ) : null}
      </View>
    </PressableScale>
  );
}

/** Web: the keyboard ring sits inside the row (the card's rounded clip would cut it away), as Settings rows. */
const INSET_RING = WEB ? ({ outlineOffset: -3 } as object) : null;

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: PAD_X, paddingTop: 4, paddingBottom: 20, gap: 20 },
  head: { gap: 8 },
  handoff: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 8 },
  handoffTile: {
    width: HANDOFF,
    height: HANDOFF,
    borderRadius: Math.round(HANDOFF * 0.26),
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  handoffImage: { width: HANDOFF, height: HANDOFF },
  facts: { gap: 16 },
  fact: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  factMark: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", marginTop: -1 },
  factText: { flex: 1 },
  named: { marginTop: 4 },
  // the title takes focus to be read when the step changes, not to show a ring: nothing can be done with it
  title: WEB ? ({ marginTop: 8, outlineStyle: "none" } as object) : { marginTop: 8 },
  choose: { gap: 8 },
  // on the choices' inner edge, as a Settings group's heading and note
  chooseTitle: { marginHorizontal: 14 },
  choices: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden" },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: 16 },
  choice: { flexDirection: "row", alignItems: "center", minHeight: 52, paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  choiceText: { flex: 1, gap: 2 },
  check: { width: 20, alignItems: "center" },
  small: { marginHorizontal: 14 },
  actions: { gap: 10 },
});
