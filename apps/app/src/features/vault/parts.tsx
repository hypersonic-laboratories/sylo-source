/**
 * The Vault's pieces, in Settings' language (features/settings/parts: the grouped ground, white cards,
 * 16 pt insets, rows that stack their detail under the title from xxxLarge text).
 *
 *   <VaultGroup title="Logins" inset={ROW_TEXT}>…rows…</VaultGroup>   // hairlines start at the words
 *   <LoginRow login={l} now={now} hasCode onPress={open} />             // disc · site · account · how it signs in · last used
 *   <ActionRow title="Add a login" onPress={add} />                     // a quiet command (blue, a plus)
 *   <LinkRow title="Sites it never signs in to" onPress={go} />          // a way to another page
 *   <FactRow label="Expires" value="08/28" />
 *   <SecretRow label="Password" masked="••••••••" secret={useSecret(…)} />          // a login's: shown, never copied
 *   <SecretRow label="Number" masked="···· 4242" secret={useSecret(…)} onCopied={…} />  // a card's: Copy too
 *   <ClaimNote />                                                        // "Filled from your Vault. The model never sees it."
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { Children, Fragment, isValidElement, memo, type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { Easing, LayoutAnimationConfig, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { copyLabel, copyName, copyRoom } from "@/core/platform/copy-feedback";
import { noPaint } from "@/core/ui/no-paint";
import { announce, distance, ms, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { STACK_AT } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, lastWordsTogether, PressableScale, SwapWords, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { CodeTop } from "./CodeTop";
import type { CodesPhase } from "./codes-unlock";
import { loginTag, usedLine } from "./format";
import { SiteIcon } from "./SiteIcon";
import type { VaultCode, VaultLogin } from "./types";
import { groupCode, useTabCode } from "./useCode";
import type { useSecret } from "./useSecret";

/** Web: the keyboard ring sits inside a row (the card's rounded clip would cut it away), as Settings rows. */
const INSET_RING = Platform.OS === "web" ? ({ outlineOffset: -3 } as object) : null;

/** Where a row's words start after its 40 pt disc (16 + 40 + 12): the hairlines start there too. */
export const ROW_TEXT = 16 + 40 + 12;

/** Our privacy wording for the Vault, verbatim. */
export const claim = (): string => t`Filled from your Vault. The model never sees it.`;

/** A card of rows with an optional heading above and a note below; hairlines start at `inset`. */
export function VaultGroup({ title, note, inset = 16, children }: { title?: string; note?: string; inset?: number; children: ReactNode }) {
  const { colors } = useTheme();
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View style={styles.group}>
      {title ? (
        <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.groupTitle}>
          {title}
        </Text>
      ) : null}
      <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
        {rows.map((r, i) => (
          <Fragment key={r.key ?? i}>
            {i > 0 ? <View style={[styles.hairline, { marginStart: inset, backgroundColor: colors.separator }]} /> : null}
            {r}
          </Fragment>
        ))}
      </View>
      {note ? (
        <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.groupNote}>
          {lastWordsTogether(note)}
        </Text>
      ) : null}
    </View>
  );
}

/** A saved login: the site's letter disc, the site, the account (masked) and when an errand last used it. */
export const LoginRow = memo(function LoginRow({
  login,
  now,
  hasCode = false,
  onOpen,
}: {
  login: VaultLogin;
  now: number;
  hasCode?: boolean;
  /** Given the login's id, so one function serves every row and a row draws again only when its own login changes. */
  onOpen: (id: string) => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const used = usedLine(login.lastUsed, now);
  // every login says how it signs in beside its account, and that it has an authenticator code
  const who = [login.account, loginTag(login, hasCode)].filter(Boolean).join(" · ");
  const domain = login.site.domain;
  const rowName = t`${domain}, ${who}. ${used}`;
  // the disc rides the site's line (centred on it), however large the words get
  const discTop = Math.max(0, (typeScale.body.lineHeight * fontScale - 40) / 2);
  return (
    <PressableScale
      onPress={() => onOpen(login.id)}
      pressScale="pressLarge"
      accessibilityRole="link"
      accessibilityLabel={rowName}
      accessibilityHint={t`Opens the login`}
      style={[styles.loginRow, INSET_RING]}
    >
      <SiteIcon domain={login.site.domain} size={40} style={{ marginTop: discTop }} />
      <View style={styles.flex}>
        {/* whole words: a site or an account is never broken mid-domain at large sizes */}
        <Text variant="body" wholeWords numberOfLines={1}>
          {login.site.domain}
        </Text>
        {/* two lines: "Password, authenticator code" beside a masked account is longer than a phone's width */}
        <Text variant="footnote" color="secondary" wholeWords numberOfLines={2} style={styles.tabular}>
          {who}
        </Text>
        <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(used)}
        </Text>
      </View>
      <SymbolView
        name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
        size={13}
        weight="semibold"
        tintColor={colors.text.tertiary}
        style={styles.chevron}
      />
    </PressableScale>
  );
});

/**
 * An authenticator code your Vault keeps: the site's icon, the site and whose it is. While the Codes tab is unlocked (`open`: one check for every
 * code on the tab, crypto objects spec, rule 229), the current code with a line that drains until it changes; a tap on the code or Copy copies it.
 * Remove is a quiet word under the code and asks once more in place, then removes it on every device; its key is never on this screen, only the
 * code of the moment.
 */
export function CodeRow({ code, open, onRemove }: { code: VaultCode; open: boolean; onRemove: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const fontScale = useFontScale();
  const stacked = fontScale >= STACK_AT;
  const [sure, setSure] = useState(false);
  const domain = code.site.domain;
  const shownCode = useTabCode(code.id, open);
  const on = shownCode.on;
  // a Remove asked for stays asked only while its code is on screen: hidden (the tab locked), it starts unasked again
  useEffect(() => {
    if (on === null) setSure(false);
  }, [on]);
  // the code stays on one line: its size follows the font scale (capped), then shrinks until "123 456" fits the row beside the card's padding
  const codeLength = on?.code.length ?? 6;
  const codeBase = (codeLength > 6 ? 32 : 40) * Math.min(fontScale, 1.4);
  const codeSize = Math.max(20, Math.floor(Math.min(codeBase, (windowWidth - 116) / ((codeLength + 1) * 0.66))));
  const account = code.account;
  const copy = async () => {
    // a refused copy is said by the copy itself (core/platform/use-copy), and its button's name follows the word it shows
    if (await shownCode.copy()) announce(t`Code copied. Clears in 1 minute.`);
  };
  return (
    <View style={[styles.codeRow, INSET_RING]} accessible={false}>
      <CodeTop
        stacked={stacked}
        disc={<SiteIcon domain={code.site.domain} size={40} />}
        label={t`Authenticator code for ${domain}, ${account}`}
        title={
          <>
            {/* a site is one word: it is never broken inside, and one that is too long for its line ends in "…" */}
            <Text variant="body" wholeWords numberOfLines={1}>
              {code.site.domain}
            </Text>
            <Text variant="footnote" color="secondary" wholeWords numberOfLines={1} style={styles.tabular}>
              {code.account}
            </Text>
          </>
        }
        actions={null}
      />
      {on ? (
        <View style={styles.codeBody} {...noPaint}>
          <View style={styles.codeLine}>
            <PressableScale
              onPress={() => void copy()}
              haptic="commit"
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={t`Code, ${spoken(on.code)}`}
              accessibilityHint={t`Copies it`}
              containerStyle={styles.flex}
            >
              <Text
                variant="mono.words"
                selectable={false}
                // sized here from the font scale (capped); the text style's own scaling would multiply it a second time
                maxFontSizeMultiplier={1}
                numberOfLines={1}
                // the row beside the Copy pill is narrower than the window formula can know (the avatar indent): shrink to fit rather than ellipsize
                adjustsFontSizeToFit
                minimumFontScale={0.5}
                style={[
                  styles.tabular,
                  styles.codeDigits,
                  {
                    fontSize: codeSize,
                    lineHeight: Math.round(codeSize * 1.2),
                  },
                ]}
              >
                {groupCode(on.code)}
              </Text>
            </PressableScale>
            <PressableScale
              onPress={() => void copy()}
              haptic="commit"
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={copyName(shownCode.copyPhase, t`the ${domain} code`)}
              accessibilityHint={t`Cleared from the clipboard after a minute`}
              style={[styles.copyPill, { backgroundColor: colors.accent.subtle }]}
            >
              <SwapWords
                words={copyLabel(shownCode.copyPhase, t`Copy`)}
                room={copyRoom(t`Copy`)}
                render={(words) => (
                  <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
                    {words}
                  </Text>
                )}
              />
            </PressableScale>
          </View>
          <View style={styles.codeFoot}>
            <View style={styles.flex}>
              <CodeCountdown key={on.ends} ends={on.ends} period={on.period} />
            </View>
            {/* removing is rare and final: a quiet word under the code, asked twice, never a link on every row */}
            <PressableScale
              onPress={() => (sure ? onRemove() : setSure(true))}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={sure ? t`Remove the ${domain} authenticator code now` : t`Remove the ${domain} authenticator code`}
              style={styles.remove}
            >
              <Text variant="footnote" style={{ color: sure ? colors.status.dangerText : colors.text.tertiary }}>
                {sure ? t`Remove from every device?` : t`Remove`}
              </Text>
            </PressableScale>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The codes' one prompt (./codes-unlock.ts): locked, a lock, one line and Unlock codes; open, one quiet line that says how long and Lock. Never a
 * button on every row. `compact` is a login's own page: one line and Show, under its code.
 */
export function CodesPrompt({
  phase,
  line,
  compact,
  onUnlock,
  onLock,
}: {
  phase: CodesPhase;
  line: string | null;
  compact?: boolean;
  onUnlock: () => void;
  onLock: () => void;
}) {
  const { colors } = useTheme();
  useLanguageUpdates();
  const checking = phase === "checking";
  const said = line ? (
    <Text variant="footnote" color="danger" align={compact ? undefined : "center"} accessibilityRole="alert">
      {line}
    </Text>
  ) : null;
  if (phase === "open" || compact) {
    const open = phase === "open";
    return (
      <View style={compact ? styles.codesCompact : styles.codesOpen}>
        <View style={styles.codesOpenLine}>
          <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out" style={styles.flex}>
            {open ? (compact ? t`Shows until you leave this page.` : t`Codes show until you leave this tab.`) : t`Check it’s you to show the code.`}
          </Text>
          <PressableScale
            onPress={open ? onLock : onUnlock}
            disabled={checking}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={open ? t`Lock codes` : t`Show the code`}
            accessibilityHint={open ? undefined : t`Asks it’s you, then shows the current code`}
            accessibilityState={{ busy: checking }}
            style={styles.remove}
          >
            {checking ? (
              <ActivityIndicator size="small" color={colors.text.secondary} />
            ) : (
              <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
                {open ? t`Lock` : t`Show`}
              </Text>
            )}
          </PressableScale>
        </View>
        {said}
      </View>
    );
  }
  return (
    <View style={[styles.codesLocked, { backgroundColor: colors.bg.surface }]}>
      <View style={[styles.codesLock, { backgroundColor: colors.accent.subtle }]}>
        <SymbolView name={{ ios: "lock.fill", android: "lock", web: "lock" }} size={22} tintColor={colors.accent.solid} />
      </View>
      <Text variant="headline" align="center" accessibilityRole="header">
        Your codes are locked
      </Text>
      <Text variant="subheadline" color="secondary" align="center" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(t`Check it’s you once to see every code. They lock again when you leave this tab.`)}
      </Text>
      <Button
        label={t`Unlock codes`}
        variant="accent"
        size="compact"
        loading={checking}
        disabled={checking}
        haptic="commit"
        accessibilityHint={t`Asks it’s you, then shows every code`}
        onPress={onUnlock}
        style={styles.unlockButton}
      />
      {said}
    </View>
  );
}

/** The digits one by one, so a screen reader says each. */
const spoken = (digits: string): string => digits.split("").join(" ");

/** How long until the code changes: a line that drains over the step, and the seconds in words. */
function CodeCountdown({ ends, period }: { ends: number; period: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil((ends - Date.now()) / 1000)));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, Math.ceil((ends - Date.now()) / 1000))), 1000);
    return () => clearInterval(t);
  }, [ends]);
  const remaining = Math.max(0, ends - Date.now());
  const p = useSharedValue(Math.min(1, remaining / (period * 1000)));
  useEffect(() => {
    p.set(withTiming(0, { duration: ms(remaining), easing: Easing.linear }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p]);
  const at = useAnimatedStyle(() => ({ transform: [{ scaleX: p.get() }] }));
  return (
    <View>
      <View style={[styles.codeDrainSlot, { backgroundColor: colors.accent.subtle }]}>
        <Animated.View style={[styles.codeDrain, { backgroundColor: left <= 5 ? colors.status.dangerText : colors.accent.solid }, at]} />
      </View>
      <Text variant="footnote" color="tertiary" style={styles.tabular}>
        {left <= 1 ? t`Changing now` : t`Changes in ${left} s`}
      </Text>
    </View>
  );
}

/** A quiet command in a list ("Add a login"): blue words after a plus, where the rows' words start. */
export function ActionRow({ title, onPress, hint }: { title: string; onPress: () => void; hint?: string }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={hint}
      style={[styles.actionRow, INSET_RING]}
    >
      <View style={styles.actionGlyph}>
        <SymbolView name={{ ios: "plus.circle.fill", android: "add_circle", web: "add_circle" }} size={22} tintColor={colors.accent.solid} />
      </View>
      <Text variant="body" style={[styles.flex, { color: colors.accent.text }]}>
        {title}
      </Text>
    </PressableScale>
  );
}

/** A quiet way to another page: its words, what it holds on the right if that helps ("3 of 9"), and a chevron. */
export function LinkRow({ title, detail, onPress }: { title: string; detail?: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressLarge"
      accessibilityRole="link"
      accessibilityLabel={detail === undefined ? title : `${title}, ${detail}`}
      style={[styles.linkRow, INSET_RING]}
    >
      <Text variant="body" style={styles.flex}>
        {title}
      </Text>
      {detail === undefined ? null : (
        <Text variant="body" color="secondary" style={styles.linkDetail}>
          {detail}
        </Text>
      )}
      <SymbolView
        name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
        size={13}
        weight="semibold"
        tintColor={colors.text.tertiary}
        style={styles.chevron}
      />
    </PressableScale>
  );
}

/** A fact: its name on the left, its value on the right (under it from xxxLarge text). */
export function FactRow({ label, value, line }: { label: string; value: string; line?: string }) {
  useLanguageUpdates();
  const fontScale = useFontScale();
  const stacked = fontScale >= STACK_AT;
  return (
    <View style={[styles.fact, stacked && styles.factStacked]} accessible accessibilityLabel={line ? t`${label}, ${value}. ${line}` : t`${label}, ${value}`}>
      <View style={stacked ? null : styles.factLabel}>
        <Text variant="body">{label}</Text>
        {line ? (
          <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
            {lastWordsTogether(line)}
          </Text>
        ) : null}
      </View>
      <Text variant="body" color="secondary" wholeWords style={[styles.tabular, stacked ? styles.factValueStacked : styles.factValue]}>
        {value}
      </Text>
    </View>
  );
}

/**
 * A secret's row: its name, the masked value (or the secret, for its moment, with a line that drains
 * as its time runs out), and Show / Hide, and Copy where `onCopied` is given (a card's number; a
 * login's password is never copied). A failed check is said under it.
 */
export function SecretRow({
  label,
  masked,
  secret,
  onCopied,
  mono = true,
  format = (v) => v,
}: {
  label: string;
  masked: string;
  secret: ReturnType<typeof useSecret>;
  onCopied?: () => void;
  mono?: boolean;
  /** How the secret reads while shown (a card number in the card's own groups). */
  format?: (secret: string) => string;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  const stacked = fontScale >= STACK_AT;
  const shown = secret.phase === "shown" && !!secret.value;
  const travel = reduced ? 0 : distance.micro;
  const shownValue = shown ? format(secret.value!) : "";
  const what = label.toLowerCase();
  const seconds = secret.showMs / 1000;
  const copy = async () => {
    if (await secret.copy()) onCopied?.();
  };
  return (
    <View style={styles.secret} {...noPaint}>
      <View style={[styles.secretMain, stacked && styles.secretStacked]}>
        <View style={styles.flex}>
          <Text variant="footnote" color="secondary">
            {label}
          </Text>
          <LayoutAnimationConfig skipEntering>
            <Animated.View key={shown ? `shown-${secret.shownKey}` : "masked"} entering={swapEnter(travel)} exiting={swapExit(travel)}>
              {/* whole words: a password is never broken mid-word ("lantern-5 / 8"); a card number breaks between its groups */}
              <Text
                variant={mono ? "mono.words" : "body"}
                wholeWords
                selectable={false}
                accessibilityLabel={shown ? t`${label}, ${shownValue}` : t`${label}, hidden`}
                style={[styles.tabular, !shown && { color: colors.text.secondary }]}
              >
                {shown ? format(secret.value!) : masked}
              </Text>
            </Animated.View>
          </LayoutAnimationConfig>
        </View>
        <View style={styles.secretActions}>
          <PressableScale
            onPress={shown ? secret.hide : () => void secret.show()}
            disabled={secret.phase === "checking"}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={shown ? t`Hide ${what}` : t`Show ${what}`}
            accessibilityHint={shown ? undefined : t`Asks it’s you, then shows it for ${seconds} seconds`}
            accessibilityState={{ busy: secret.phase === "checking" }}
            style={styles.textButton}
          >
            {secret.phase === "checking" ? (
              <ActivityIndicator size="small" color={colors.text.secondary} />
            ) : (
              <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
                {shown ? t`Hide` : t`Show`}
              </Text>
            )}
          </PressableScale>
          {onCopied ? (
            <PressableScale
              onPress={() => void copy()}
              disabled={secret.phase === "checking"}
              haptic="commit"
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={copyName(secret.copyPhase, what)}
              accessibilityHint={t`Cleared from the clipboard after a minute`}
              style={styles.textButton}
            >
              <SwapWords
                words={copyLabel(secret.copyPhase, t`Copy`)}
                room={copyRoom(t`Copy`)}
                render={(words) => (
                  <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
                    {words}
                  </Text>
                )}
              />
            </PressableScale>
          ) : null}
        </View>
      </View>
      {/* its time, visible: a hairline that drains while it's shown (never the only cue: the page says it in words) */}
      <View style={styles.drainSlot}>{shown ? <Drain key={secret.shownKey} ms={secret.showMs} /> : null}</View>
      {secret.error ? (
        <View style={styles.error}>
          <SymbolView
            name={{ ios: "exclamationmark.circle.fill", android: "error", web: "error" }}
            size={14}
            tintColor={colors.status.dangerText}
            style={{ marginTop: Math.max(0, (typeScale.footnote.lineHeight * fontScale - 14) / 2) }}
          />
          <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.flex}>
            {secret.error}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** A hairline that drains from its end over `ms` (transform only, on the UI thread). */
function Drain({ ms: total }: { ms: number }) {
  const { colors } = useTheme();
  const p = useSharedValue(1);
  useEffect(() => {
    p.set(withTiming(0, { duration: ms(total), easing: Easing.linear }));
  }, [p, total]);
  const at = useAnimatedStyle(() => ({ transform: [{ scaleX: p.get() }] }));
  return <Animated.View style={[styles.drain, { backgroundColor: colors.accent.solid }, at]} />;
}

/** Our privacy line, with the lock (as the chat's Vault cards carry it); `text` for a form ("Your password goes only into your Vault. …"). */
export function ClaimNote({ text = claim(), style }: { text?: string; style?: object }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fontScale = useFontScale();
  return (
    <View style={[styles.claim, style]} accessible accessibilityLabel={text}>
      {/* the lock grows with the words (a 12 pt speck beside AX5 text), on their first line */}
      <SymbolView
        name={{ ios: "lock.fill", android: "lock", web: "lock" }}
        size={Math.round(12 * Math.min(fontScale, 2))}
        tintColor={colors.text.tertiary}
        style={{ marginTop: Math.max(0, (typeScale.footnote.lineHeight * fontScale - 12 * Math.min(fontScale, 2)) / 2) }}
      />
      <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.flex}>
        {lastWordsTogether(text)}
      </Text>
    </View>
  );
}

/**
 * What a form says about where the secret goes, before anything is saved: only into the Vault, and Sylo never reads it (the vault records
 * are sealed on the device; AGENTS.md, the credentials rail; docs/architecture/README.md, Cards and Never).
 */
export const goesLogin = (): string => t`Your password goes only into your Vault. Sylo never reads it.`;
export const goesCard = (): string => t`Your card details go only into your Vault. Sylo never reads them.`;
export const goesCode = (): string => t`Your key goes only into your Vault. Sylo never reads it.`;

const styles = StyleSheet.create({
  // a 44 pt target at the row's end
  remove: { minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "flex-end" },
  flex: { flex: 1, minWidth: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  group: { marginTop: 24 },
  groupTitle: { marginHorizontal: 16, marginBottom: 6 },
  groupNote: { marginHorizontal: 16, marginTop: 8 },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  hairline: { height: StyleSheet.hairlineWidth },
  codeRow: { paddingHorizontal: 16, paddingVertical: 12, minHeight: 64 },
  // the actions drop to a line of their own when the domain would otherwise be cut mid-word (a 320 pt screen)
  codeBody: { marginStart: 52, marginTop: 4, gap: 2 },
  codeFoot: { flexDirection: "row", alignItems: "center", gap: 12 },
  // wraps: on a narrow screen, or at a large text size, Copy goes under the code instead of off the card
  codeLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 8 },
  codeDigits: { fontWeight: "600", letterSpacing: 1 },
  loginRow: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 64 },
  // centred on the row (iOS lists), while the disc rides the site's line
  chevron: { alignSelf: "center" },
  linkDetail: { flexShrink: 1, textAlign: "right" },
  linkRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 52 },
  actionRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 52 },
  // the plus sits in the discs' column, so "Add a login" starts where the sites do
  actionGlyph: { width: 40, alignItems: "center" },
  fact: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 12 },
  factStacked: { flexDirection: "column", alignItems: "flex-start", gap: 2 },
  // the label (and its line) takes the room left; the value keeps its own width on the right
  factLabel: { flex: 1, gap: 2 },
  factValue: { flexShrink: 0, maxWidth: "60%", textAlign: "right" },
  // the whole line under the label: `wholeWords` measures the line from this box, never from its own words
  factValueStacked: { alignSelf: "stretch" },
  secret: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10 },
  secretMain: { flexDirection: "row", alignItems: "center", gap: 8 },
  secretStacked: { flexDirection: "column", alignItems: "stretch", gap: 4 },
  secretActions: { flexDirection: "row", alignItems: "center", marginEnd: -8 },
  textButton: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: "center", justifyContent: "center" },
  // the drain's room is kept whether it shows or not, so the row never changes height
  drainSlot: { height: 2, marginTop: 6, overflow: "hidden", borderRadius: 1 },
  drain: { height: 2, borderRadius: 1, transformOrigin: "left center" },
  // the code's own line: thicker than a secret's hairline, on a quiet track so an empty line still reads as a line
  codeDrainSlot: { height: 4, marginTop: 8, overflow: "hidden", borderRadius: 2 },
  codeDrain: { height: 4, borderRadius: 2, transformOrigin: "left center" },
  codesOpen: { paddingHorizontal: 16, marginBottom: 4 },
  codesLocked: {
    borderRadius: radius.card,
    borderCurve: "continuous",
    paddingHorizontal: 24,
    paddingVertical: 24,
    alignItems: "center",
    gap: 8,
    marginBottom: 16,
  },
  codesLock: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  unlockButton: { minWidth: 160, marginTop: 8 },
  codesOpenLine: { flexDirection: "row", alignItems: "center", gap: 12 },
  codesCompact: { paddingStart: ROW_TEXT, paddingEnd: 16, paddingBottom: 8 },
  copyPill: { minHeight: 44, minWidth: 72, paddingHorizontal: 16, borderRadius: 22, justifyContent: "center", alignItems: "center" },
  error: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 8 },
  claim: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginHorizontal: 16 },
});
