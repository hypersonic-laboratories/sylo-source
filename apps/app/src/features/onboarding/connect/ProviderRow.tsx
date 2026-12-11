/**
 * The connect screens' rows: a provider to connect, and a connected account. The connect step and Settings → Connectors show the same
 * rows, so the two places read the same. What each row says comes from ./view (or, in onboarding's sample step, from its own store).
 *
 *   ┌──────────────────────────────────────────────┐
 *   │ [G]  Gmail                          Connect  │   ProviderRow, idle: the row is the way to connect
 *   │      Gmail and Google Workspace              │
 *   ├──────────────────────────────────────────────┤
 *   │ [G]  Gmail                                 ◌ │   getting ready: the phase is said on the provider's own line
 *   │      Getting ready…                          │
 *   ├──────────────────────────────────────────────┤
 *   │ [G]  Gmail                            Cancel │   waiting on the provider's page: the row's command ends the wait
 *   │      Waiting for you on Google’s page…       │
 *   ├──────────────────────────────────────────────┤
 *   │ [G]  Gmail                       Disconnect  │   AccountRow: the address, what it allows
 *   │      ✓ you@example.com                       │
 *   │      Read and draft                          │
 *   ├──────────────────────────────────────────────┤
 *   │ [G]  Gmail                                   │   lapsed: both ways on, under the words
 *   │      old@example.com                         │
 *   │      Needs connecting again                  │
 *   │      Connect again   Disconnect              │
 *   └──────────────────────────────────────────────┘
 *   connected (onboarding): the second line becomes the account, "✓ Connected" on the right
 *
 * - The plate is the provider's logo on a tile (./logos: bundled, so the list never waits on a network); one without a logo keeps its
 *   letter on a white tile. Decorative: the row says the name.
 * - One structure in every state (the row and its face never change type), so what changes swaps in
 *   place (the old words leave as the new arrive) and the row keeps its height. Rows there at mount sit still.
 * - From xxxLarge text the state goes under the name (as Settings rows stack), so neither is squeezed.
 * - Assistive tech: a provider's face is one button ("Connect Gmail, Gmail and Google Workspace"); an account's words are one element
 *   ("Gmail, you@example.com, connected. Read and draft") and each of its commands a button named with the account it acts on.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { distance, typeScale, useReducedMotion, useTheme } from "@/design";
import { STACK_AT, TextAction } from "@/features/settings/parts";
import { SiteIcon } from "@/features/vault/SiteIcon";
import { useLanguageUpdates } from "@/i18n/Provider";
import { FINE_POINTER, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { swapEnter, swapExit } from "../swap";
import { siteOf } from "./catalogue/catalogue";
import { logoOf } from "./logos";
import { lookOf } from "./look";
import type { AccountRowView } from "./view";

/** Web: the keyboard ring sits inside the row (the card's rounded clip would cut it away), as Settings rows. */
const INSET_RING = Platform.OS === "web" ? ({ outlineOffset: -3 } as object) : null;

/** The plate's room in a row: 16 in, the 40 plate, 12 to the words (where the hairlines start). */
export const PROVIDER_TEXT_INSET = 16 + 40 + 12;

const CHECK = { ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" } as const;

/**
 * A provider's plate (40, the disc scale beside two lines): its logo on a tile. The tile is white in light and the card's muted grey in dark;
 * a logo that is its own square (Dropbox, Todoist) fills it. A provider with no logo keeps its letter in its own ink on a white tile.
 */
export function ProviderPlate({ provider, name, size = 40 }: { provider: string; name?: string; size?: number }) {
  const { colors, isDark } = useTheme();
  const logo = logoOf(provider);
  const shape = { width: size, height: size, borderRadius: Math.round(size * 0.26) };
  const hidden = { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true } as const;
  if (logo) {
    return (
      <View
        {...hidden}
        style={[styles.plate, shape, logo.bleed ? null : { backgroundColor: isDark ? colors.bg.muted : "#FFFFFF" }, isDark ? styles.rimDark : styles.rim]}
      >
        <Image
          source={isDark && logo.dark ? logo.dark : logo.source}
          contentFit="contain"
          accessible={false}
          style={{ width: size, height: size }}
          cachePolicy="memory-disk"
        />
      </View>
    );
  }
  // an app of the catalogue has no bundled mark: its own icon, asked of its site (a letter until it loads), the same wherever the app is drawn
  const site = siteOf(provider);
  if (site !== undefined) {
    return (
      <View {...hidden} style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <SiteIcon domain={site} size={size} faviconOnly />
      </View>
    );
  }
  const look = lookOf(provider, name);
  return (
    <View {...hidden} style={[styles.plate, shape, styles.letterTile, isDark ? styles.rimDark : styles.rim]}>
      <Text
        variant="headline"
        maxFontSizeMultiplier={1}
        style={{ color: look.ink, fontSize: Math.round(size * 0.5), lineHeight: Math.round(size * 0.62), fontWeight: "700" }}
      >
        {look.letter}
      </Text>
    </View>
  );
}

type Props = {
  provider: string;
  /** The provider's name: the plate's fallback letter, and the title unless `title` says otherwise. */
  name: string;
  /** The row's own title: the provider's name. */
  title?: string;
  /** Under the title: what it covers, the phase under way, how the last connection ended, or (onboarding) the connected account. */
  line: string;
  /** Changes when the line's meaning does: the line swaps in place then, and only then. */
  lineKey: string;
  tone?: "secondary" | "danger";
  /**
   * idle: a press connects · busy: under way (a spinner) · waiting: nothing can be started now ·
   * connected: onboarding's row once its account is in ("✓ Connected"; Settings lists accounts as their own rows).
   */
  state: "idle" | "busy" | "waiting" | "connected";
  /** The command's words on the right ("Connect", "Try again"). */
  action?: string;
  /** What a screen reader calls the row. */
  label: string;
  hint?: string;
  onConnect: () => void;
  /** The connection under way waits on the provider's page or the person's return: the row's command is Cancel, which ends it alone. */
  onCancel?: () => void;
  /** The wait has been quiet for about a minute (the page may be closed): "Connect again" under the words ends it and begins another. */
  onAgain?: () => void;
};

export function ProviderRow({
  provider,
  name,
  title = name,
  line,
  lineKey,
  tone = "secondary",
  state,
  action,
  label,
  hint,
  onConnect,
  onCancel,
  onAgain,
}: Props) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  const [hovered, setHovered] = useState(false);
  const connected = state === "connected";
  const cancellable = state === "busy" && onCancel !== undefined;
  const busy = state === "busy" && !cancellable;
  const waiting = state === "waiting";
  const stacked = fontScale >= STACK_AT;
  const travel = reduced ? 0 : distance.micro;
  // glyphs and the spinner sit on their line's first line, however large the words get
  const stateLine = Math.round(typeScale.subheadline.lineHeight * fontScale);

  const end = (
    <View style={stacked ? styles.endStacked : styles.end}>
      <LayoutAnimationConfig skipEntering>
        <Animated.View
          key={connected ? "connected" : busy ? "busy" : cancellable ? "cancel" : action}
          entering={swapEnter(travel)}
          exiting={swapExit(travel)}
          style={styles.state}
        >
          {connected ? (
            <>
              <View style={[styles.mark, { height: stateLine }]}>
                <SymbolView name={CHECK} size={15} tintColor={colors.status.successText} />
              </View>
              <Text variant="subheadline" color="secondary">
                <Trans>Connected</Trans>
              </Text>
            </>
          ) : busy ? (
            // the spinner alone on the right: the phase is said on the provider's own line, so the
            // row never narrows its words (a wider state here wrapped "Google Workspace" and the row grew)
            <View style={[styles.mark, styles.spinner, { height: stateLine }]}>
              <ActivityIndicator size="small" color={colors.text.secondary} />
            </View>
          ) : (
            <Text variant="subheadline.strong" style={{ color: waiting ? colors.text.disabled : colors.accent.text }}>
              {cancellable ? t`Cancel` : (action ?? t`Connect`)}
            </Text>
          )}
        </Animated.View>
      </LayoutAnimationConfig>
    </View>
  );

  const again = cancellable ? onAgain : undefined;
  return (
    <View>
      <View style={styles.row}>
        <PressableScale
          onPress={cancellable ? onCancel : onConnect}
          disabled={connected || busy || waiting}
          haptic="commit"
          pressScale="pressLarge"
          accessibilityRole={connected ? undefined : "button"}
          accessibilityLabel={cancellable ? `${label}. Cancel` : label}
          accessibilityHint={cancellable ? t`Stops waiting. Nothing is connected.` : connected || busy ? undefined : hint}
          // connected is a fact, not an unavailable button: no "dimmed"
          accessibilityState={{ busy, disabled: !connected && (busy || waiting) }}
          aria-busy={busy}
          // a pointer over a row it can press lights it a step, as a Settings row does (the card clips the fill to its corners)
          onHoverIn={FINE_POINTER ? () => setHovered(true) : undefined}
          onHoverOut={FINE_POINTER ? () => setHovered(false) : undefined}
          containerStyle={[
            styles.faceHit,
            hovered && !(connected || busy || waiting) ? { backgroundColor: isDark ? colors.bg.surfaceRaised : colors.bg.muted } : null,
          ]}
          style={[styles.face, stacked && styles.faceStacked, INSET_RING]}
        >
          {/* stacked (large text), the plate rides the name's line instead of floating mid-row */}
          <View style={stacked ? { marginTop: Math.max(0, (typeScale.body.lineHeight * fontScale - 40) / 2) } : null}>
            <ProviderPlate provider={provider} name={name} />
          </View>
          <View style={styles.text}>
            <Text variant="body">{title}</Text>
            {line ? (
              <LayoutAnimationConfig skipEntering>
                <Animated.View key={lineKey} entering={swapEnter(travel)} exiting={swapExit(travel)} style={styles.sub}>
                  {/* whole words: an account is never broken mid-domain ("arbourst / udio.com") */}
                  <Text variant="footnote" color={tone} wholeWords style={[styles.subText, connected && styles.tabular]}>
                    {line}
                  </Text>
                </Animated.View>
              </LayoutAnimationConfig>
            ) : null}
            {stacked ? end : null}
          </View>
          {stacked ? null : end}
        </PressableScale>
      </View>
      {again ? (
        <View style={styles.commandsUnder}>
          <TextAction
            label={t`Connect again`}
            name={`Connect ${name} again`}
            hint={t`Ends the wait, asks what it may do, then opens the sign-in`}
            onPress={again}
            under
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * A connected account in Settings → Connectors: whose it is, its address, what it allows (or that it needs connecting again, or that it
 * is being disconnected), and its commands. Disconnect opens the question first (the caller's `onDisconnect`); it never removes by itself.
 */
export function AccountRow({
  row,
  onDisconnect,
  onReconnect,
  onPermissions,
  bare = false,
}: {
  row: AccountRowView;
  /** In a provider's own detail, where the logo and name are already above: no plate, and the address is the title. */
  bare?: boolean;
  onDisconnect: () => void;
  onReconnect?: () => void;
  /** Opens what your Sylo may do through it, class by class; absent where that can't be changed. */
  onPermissions?: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  const travel = reduced ? 0 : distance.micro;
  const removing = row.state === "removing";
  const again = row.reconnect ? onReconnect : undefined;
  // two commands, or large text: they go under the words, on their edge, so neither is squeezed beside the address
  const permissions = row.state === "connected" && !row.held ? onPermissions : undefined;
  const under = !row.held && (!!again || !!permissions || fontScale >= STACK_AT);
  const whose = `${row.name}, ${row.address}`;
  // a browser's account is only listed: nothing about it can be changed or removed from here
  const commands = row.held ? null : (
    <View style={under ? [styles.commandsUnder, bare && styles.commandsUnderBare] : styles.commands}>
      {again ? (
        <TextAction
          label={t`Connect again`}
          name={t`Connect ${whose} again`}
          hint={t`Asks what it may do, then opens the sign-in`}
          onPress={again}
          // one connection at a time: while another is under way this waits, as the providers' rows do
          disabled={row.waiting}
          under={under}
        />
      ) : null}
      {permissions ? (
        <TextAction label={t`Permissions`} name={t`What your Sylo may do with ${whose}`} hint={t`Each one on or off`} onPress={permissions} under={under} />
      ) : null}
      <TextAction label={t`Disconnect`} name={t`Disconnect ${whose}`} hint={t`Asks first`} onPress={onDisconnect} busy={removing} under={under} />
    </View>
  );
  return (
    <View style={[styles.row, under && styles.rowStacked]}>
      <View style={[styles.face, under ? styles.faceStacked : [styles.faceHit, styles.faceBeside]]} accessible accessibilityLabel={row.label}>
        {bare ? null : (
          <View style={under ? { marginTop: Math.max(0, (typeScale.body.lineHeight * fontScale - 40) / 2) } : null}>
            <ProviderPlate provider={row.provider} name={row.name} />
          </View>
        )}
        <View style={styles.text}>
          {bare ? null : <Text variant="body">{row.name}</Text>}
          <View style={[styles.sub, styles.subCentred]}>
            {row.state === "connected" ? (
              // the check says "connected" beside the account (never by colour alone: the label says it too)
              <View style={styles.mark}>
                <SymbolView name={CHECK} size={bare ? 15 : 13} tintColor={colors.status.successText} />
              </View>
            ) : null}
            {/* whole words: an address is never broken mid-domain, and never cut short */}
            <Text variant={bare ? "body" : "footnote"} color={bare ? "primary" : "secondary"} wholeWords style={[styles.subText, styles.tabular]}>
              {row.address}
            </Text>
          </View>
          <LayoutAnimationConfig skipEntering>
            <Animated.View key={row.line} entering={swapEnter(travel)} exiting={swapExit(travel)} style={styles.sub}>
              <Text variant="footnote" color={row.tone} style={styles.subText}>
                {row.line}
              </Text>
            </Animated.View>
          </LayoutAnimationConfig>
        </View>
      </View>
      {commands}
    </View>
  );
}

const styles = StyleSheet.create({
  plate: { borderCurve: "continuous", alignItems: "center", justifyContent: "center", overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  letterTile: { backgroundColor: "#FFFFFF" },
  // its own hairline rim, so a tile holds its edge on a card of its own colour
  rim: { borderColor: "rgba(0,0,0,.12)" },
  rimDark: { borderColor: "rgba(255,255,255,.14)" },
  row: { flexDirection: "row", alignItems: "center" },
  rowStacked: { flexDirection: "column", alignItems: "stretch" },
  faceHit: { flex: 1 },
  // the two lines beside a 40 plate: 22 + 18, with 12 above and below (64 at the default size)
  face: { flexDirection: "row", alignItems: "center", minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  faceStacked: { alignItems: "flex-start" },
  faceBeside: { paddingEnd: 4 },
  text: { flex: 1, minWidth: 0, gap: 2 },
  sub: { flexDirection: "row", alignItems: "flex-start", gap: 4 },
  subCentred: { alignItems: "center" },
  // the rest of the line, whatever the words: `wholeWords` measures the line from this box, so it must
  // not shrink to its own words (it would measure them, cap them smaller, measure again… down to 1×)
  subText: { flex: 1 },
  end: { flexShrink: 0, alignItems: "flex-end" },
  endStacked: { alignItems: "flex-start", marginTop: 4 },
  state: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  mark: { justifyContent: "center" },
  // as wide as "Connect", so the words beside it keep their width in every state
  spinner: { minWidth: 56, alignItems: "flex-end" },
  tabular: { fontVariant: ["tabular-nums"] },
  // beside the words: the command's own words end on the row's 16 pt edge (TextAction pulls its 8 pt of padding back)
  commands: { paddingEnd: 16 },
  // under the words, on their edge
  commandsUnder: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignSelf: "flex-start",
    columnGap: 16,
    marginStart: PROVIDER_TEXT_INSET,
    marginTop: -8,
    marginBottom: 4,
  },
  commandsUnderBare: { marginStart: 16 },
});
