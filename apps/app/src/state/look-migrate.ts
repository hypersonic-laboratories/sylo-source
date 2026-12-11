/** What a persisted store holds, without the switch of the seasonal outfits that went (everything else the person chose stays). */
export function dropSeasonalOutfits(persisted: unknown): Record<string, unknown> {
  const { seasonalOutfits: _gone, ...rest } = (persisted ?? {}) as Record<string, unknown>;
  return rest;
}
