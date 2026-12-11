/**
 * The globe's props, shared by its two renderers: Globe.native.tsx (Skia on the UI thread, Gesture
 * Handler) and Globe.web.tsx (a 2D canvas, pointer, wheel and keys). Import `./Globe`; Metro picks.
 */
import type { SharedValue } from "react-native-reanimated";

import type { Group } from "../palette";
import type { BirthPlan } from "./birth";
import type { GlobeCamera } from "./camera";
import type { GModel } from "./model";

export type GlobeProps = {
  model: GModel;
  /** The stage (pt): the canvas fills it, stars and all. Nothing draws until both are real (never from 0 × 0). */
  width: number;
  height: number;
  /** The globe's centre in the stage, and its radius at rest (zoom 1). */
  cx: number;
  cy: number;
  r0: number;
  camera: GlobeCamera;
  selected: string | null;
  /** A chip's group: its pages stay lit, the rest recede. */
  focus: Group | null;
  /** The page under the pointer, or of the panel row under it (web). */
  hovered: string | null;
  /** The first moment: the globe arriving, once. It waits for `focused` and a real stage. */
  reveal: boolean;
  /**
   * The tab is in front. Tabs mount before they're seen (at launch on iOS, at idle on the web and
   * Android), so a first moment starts on the first focus, never on mount, or it plays unseen.
   */
  focused: boolean;
  reduced: boolean;
  /**
   * The globe being born (./birth, onboarding's first globe): its plan, and its clock (s) on the UI thread, which whoever shows it runs
   * from 0 past `plan.total` (the globe sways slowly after). Absent: the globe as Mepedia draws it.
   */
  birth?: { plan: BirthPlan; t: SharedValue<number> };
  /** A tap or click: on a page (its id) or on the empty globe or space (null). */
  onPress: (id: string | null) => void;
  /** A page held (the phone's peek). */
  onHold?: (id: string) => void;
  /** The pointer over a page, or off them (web). */
  onHover?: (id: string | null) => void;
  /**
   * Whether a touch beside the globe belongs to the page around it (the phone: the page scrolls
   * there, and only the globe itself turns). False where the globe is the page (the wide web).
   */
  sharesScroll: boolean;
  /** Wide web: the wheel zooms about the pointer (the globe is the page); else only a pinch does. */
  wheelZooms: boolean;
  /** Escape while focus is in the globe (web): puts the pick back. */
  onEscape?: () => void;
  /** What a screen reader hears: the globe is a picture; the list beside or under it has every page. */
  accessibilityLabel: string;
  accessibilityHint?: string;
};
