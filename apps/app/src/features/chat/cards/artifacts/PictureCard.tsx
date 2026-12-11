/**
 * PictureCard: a picture Sylo made, in the chat, to look at. It never waits on you: Sylo's work to look at (`shape="card"`, 24).
 *
 *   ╭──────────────────────────────────────╮
 *   │ ┌──────────────────────────────────┐ │
 *   │ │                                  │ │   the picture, in its own proportions from the first frame
 *   │ │                                  │ │
 *   │ └──────────────────────────────────┘ │
 *   │ A purple sunset over rolling hills   ⋯ │   the prompt, and its own menu: Share, Save to Drive
 *   ╰──────────────────────────────────────╯
 *
 * - The size is in the card (its excerpt, rule 911), so the frame is laid out before the WebP arrives: a quiet fill of the same proportions stands in,
 *   and nothing moves when it lands. A tall picture is held to 5:4 tall at most, so it never fills the screen.
 * - The picture is fetched by id and kept (./picture-cache.ts); a card that is drawn again does not ask again. A tap opens it large, to pinch into.
 * - One element for VoiceOver: "Picture, {prompt}", hint "Opens it large"; the ⋯ is its own "More" button.
 *
 * While your Sylo makes it (`state: "making"`, the place a turn's picture step holds: ./picture-making.ts), the same frame, in the shape the step names, holds a
 * field of accent dots that a band of light sweeps (fx/DotField), "Making a picture" at its top left and how far along it likely is at its bottom right, and no
 * caption or menu yet. The picture takes the place in this same card (TurnCards keys a turn's pictures by their order), so it does not Appear again: the image fades
 * in over the dots once its bytes are here (at once with Reduce Motion), and the caption and the menu come with it. VoiceOver reads the frame as a progress bar,
 * "Making a picture", with its percent. With Reduced chosen in the app the dots stand still and the percent still counts.
 *
 *   ╭──────────────────────────────────────╮
 *   │ ┌──────────────────────────────────┐ │
 *   │ │ Making a picture  · · · · · · ·  │ │
 *   │ │ · · · · · · ·:·:·:· · · · · · ·  │ │   the band of light sweeps the dots, corner to corner
 *   │ │ · · · · · · · · · · · · ·  42%   │ │
 *   │ └──────────────────────────────────┘ │
 *   ╰──────────────────────────────────────╯
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import type { SymbolViewProps } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useReducedMotion, useTheme } from "@/design";
import { LocalLightbox } from "@/features/chat/attachments/Lightbox";
import { keepFromChat } from "@/features/library/keep";
import { DotField } from "@/fx/DotField";
import { RollingNumber } from "@/fx/RollingNumber";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { PictureArtifact } from "@/mock/cards/types";
import { GlassIconButton, PressableScale, Text } from "@/ui";
import { Toast } from "@/ui/Toast";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { unbroken } from "../parts";
import type { ArtifactCardProps } from "../props";
import { canShare, sharePicture } from "./documentExport";
import { useFresh } from "./kit";
import { pictureFile, usePictureUri } from "./picture-cache";
import { makingShare } from "./picture-making";
import { type MenuItem, ReaderMenu } from "./ReaderMenu";
import { artifactSource } from "./source";

const NONE = {} as Record<never, ReceiptSpec>;
/** The tallest a picture is drawn, as height over width: 5:4 portrait. */
const TALLEST = 1.25;
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
/** The image's fade in over the dots, ms, and how long the dots stay under it once it has loaded (a little longer, so it never fades over an empty frame). */
const FADE_IN = 280;
const DOTS_LEAVE = 360;
/** How often the percent moves while the picture is made, ms: once a second, so it reads as a count and never as a blur. */
const SHARE_EVERY = 1000;
/** Text in the frame's pills stays within the frame, however large the person's text is. */
const PILL_TEXT_CAP = 1.4;

/** The frame's share of the card's width and its aspect ratio: the picture's own, with a tall one narrowed so its height stays within TALLEST. */
export function frameOf(width: number, height: number): { ratio: number; share: number } {
  const ratio = width / height;
  return { ratio, share: Math.min(1, ratio * TALLEST) };
}

export function PictureCard({ turn, artifact: picture, at }: ArtifactCardProps<PictureArtifact>) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fresh = useFresh(at);
  const [note, setNote] = useState<string | null>(null);
  const [large, setLarge] = useState(false);
  const reduced = useReducedMotion();
  const gone = picture.state === "gone";
  const making = picture.state === "making";
  // nothing is asked for before the picture exists: a place being made has no body
  const view = usePictureUri(
    {
      id: picture.id,
      ...(picture.version === undefined ? null : { version: picture.version }),
      ...(picture.body === undefined ? null : { body: picture.body }),
    },
    !gone && !making,
  );
  const { ratio, share } = frameOf(picture.width, picture.height);
  const canOpen = view.uri !== undefined && !gone && !making;
  // this card held the place while the picture was made: the dots stay until the image has faded in over them
  const [cameFromMaking, setCameFromMaking] = useState(making);
  if (making && !cameFromMaking) setCameFromMaking(true);
  const [settled, setSettled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!loaded || settled) return;
    const t = setTimeout(() => setSettled(true), reduced ? 0 : DOTS_LEAVE);
    return () => clearTimeout(t);
  }, [loaded, settled, reduced]);
  const dots = making || (cameFromMaking && !settled && !gone && view.phase !== "failed");
  const percent = useMakingPercent(at, making, picture.made === true);

  /** The WebP as a file: the card's own copy, else what the cache holds or fetches. */
  const act = (run: (file: { name: string; mime: string; bytes: Uint8Array }) => Promise<unknown>) =>
    void pictureFile({ id: picture.id, ...(picture.body === undefined ? null : { body: picture.body }) }, picture.title).then((file) =>
      file === null ? setNote(t`Couldn’t get the picture. Try again.`) : run(file),
    );
  const items: MenuItem[] = [
    {
      key: "share",
      label: canShare() ? t`Share` : t`Download`,
      icon: sym("square.and.arrow.up", "ios_share"),
      run: () => act((file) => sharePicture(file, picture.title)),
    },
    {
      key: "keep",
      label: t`Save to Drive`,
      icon: sym("tray.and.arrow.down", "bookmark_add"),
      run: () => {
        keepFromChat(turn.id, picture.id);
        void artifactSource.keep(picture.id, true);
        setNote(t`Saved to your Drive`);
      },
    },
  ];

  return (
    <>
      <CardShell<never> outcome={null} receipts={NONE} fresh={fresh} shape="card" pad={12}>
        <View style={gone ? styles.muted : null}>
          <PressableScale
            pressScale="pressLarge"
            disabled={!canOpen}
            onPress={() => setLarge(true)}
            // while it is made, the frame inside is the one element: a progress bar
            accessible={!making}
            accessibilityRole="button"
            accessibilityLabel={gone ? t`Picture, ${{ title: picture.title }}, no longer kept` : t`Picture, ${{ title: picture.title }}`}
            accessibilityHint={canOpen ? t`Opens it large` : undefined}
          >
            <View
              style={[styles.frame, { aspectRatio: ratio, width: `${share * 100}%`, backgroundColor: colors.bg.sunken, borderColor: colors.border.subtle }]}
              {...(making
                ? {
                    accessible: true,
                    accessibilityRole: "progressbar" as const,
                    accessibilityLabel: t`Making a picture`,
                    accessibilityValue: { min: 0, max: 100, now: percent },
                    "aria-valuemin": 0,
                    "aria-valuemax": 100,
                    "aria-valuenow": percent,
                  }
                : null)}
            >
              {dots ? <DotField color={colors.accent.solid} progress={percent / 100} /> : null}
              {view.uri !== undefined && !making ? (
                <Image
                  source={{ uri: view.uri }}
                  alt={picture.title}
                  contentFit="cover"
                  transition={cameFromMaking && !reduced ? FADE_IN : 0}
                  onLoad={() => setLoaded(true)}
                  style={StyleSheet.absoluteFill}
                />
              ) : null}
              {dots ? (
                <View style={styles.over} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
                  <View style={[styles.pill, { backgroundColor: colors.bg.chrome }]}>
                    <Text variant="caption.strong" color="secondary" numberOfLines={1} maxFontSizeMultiplier={PILL_TEXT_CAP}>
                      <Trans>Making a picture</Trans>
                    </Text>
                  </View>
                  <View style={[styles.pill, styles.percent, { backgroundColor: colors.bg.chrome }]}>
                    {/* the pill is see-through chrome over the picture: a veil in its colour would read as a band */}
                    <RollingNumber value={`${percent}%`} variant="caption.strong" color="secondary" maxFontSizeMultiplier={PILL_TEXT_CAP} surface={null} />
                  </View>
                </View>
              ) : view.uri !== undefined ? null : view.phase === "failed" ? (
                <View style={styles.center}>
                  <Text variant="footnote" color="secondary">
                    <Trans>Couldn’t load the picture</Trans>
                  </Text>
                </View>
              ) : gone || view.phase === "gone" ? (
                <View style={styles.center}>
                  <Text variant="footnote" color="secondary">
                    <Trans>No longer kept</Trans>
                  </Text>
                </View>
              ) : null}
            </View>
          </PressableScale>
          {making ? null : (
            <View style={styles.file}>
              <View style={styles.words}>
                <Text variant="footnote" color="secondary" numberOfLines={3} lineBreakStrategyIOS="push-out">
                  {unbroken(picture.title, true)}
                </Text>
                {view.phase === "failed" && view.uri === undefined && !gone ? (
                  <PressableScale onPress={view.retry} accessibilityRole="button" accessibilityLabel={t`Try again`}>
                    <Text variant="subheadline.strong" color="accent">
                      <Trans>Try again</Trans>
                    </Text>
                  </PressableScale>
                ) : null}
              </View>
              {/* room for the ⋯, which is a target of its own beside the caption */}
              <View style={styles.more} />
            </View>
          )}
          {!gone && !making ? (
            <View style={styles.menu}>
              <ReaderMenu label={t`Picture options`} items={items}>
                {({ ref, open, expanded }) => (
                  <View ref={ref} collapsable={false} accessibilityState={{ expanded }}>
                    <GlassIconButton symbol="ellipsis" fallback="more_horiz" label={t`More`} hint={t`Options for this picture`} onPress={open} />
                  </View>
                )}
              </ReaderMenu>
            </View>
          ) : null}
        </View>
      </CardShell>
      {large && view.uri !== undefined ? (
        <LocalLightbox pictures={[{ id: picture.id, name: picture.title, uri: view.uri }]} startId={picture.id} onClose={() => setLarge(false)} />
      ) : null}
      <Toast message={note} onDone={() => setNote(null)} bottom={96} />
    </>
  );
}

/**
 * How far along the picture likely is, 0 to 100 (./picture-making.ts `makingShare`): counted from when its place appeared (`at`, the step's start), moved once a
 * second while it is made, and 100 once the maker has finished. The clock is read only in the state's initializer and the timer's callback.
 */
function useMakingPercent(at: number, making: boolean, made: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!making || made) return;
    const timer = setInterval(() => setNow(Date.now()), SHARE_EVERY);
    return () => clearInterval(timer);
  }, [making, made]);
  return makingShare(now - at, made || !making);
}

const styles = StyleSheet.create({
  muted: { opacity: 0.62 },
  frame: {
    alignSelf: "center",
    borderRadius: radius.row,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth * 2,
    overflow: "hidden",
  },
  center: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", padding: 12 },
  over: { ...StyleSheet.absoluteFill, padding: 10, justifyContent: "space-between", alignItems: "flex-start" },
  pill: { borderRadius: radius.full, borderCurve: "continuous", paddingHorizontal: 9, paddingVertical: 3, maxWidth: "100%" },
  percent: { alignSelf: "flex-end" },
  file: { flexDirection: "row", alignItems: "center", gap: 12, paddingTop: 10, paddingHorizontal: 4, minHeight: 44 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  more: { width: 44, height: 44 },
  menu: { position: "absolute", right: 0, bottom: -4 },
});
