import type { MapPoint, MapView } from "./model";

/** What every map surface (iOS, Android, web) is given: one pin for each spot code placed, and the anchor when it has one. The pins are the card's own views, drawn by `renderPin`. */
export interface MapSurfaceProps {
  readonly view: MapView;
  readonly points: readonly { readonly index: number; readonly at: MapPoint }[];
  readonly anchor?: MapPoint;
  /** The map's edge-served style for the scheme (`styleUrl`), never a third party's. */
  readonly styleUrl: string;
  readonly scheme: "light" | "dark";
  /** The card's map follows the pager and takes no touch of its own; the full-screen one pans and zooms. */
  readonly interactive: boolean;
  readonly width: number;
  readonly height: number;
  /** The pin's view, drawn by the card so the three surfaces look alike. */
  readonly renderPin: (index: number) => import("react").ReactElement;
  /** A pin was tapped. A surface whose marker views the touch system cannot reach (Android's) reports the tap from the map's own hit test. */
  readonly onPin: (index: number) => void;
  readonly renderAnchor: () => import("react").ReactElement;
  /** The map settled with its tiles drawn: what a headless render waits for. */
  readonly onReady?: () => void;
}
