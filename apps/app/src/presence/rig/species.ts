/**
 * The avatar templates: one plush body, six characters. Each is a palette and a few shape choices
 * (ears, a muzzle or a beak, spines, a tail, flippers); the rig (Avatar.tsx) draws them all the same
 * way, so every character has every state.
 *
 * Until a pod can make you your own Sylo (the backend), these are the ones you choose from
 * (Settings → Appearance), the site's "more than one Sylo" friends and a few more.
 */
import { t } from "@lingui/core/macro";
import type { Species } from "../store";

export type Ears = "round" | "pointed" | "long" | "small" | "tufts" | "none";

export type SpeciesArt = {
  id: Species;
  /** What it's called in the picker ("Hedgehog"). */
  label: string;
  /** The default name it suggests (the site's names where it has them). */
  name: string;
  body: string;
  /** Belly, muzzle, the face's mask. */
  light: string;
  /** Paws (the hands at the end of the arms, and the feet). */
  paw: string;
  /** The arms' fur, above the paws (default: the paw colour). */
  sleeve?: string;
  /** The hedgehog's spines: dark at the root, light at the tip. */
  spineRoot?: string;
  spineTip?: string;
  /** The spines' body between root and tip: a saturated caramel (lightening toward white would grey it). */
  spineMid?: string;
  /** The feet (default: the paws' colour; the penguin's are orange). */
  foot?: string;
  /** The soles' pads and toe beans (default: a lighter paw). */
  pad?: string;
  /** A cream lower face, cheeks fluffing past the head's edge (the fox's and the bunny's plush). */
  cheeks?: boolean;
  /** The nose's size (1: the default button; the bunny's is a small pink one). */
  noseScale?: number;
  /** How long its fluff is (1: the default plush; velvety characters less). */
  fluff?: number;
  /** Cream patches around the eyes (the bunny's plush). */
  eyePatch?: boolean;
  /** How far long ears fall outward (deg; the bunny's lop). */
  earFall?: number;
  /** The big eyes' rings (owl). */
  eyeRing?: string;
  ears: Ears;
  innerEar: string;
  /** A nose, or a beak (penguin, owl). */
  nose: string;
  beak: boolean;
  /** The hedgehog's spines frame its face (the brand's hedgehog). */
  spines: boolean;
  /** The fox's bushy tail. */
  tail: boolean;
  /** Flippers instead of arms (penguin): flatter, wider. */
  flippers: boolean;
  /** The face's mask: a cream face inside the head colour (hedgehog, penguin, owl). */
  mask: boolean;
  /** Big ringed eyes (owl). */
  bigEyes: boolean;
  blush: string;
};

export const SPECIES: readonly SpeciesArt[] = [
  // the site's plush (assets/mascot): a cream face and belly, tan fur, dark paws, spines that pale at the tips
  {
    id: "hedgehog",
    get label() {
      return t`Hedgehog`;
    },
    name: "Juno",
    body: "#A86E40",
    light: "#F5E8D6",
    paw: "#4A3024",
    sleeve: "#B27845",
    spineRoot: "#4E2A12",
    spineMid: "#844B22",
    spineTip: "#D19A58",
    pad: "#8E5E4C",
    ears: "small",
    innerEar: "#EE9FA2",
    nose: "#2E211C",
    beak: false,
    spines: true,
    tail: false,
    flippers: false,
    mask: true,
    bigEyes: false,
    blush: "#F2A3A0",
  },
  {
    id: "fox",
    get label() {
      return t`Fox`;
    },
    name: "Maple",
    body: "#C9733F",
    light: "#F6E8D6",
    paw: "#F1E1CB",
    sleeve: "#C9733F",
    pad: "#E6D2B9",
    cheeks: true,
    ears: "pointed",
    innerEar: "#F6CDB2",
    nose: "#2E211C",
    beak: false,
    spines: false,
    tail: true,
    flippers: false,
    mask: false,
    bigEyes: false,
    blush: "#F4A08C",
  },
  {
    id: "bunny",
    get label() {
      return t`Bunny`;
    },
    name: "Pip",
    body: "#ABA5C9",
    light: "#F2EBE2",
    paw: "#A39CC2",
    sleeve: "#ABA5C9",
    pad: "#C9C0E2",
    cheeks: true,
    eyePatch: true,
    earFall: 54,
    noseScale: 0.62,
    fluff: 0.6,
    ears: "long",
    innerEar: "#C9A3C4",
    nose: "#E68DA7",
    beak: false,
    spines: false,
    tail: false,
    flippers: false,
    mask: false,
    bigEyes: false,
    blush: "#F1A7BE",
  },
  {
    id: "bear",
    get label() {
      return t`Bear`;
    },
    name: "Otto",
    body: "#8E6142",
    light: "#E6CBAA",
    paw: "#6E472E",
    ears: "round",
    innerEar: "#D7A783",
    nose: "#2E211C",
    beak: false,
    spines: false,
    tail: false,
    flippers: false,
    mask: false,
    bigEyes: false,
    blush: "#EFA48F",
  },
  {
    id: "penguin",
    get label() {
      return t`Penguin`;
    },
    name: "Kip",
    body: "#3B4459",
    light: "#F6F3EE",
    paw: "#323A4D",
    foot: "#F2A23D",
    fluff: 0.55,
    ears: "none",
    innerEar: "#3B4459",
    nose: "#F2A23D",
    beak: true,
    spines: false,
    tail: false,
    flippers: true,
    mask: true,
    bigEyes: false,
    blush: "#F4A7A7",
  },
  {
    id: "owl",
    get label() {
      return t`Owl`;
    },
    name: "Rook",
    body: "#A9A6A2",
    light: "#EEEBE6",
    paw: "#928F8B",
    eyeRing: "#EEEBE6",
    ears: "tufts",
    innerEar: "#A9A6A2",
    nose: "#6F6A66",
    beak: true,
    spines: false,
    tail: false,
    flippers: true,
    mask: true,
    bigEyes: true,
    blush: "#F2B0B0",
  },
];

export function speciesArt(id: Species): SpeciesArt {
  return SPECIES.find((s) => s.id === id) ?? SPECIES[0];
}

/** A colour lightened (k > 0) or darkened (k < 0) toward white or black. */
export function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1, 7), 16);
  const to = k > 0 ? 255 : 0;
  const a = Math.abs(k);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (to - v) * a));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** A pale colour (relative luminance over ~0.45): cream and lavender paws, not brown ones. */
export function isLight(hex: string): boolean {
  const n = parseInt(hex.slice(1, 7), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.45;
}
