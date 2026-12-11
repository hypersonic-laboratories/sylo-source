import type { ViewStyleProp } from "../design/styles";

export type ConfettiProps = {
  /** Burst now: each time it turns on, the bits fly from the origin once (`life` ms), then they're gone. Off: nothing is drawn. */
  play: boolean;
  /** Where the bits burst from, in the layer's own coordinates (pt): the centre of whatever they burst from behind. */
  origin: { x: number; y: number };
  /** Their colours, cycled so each is there (a creature's palette and an accent). */
  colors: readonly string[];
  /** Seeds the burst: the same seed bursts the same way every time (a sticker's id through `confettiSeed`). */
  seed: number;
  /** How many bits. Default 28. */
  count?: number;
  /** How long they fly (ms). Default 1200. */
  life?: number;
  /** The layer: lay it over the area they may fly in (usually the whole screen); it never takes a touch. */
  style?: ViewStyleProp;
};
