/**
 * Where a layer of `size` turns about `pivot` (in the rig's 200-unit box). Phones take points: React Native's parser reads only whole
 * numbers in a transformOrigin string, so "70.5% 16%" became 0, 5% and a z of 16%, which throws as the layer draws.
 */
export function layerOrigin(pivot: readonly [number, number], size: number, os: string): string | number[] {
  return os === "web" ? `${pivot[0] / 2}% ${pivot[1] / 2}%` : [(pivot[0] * size) / 200, (pivot[1] * size) / 200, 0];
}
