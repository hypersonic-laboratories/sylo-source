/**
 * TabAvatar: your Sylo's face at the top of every tab's root, the way Chat's header has it. A tap opens Your Sylo (its page, or its panel
 * beside the page on a wide web window). It sits at the trailing end of the page's header: TabTitle draws it on every platform, so the face
 * is there on every tab. Chat has its own, larger, at its centre. Settings → Appearance hides the avatar everywhere, here too.
 *
 * Live, the same creature as Chat's: it reads the one presence store, so every tab shows the mood Chat shows (idle, thinking, working) and a
 * change reaches all of them at once. Each tab keeps its page mounted, but a creature plays only where its screen is focused and the app is
 * in front (useAmbientMotion), so only the tab you are on decodes a video, and a hidden one holds a still. On the web and iOS the players are
 * shared by clip, so Chat's and the tab's are one decoder in step; on Android the one on screen has its own.
 */
import { t } from "@lingui/core/macro";
import { Platform, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { avatarSize } from "@/features/chat/avatar-size";
import { openYourSylo } from "@/features/sylo/open";
import { useLanguageUpdates } from "@/i18n/updates";
import { SyloPresence } from "@/presence";
import { SurfaceVideoProvider } from "@/presence/media/surface";
import { useLook } from "@/state/look";
import { useAgentName } from "@/state/onboarding";
import { PressableScale } from "@/ui";
import { TAB_AVATAR, tabAvatarPt } from "./tab-avatar-size";

export { TAB_AVATAR, tabAvatarPt };

/** The hairline ring around the picture: it keeps the face's edge on a canvas the same colour as the picture's plate. */
const RING = 1.5;

/** Whether the avatar shows: Settings → Appearance can hide it. */
export function useTabAvatar(): boolean {
  return avatarSize(useLook((s) => s.avatarSize)) !== "hidden";
}

/**
 * `cap`: the most the face may be (the rail's slot is narrower than a title row's); the slot it sits in stays TAB_AVATAR.
 * `onCanvas`: the face sits straight on the page's canvas (a tab's title row), so on Android its video can play on a surface of its own,
 * which redraws no window or glass per frame (presence/media/surface.ts: ~3/4 of a texture's cost), and the circle is a canvas-coloured
 * mask over the square corners. Anywhere else the face stays a texture, clipped round.
 */
export function TabAvatar({ onCanvas = false, cap = TAB_AVATAR }: { onCanvas?: boolean; cap?: number }) {
  useLanguageUpdates();
  const name = useAgentName();
  const { colors } = useTheme();
  const size = useLook((s) => s.avatarSize);
  const pt = tabAvatarPt(size, cap);
  if (pt === 0) return null;
  return (
    <PressableScale
      onPress={() => openYourSylo()}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityHint={t`Opens ${name}’s page: what it did, what it asked, and how you like things done`}
      style={styles.hit}
    >
      <View style={{ width: pt, height: pt }}>
        <View style={{ position: "absolute", left: RING, top: RING }}>
          <SurfaceVideoProvider value={onCanvas}>
            <SyloPresence size={pt - RING * 2} glow={false} ring="none" accessibilityLabel="" />
          </SurfaceVideoProvider>
        </View>
        {onCanvas && Platform.OS === "android" ? <CornerMask pt={pt} color={colors.bg.canvas} /> : null}
        {/* the hairline ring, last: over the mask's edge and the picture's, so neither shows a seam */}
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: pt / 2, borderWidth: RING, borderColor: colors.border.default }]} />
      </View>
    </PressableScale>
  );
}

/**
 * The circle, over a square picture: a canvas-coloured ring wide enough that its outer edge clears the picture's corners, cut to the face's
 * square (which is RING larger than the picture on every side, so a pixel of the video's edge never shows). The picture is a surface that
 * can't be clipped round, so its corners are covered instead of cut.
 */
function CornerMask({ pt, color }: { pt: number; color: string }) {
  const hole = pt - RING * 2;
  const band = Math.ceil(hole * 0.22);
  const outer = hole + band * 2;
  return (
    <View pointerEvents="none" style={styles.mask}>
      <View
        style={{
          position: "absolute",
          top: RING - band,
          left: RING - band,
          width: outer,
          height: outer,
          borderRadius: outer / 2,
          borderWidth: band,
          borderColor: color,
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  mask: { ...StyleSheet.absoluteFill, overflow: "hidden" },
  hit: { width: TAB_AVATAR, height: TAB_AVATAR, alignItems: "center", justifyContent: "center" },
});
