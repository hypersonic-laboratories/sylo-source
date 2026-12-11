/**
 * Light and contrast for a backdrop (a person's own picture behind the app): WCAG 2.x relative luminance and contrast ratio, on channels rather than
 * on colour strings, since ./measure.ts reads them off every pixel of a picture. Pure.
 *
 *   const l = luminanceOf(120, 130, 140);       // 0 black to 1 white
 *   const ratio = contrastOf(l, luminanceOf(255, 255, 255));   // 1 to 21
 */

/** A channel, 0 to 255, as linear light, 0 to 1. */
export function toLinear(channel: number): number {
  const v = channel / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** Linear light, 0 to 1, as a channel, 0 to 255 (not rounded). */
export function fromLinear(light: number): number {
  const v = Math.min(1, Math.max(0, light));
  return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
}

/** Relative luminance of a colour's channels (0 to 255 each): 0 black, 1 white. */
export function luminanceOf(r: number, g: number, b: number): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** The contrast ratio of two luminances, 1 (the same) to 21 (black on white). */
export function contrastOf(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The grey channel (0 to 255) whose luminance is `l`: what a part of a picture is taken for when only its luminance is known. */
export function greyOf(l: number): number {
  return fromLinear(l);
}

/** A colour with an alpha, laid over opaque channels, as a screen does it (in the channels' own space, not in linear light). */
export function over(top: readonly [number, number, number], alpha: number, under: readonly [number, number, number]): [number, number, number] {
  return [top[0] * alpha + under[0] * (1 - alpha), top[1] * alpha + under[1] * (1 - alpha), top[2] * alpha + under[2] * (1 - alpha)];
}
