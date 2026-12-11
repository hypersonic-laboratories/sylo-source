/**
 * Appearance (Settings → Appearance; it was Look): how Sylo looks on this device. The same page on a phone, a computer and the web, labels only.
 *
 *          ╭──────────╮
 *          │  ( 🦔 )   │       a live preview: your Sylo at its size, your bubbles in the theme (ChatPreview)
 *          │ ▬▬▬▬▬▬▬▬ │
 *     Morning · 7:45 AM   ━━━○───        on the Sylo sky: the card at any hour, the app unchanged (./SkyTime.tsx)
 *   Mode              ( Light | Dark | Auto | Sky )
 *   Background        ( ∅ ) ( your pictures … ) ( + )        Edit ›  ·  Remove   (./background/BackgroundTiles); greyed while the sky is on
 *   Sidebar and panels  Tint ━━○──  See-through ○────   a computer's, over a picture (./background/PanelsGroup)
 *   Highlight colour  (●) ( ) ( ) ( ) ( ) ( ) ( )     your bubbles, the send arrow and the small accents (design/chatTheme.ts); also in Customize
 *   Avatar size       Small · Medium ✓ · Large · Extra large · Hidden     the top of Chat (features/chat/avatar-size.ts)
 *   Your Sylo         Avatar ›                         which character you see (Customize)
 *   Motion            Match the phone ✓ · Reduced · Full
 *   Reduce transparency                              [  ]  (every glass turns solid)
 *   Keyboard shortcuts (web)                         [✓]  (WCAG 2.1.4: shortcuts can be turned off)
 *
 * The screen is neat, structured and not over-explained. A mode and a background are two choices,
 * so they are two controls: what the app is drawn in, and what is behind it. The Sylo sky is a theme of its own, the Mode control's
 * fourth choice, not a background: it brings its own background and its own light and dark by the hour, so while it is on the background's tiles
 * are greyed (design/appearance.ts `chooseMode`: leaving it brings back what was behind the app before).
 *
 * On the web's two-pane Settings this is a tab of its own, under General (./shell/tabs.ts); on a phone it is a row of Settings.
 *
 * Every choice applies at once: the theme is laid over the tokens where the theme is built (theme.tsx), and native chrome follows the
 * mode in the same tick. All of it stays on this device (state/look.ts, and the mode's own store).
 *
 * Accessibility: the mode is a radio group of three words, the backgrounds a radio group of named tiles, the colours (HighlightColour) a radio group
 * of named circles ("Pink"), the sizes radio rows; on the web each group is one Tab stop and the arrows move the choice.
 */

import { useLingui } from "@lingui/react/macro";
import { useEffect, useId, useMemo, useState } from "react";
import { Platform, StyleSheet, useColorScheme, View } from "react-native";
import { chatTheme, MOTION_CHOICES, type ModeChoice, type Scheme, useChatTheme, useMoreContrast, useTheme, useThemePreference, wantsDark } from "@/design";
import { modeChoiceOf } from "@/design/appearance";
import { type BackdropPhoto, hasLight, useBackdrop } from "@/design/backdrop-store";
import { skyAt } from "@/design/sky";
import { AVATAR_SIZES, type AvatarSize, avatarSize } from "@/features/chat/avatar-size";
import { HAS_TAB_BAR, TABS } from "@/nav/tabs";
import { characterOf } from "@/presence/looks";
import { useLook } from "@/state/look";
import { sentenceCase, useAgentName, useOnboarding } from "@/state/onboarding";
import { Segmented, Text } from "@/ui";
import { avatarLabel } from "./AvatarPicker";
import { BackgroundTiles } from "./background/BackgroundTiles";
import { useKeptBackgrounds } from "./background/keep";
import { PanelsGroup } from "./background/PanelsGroup";
import { ChatPreview, type Peek } from "./ChatPreview";
import { HighlightColour } from "./HighlightColour";
import { useOpenCustomize } from "./openCustomize";
import { ChoiceRow, type Glyph, Group, RadioRows, Row, SettingsPage, ToggleRow } from "./parts";
import { SkyTime } from "./SkyTime";
import { useSettingsShell } from "./shell/context";
import { dateAt } from "./sky-time";
import { avatarSizeWord, highlightWord, LOOK_LINES, motionWord, themeWord } from "./words";

const AVATAR: Glyph = { ios: "face.smiling", android: "mood", web: "mood" };

const SIZES: readonly AvatarSize[] = AVATAR_SIZES.map((s) => s.id);

export function AppearanceScreen() {
  const { t } = useLingui();
  const choice = useThemePreference((s) => modeChoiceOf(s));
  // a picture is on show (chosen and there): a computer's say over how the panels sit on it
  const onPicture = useTheme().background === "photo";
  const chooseMode = useThemePreference((s) => s.chooseMode);
  // the web's two-pane Settings has the shortcuts' switch on its General tab; a narrow window's list has no such row, so it is here
  const wide = useSettingsShell().wide;
  const reduceTransparency = useLook((s) => s.reduceTransparency);
  const motion = useLook((s) => s.motion);
  const keyboardShortcuts = useLook((s) => s.keyboardShortcuts);
  const theme = chatTheme(useChatTheme());
  const size = avatarSize(useLook((s) => s.avatarSize));
  const set = useLook((s) => s.set);
  const name = useAgentName();
  const openCustomize = useOpenCustomize();
  const avatar = useOnboarding((s) => avatarLabel(characterOf(s)));
  const uid = useId();
  // ── the preview's Light | Dark: on Auto with a picture, where the device's mode changes what is shown (its light look, or the picture for dark)
  // the look shown now is the device's own mode's (Auto): the switch starts there, and choosing it again is no peek
  const deviceLook: Scheme = useColorScheme() === "light" ? "light" : "dark";
  const kept = useKeptBackgrounds();
  const onShow = useBackdrop((s) => (s.dev || s.photo?.standIn === true ? null : s.photo));
  const strict = useMoreContrast();
  const [peekAt, setPeekAt] = useState<Scheme | null>(null);
  const peeks = useMemo(() => {
    if (choice !== "system" || !onPicture || onShow === null) return null;
    const asRecord = (id: string | null) => {
      const record = id === null ? undefined : kept.items.find((it) => it.id === id);
      return record === undefined ? null : ({ ...record, uri: "", original: "" } as BackdropPhoto);
    };
    // by day the picture in use, by night the one for dark where there is one: each drawn in the look it is shown in. A picture on show that could
    // not be kept is the one in use whatever the list says, by day and by night (the kept ones don't take its place)
    const loose = onShow.id === undefined;
    const day = loose ? onShow : (asRecord(kept.current) ?? onShow);
    const night = loose ? onShow : (asRecord(typeof kept.dark === "string" ? kept.dark : null) ?? day);
    if (night === day && !hasLight(day, strict)) return null;
    return { light: { look: hasLight(day, strict) ? "light" : "dark", photo: day }, dark: { look: "dark", photo: night } } as Record<Scheme, Peek>;
  }, [choice, onPicture, onShow, kept, strict]);
  const peek = peeks !== null && peekAt !== null && peekAt !== deviceLook ? peeks[peekAt] : null;
  // ── the Sylo sky at another hour, in the preview alone (./SkyTime.tsx); its set (bright or dim) is the one the app draws now, by the device's mode
  const [skyMin, setSkyMin] = useState<number | null>(null);
  const mode = useThemePreference((s) => s.mode);
  const dim = wantsDark(mode, deviceLook === "dark");
  const skyPeek = useMemo(() => (choice === "sky" && skyMin !== null ? skyAt(dateAt(skyMin), { dim }) : null), [choice, skyMin, dim]);
  // another mode: the hour starts afresh at now
  useEffect(() => {
    if (choice !== "sky" && skyMin !== null) setSkyMin(null);
  }, [choice, skyMin]);
  // nothing to peek at any more (another mode, no picture), or the device turned to the look peeked at: the switch starts afresh
  useEffect(() => {
    if (peekAt !== null && (peeks === null || peekAt === deviceLook)) setPeekAt(null);
  }, [peeks, peekAt, deviceLook]);
  return (
    <SettingsPage title={t`Appearance`}>
      <ChatPreview name={sentenceCase(name)} themeName={highlightWord(theme.id)} sizeName={avatarSizeWord(size)} peek={peek} sky={skyPeek} />
      {/* the Sylo sky: the card at any hour of the day, before it comes */}
      {choice === "sky" ? <SkyTime minutes={skyMin} onChange={setSkyMin} /> : null}
      {/* Auto with a picture: its other look (and the picture for dark) seen before the device turns, in the preview alone */}
      {peeks !== null ? (
        <View style={styles.peek}>
          <Segmented<Scheme>
            label={t`Preview`}
            size="compact"
            options={[
              { id: "light", label: themeWord("light") },
              { id: "dark", label: themeWord("dark") },
            ]}
            value={peekAt ?? deviceLook}
            onChange={(look) => setPeekAt(look === deviceLook ? null : look)}
          />
        </View>
      ) : null}
      <View style={styles.mode}>
        <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.modeTitle}>
          {t`Mode`}
        </Text>
        <Segmented<ModeChoice>
          label={t`Mode`}
          options={[
            { id: "light", label: themeWord("light") },
            { id: "dark", label: themeWord("dark") },
            // the phone's or the computer's own setting
            { id: "system", label: t`Auto`, hint: themeWord("system") },
            { id: "sky", label: t`Sky`, hint: t`Sylo sky: changes with the time of day` },
          ]}
          value={choice}
          onChange={chooseMode}
        />
      </View>
      <BackgroundTiles off={choice === "sky"} />
      {Platform.OS === "web" && onPicture ? <PanelsGroup /> : null}
      <Group title={t`Highlight colour`} note={LOOK_LINES.highlight()}>
        <HighlightColour />
      </Group>
      <RadioRows id={`${uid}size`} label={t`Avatar size`} title={t`Avatar size`} values={SIZES} value={size} onChange={(v) => set({ avatarSize: v })}>
        {AVATAR_SIZES.map((s) => (
          <ChoiceRow key={s.id} id={`${uid}size-${s.id}`} title={avatarSizeWord(s.id)} selected={size === s.id} onPress={() => set({ avatarSize: s.id })} />
        ))}
      </RadioRows>
      <Group title={sentenceCase(name)} note={LOOK_LINES.avatarRow(name)}>
        <Row
          icon={AVATAR}
          title={t`Avatar`}
          detail={avatar}
          chevron
          onPress={openCustomize}
          accessibilityHint={t`Opens Customize, where the avatar is picked`}
        />
      </Group>
      <RadioRows
        id={`${uid}motion`}
        label={t`Motion`}
        title={t`Motion`}
        note={LOOK_LINES.motion(name)}
        values={MOTION_CHOICES}
        value={motion}
        onChange={(v) => set({ motion: v })}
      >
        {MOTION_CHOICES.map((m) => (
          <ChoiceRow key={m} id={`${uid}motion-${m}`} title={motionWord(m)} selected={motion === m} onPress={() => set({ motion: m })} />
        ))}
      </RadioRows>
      <Group plain note={LOOK_LINES.reduceTransparency()}>
        <ToggleRow title={t`Reduce transparency`} value={reduceTransparency} onChange={(v) => set({ reduceTransparency: v })} />
      </Group>
      {Platform.OS === "web" && HAS_TAB_BAR && !wide ? (
        <Group plain note={LOOK_LINES.keyboardShortcuts(TABS.length)}>
          <ToggleRow title={t`Keyboard shortcuts`} value={keyboardShortcuts} onChange={(v) => set({ keyboardShortcuts: v })} />
        </Group>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  // the page's own group rhythm (./parts `Group`), for a control that is not a card of rows
  mode: { marginTop: 24, gap: 8 },
  modeTitle: { paddingHorizontal: 16 },
  // the preview's own control, under it and centred, as the editor's Light | Dark sits under its preview
  peek: { marginTop: 12, alignSelf: "center" },
});
