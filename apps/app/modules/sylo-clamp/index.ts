/**
 * sylo-clamp (iOS and Android): a text cut to a number of lines at a word, with a closing "…", drawn by a native view that does the cut itself in its own layout pass.
 * Cutting in JavaScript after layout cannot be right in a frame JavaScript does not run in (a window resize, a split screen, a fold, an animation's commit): the platform
 * lays out and draws that frame, and its own clamp cuts at the letter the last line runs out on. This view makes the cut when the platform sizes it, so no frame can show
 * a half word. src/ui/ClampedText.tsx reaches it, never directly; the web keeps its own cut (ClampedText.web.tsx).
 */
import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ComponentType } from "react";
import type { ViewProps } from "react-native";

export type SyloClampTextProps = ViewProps & {
  /** The whole text. */
  text: string;
  /** The lines it is cut to (1 or more). */
  limit: number;
  fontFamily?: string;
  /** In dp, before the system's type size: the view scales it the way React Native's own text does. */
  fontSize: number;
  fontWeight?: string;
  fontStyle?: string;
  lineHeight?: number;
  letterSpacing?: number;
  /** An ARGB colour as `processColor` gives it. */
  color: number;
  textAlign?: string;
  underline?: boolean;
  strikethrough?: boolean;
  tabularNumbers?: boolean;
  allowFontScaling?: boolean;
  maxFontSizeMultiplier?: number;
  includeFontPadding?: boolean;
  textBreakStrategy?: string;
  hyphenationFrequency?: string;
  /** Whether the paragraph runs right to left, as Yoga resolves it for the text (its `direction`, else the app's); unset: the view's own layout direction. */
  paragraphRtl?: boolean;
  /** A name a rig finds the view by (the dev vectors screen). */
  label?: string;
  /** iOS: the line break strategy of the type (`lineBreakStrategyIOS`). */
  lineBreakStrategy?: string;
};

/**
 * The native view, or null where the binary does not have it: the web (which has no native views at all, so looking the view up there throws when the late chunk loads),
 * and a binary built before this module (a dev client, a hand-staged update). Whoever draws it takes the platform's own text when this is null, as GlassView and
 * WebPageFrame do for theirs: a binary without the module must never draw a text nobody sees.
 */
export const SyloClampText: ComponentType<SyloClampTextProps> | null = requireOptionalNativeModule("SyloClamp")
  ? requireNativeView<SyloClampTextProps>("SyloClamp")
  : null;
