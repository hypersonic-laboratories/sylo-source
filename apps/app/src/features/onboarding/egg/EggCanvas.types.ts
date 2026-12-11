/**
 * The egg's canvas: the same props on both renderers (Skia on iOS and Android, the 2D canvas on the web).
 */
import type { SharedValue } from "react-native-reanimated";

import type { EggGeo } from "./geometry";
import type { Stage } from "./paint";
import type { EggLook } from "./palette";
import type { Sim } from "./sim";

export type EggCanvasProps = {
  sim: SharedValue<Sim>;
  look: EggLook;
  geo: EggGeo;
  stage: Stage;
  width: number;
  height: number;
  /** Draw every frame (false once everything has settled: the web stops its loop, native stops changing). */
  live: boolean;
};
