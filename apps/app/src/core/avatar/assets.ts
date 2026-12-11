// The hedgehog's clips and stills. A clip loops, except waking and the wave, which play once; needs-you has a still only, so the hedgehog visibly
// stops when your Sylo needs the person.

import idleVideo from "../../../assets/hedgehog/idle.mp4";
import idlePoster from "../../../assets/hedgehog/idle.webp";
import makingVideo from "../../../assets/hedgehog/making.mp4";
import makingPoster from "../../../assets/hedgehog/making.webp";
import needsYouPoster from "../../../assets/hedgehog/needs-you.webp";
import sleepingVideo from "../../../assets/hedgehog/sleeping.mp4";
import sleepingPoster from "../../../assets/hedgehog/sleeping.webp";
import wakingVideo from "../../../assets/hedgehog/waking.mp4";
import waveVideo from "../../../assets/hedgehog/wave.mp4";
import wavePoster from "../../../assets/hedgehog/wave.webp";
import workingVideo from "../../../assets/hedgehog/working.mp4";
import workingPoster from "../../../assets/hedgehog/working.webp";
import type { Clip, Overlay } from "./machine.ts";

export interface ClipAsset {
  readonly poster: number;
  readonly video: number | undefined;
}

export const CLIP_ASSETS: Readonly<Record<Clip | Overlay, ClipAsset>> = {
  idle: { poster: idlePoster, video: idleVideo },
  working: { poster: workingPoster, video: workingVideo },
  making: { poster: makingPoster, video: makingVideo },
  "needs-you": { poster: needsYouPoster, video: undefined },
  sleeping: { poster: sleepingPoster, video: sleepingVideo },
  // The waking clip starts from the curled pose.
  waking: { poster: sleepingPoster, video: wakingVideo },
  wave: { poster: wavePoster, video: waveVideo },
};
