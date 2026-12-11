import type { ComponentRef, RefObject } from "react";
import type { View } from "react-native";

import type { ViewStyleProp } from "@/design";

/** A host view instance (what a `ref` on <View> receives). */
export type ViewRef = ComponentRef<typeof View>;

/** One glass surface's optics (all lengths in dp). */
export type GlassOptics = {
  /** Shape corner radius; a capsule is half its height. */
  cornerRadius: number;
  /** Gaussian blur of the backdrop before the lens (0 = none). */
  blurRadius: number;
  /** Width of the refracting band along the rim. */
  refractionHeight: number;
  /** How far the rim bends the backdrop: negative reads from inside the shape (magnifying edge), positive from outside. */
  refractionAmount: number;
  /** Saturation multiplier of the backdrop (1 = unchanged). */
  saturation: number;
  /** Strength of the lit lip along the top-left and bottom-right of the rim (0–1). */
  specular: number;
  /** Colour laid over the refracted backdrop (the material's tint). */
  tint: string;
};

export type GlassViewProps = GlassOptics & {
  /** The GlassTarget this surface samples. It must be an EARLIER SIBLING branch, never an ancestor. */
  target: RefObject<ViewRef | null>;
  /** What sits behind transparent parts of the target (the page canvas). */
  clearColor: string;
  style?: ViewStyleProp;
};
