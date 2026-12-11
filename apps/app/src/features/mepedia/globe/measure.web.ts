/**
 * A word's width (px) in the web's system sans, as the globe's 2D canvas sets it (measure.native.ts
 * is the Skia twin).
 */
import { GLOBE_FONT } from "./font";

let ctx: CanvasRenderingContext2D | null = null;

export function measureText(text: string, size: number, weight: "400" | "500" | "600"): number {
  if (typeof document === "undefined") return Math.ceil(text.length * size * 0.56);
  ctx ??= document.createElement("canvas").getContext("2d");
  if (!ctx) return Math.ceil(text.length * size * 0.56);
  ctx.font = `${weight} ${size}px ${GLOBE_FONT}`;
  return Math.ceil(ctx.measureText(text).width);
}
