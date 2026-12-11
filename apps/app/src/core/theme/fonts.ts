import interMedium from "../../../assets/fonts/inter-medium.ttf";
import interRegular from "../../../assets/fonts/inter-regular.ttf";
import interSemibold from "../../../assets/fonts/inter-semibold.ttf";
import { FONTS } from "./tokens.ts";

/** The three files by weight: the web registers them as one family with real weights (inter-faces.ts), the phones by name below. */
export const INTER_FILES = { regular: interRegular, medium: interMedium, semibold: interSemibold } as const;

/** The faces expo-font loads before the first screen, by the family names the type scale uses. */
export const FONT_FILES: Readonly<Record<(typeof FONTS)[keyof typeof FONTS], number>> = {
  [FONTS.regular]: interRegular,
  [FONTS.medium]: interMedium,
  [FONTS.semibold]: interSemibold,
};
