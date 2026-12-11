/** Width in pixels to draw a PDF page at: sharp at 2× zoom on this screen, never beyond the renderer's cap (pdf-math.test.ts). */
export function renderWidth(layoutWidth: number, density: number): number {
  return Math.max(200, Math.min(2000, Math.round(layoutWidth * density * 2)));
}
