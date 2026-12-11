// The app's look: colours for each scheme, the type scale, spacing and radii, and the shell's measures (the thread column, the
// bubble width, the reply's looser line height); the typeface is Inter, an open font.

export type Scheme = "light" | "dark";

export interface Colors {
  readonly background: string;
  readonly surface: string;
  readonly text: string;
  readonly muted: string;
  readonly faint: string;
  readonly border: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly personBubble: string;
  readonly onPersonBubble: string;
  readonly syloBubble: string;
  readonly onSyloBubble: string;
  /** A link in your Sylo's message. */
  readonly link: string;
  readonly inputBackground: string;
  readonly danger: string;
  readonly warn: string;
  readonly warnText: string;
  /** The hedgehog's own warm brown: its one accent colour. */
  readonly hedgehog: string;
  /** The cream the hedgehog's art is drawn on, behind its round frame. */
  readonly hedgehogGround: string;
}

export const COLORS: Readonly<Record<Scheme, Colors>> = {
  light: {
    background: "#FFFFFF",
    surface: "#FFFFFF",
    text: "#11191C",
    muted: "#697176",
    faint: "#949B9F",
    border: "#EEEEF0",
    accent: "#1473C8",
    onAccent: "#FFFFFF",
    personBubble: "#1473C8",
    onPersonBubble: "#FFFFFF",
    syloBubble: "#F1F2F3",
    onSyloBubble: "#11191C",
    link: "#1368B3",
    inputBackground: "#F4F5F6",
    danger: "#AA4A45",
    warn: "#FFF7EA",
    warnText: "#9A5B00",
    hedgehog: "#8B5E34",
    hedgehogGround: "#F3EEE8",
  },
  dark: {
    background: "#0B0B0C",
    surface: "#222224",
    text: "#F2F4F7",
    muted: "#8B8E93",
    faint: "#6C6F74",
    border: "#2E2F32",
    accent: "#2675C4",
    onAccent: "#FFFFFF",
    personBubble: "#2675C4",
    onPersonBubble: "#FFFFFF",
    syloBubble: "#2A2B2E",
    onSyloBubble: "#F2F4F7",
    link: "#7DB8F2",
    inputBackground: "#232427",
    danger: "#E07A74",
    warn: "#3A2E1B",
    warnText: "#F2C27A",
    hedgehog: "#C89B6E",
    hedgehogGround: "#F3EEE8",
  },
};

/** Font family names as the app registers them: one family per weight, since Android picks a static face only by its name. */
export const FONTS = { regular: "Inter-Regular", medium: "Inter-Medium", semibold: "Inter-SemiBold" } as const;
export type Weight = keyof typeof FONTS;

export interface TypeRole {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly weight: Weight;
}

export const TYPE = {
  title: { fontSize: 24, lineHeight: 30, weight: "semibold" },
  heading: { fontSize: 18, lineHeight: 26, weight: "semibold" },
  // The sizes are the app's (design/typography.ts), set per role. A field's own text stays 16, where iOS Safari stops zooming into it.
  body: { fontSize: 15, lineHeight: 22, weight: "regular" },
  bodyMedium: { fontSize: 15, lineHeight: 22, weight: "medium" },
  input: { fontSize: 16, lineHeight: 22, weight: "regular" },
  // A reply reads at a looser line than interface text.
  message: { fontSize: 15, lineHeight: 23, weight: "regular" },
  subhead: { fontSize: 14, lineHeight: 20, weight: "regular" },
  subheadMedium: { fontSize: 14, lineHeight: 20, weight: "medium" },
  footnote: { fontSize: 13, lineHeight: 18, weight: "regular" },
  caption: { fontSize: 12, lineHeight: 16, weight: "regular" },
} as const satisfies Record<string, TypeRole>;
export type TypeName = keyof typeof TYPE;

export const SPACE = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const RADIUS = { sm: 10, md: 14, bubble: 20, pill: 100 } as const;

/** Widths: the thread column a reply reads at, and the widest bubble. */
export const CAPS = { thread: 768, bubble: 520, form: 400 } as const;

/** The scheme to paint for what the device reports; anything but dark is light, as a browser without the setting is. */
export function schemeFor(reported: string | null | undefined): Scheme {
  return reported === "dark" ? "dark" : "light";
}

/** A role's style for React Native's `Text`: the weight goes in the family's name. */
export function textStyle(role: TypeRole): { fontFamily: string; fontSize: number; lineHeight: number } {
  return { fontFamily: FONTS[role.weight], fontSize: role.fontSize, lineHeight: role.lineHeight };
}

const WEIGHTS = { regular: "400", medium: "500", semibold: "600" } as const;

/**
 * The same role on the web, where the faces above are never registered: the Inter family the rest of the app's web text uses (design/typography.ts),
 * with the weight as a weight. Android and iOS keep `textStyle`, whose families the app registers by name.
 */
export function webTextStyle(role: TypeRole): { fontFamily: string; fontSize: number; lineHeight: number; fontWeight: "400" | "500" | "600" } {
  const family = '-apple-system, BlinkMacSystemFont, "Inter Variable", Inter, "Segoe UI", Roboto, system-ui, sans-serif';
  return { fontFamily: family, fontSize: role.fontSize, lineHeight: role.lineHeight, fontWeight: WEIGHTS[role.weight] };
}
