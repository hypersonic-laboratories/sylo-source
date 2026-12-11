/**
 * The key a filmed creature's player is pooled under (./players.ts). Pure, so a test can hold it to the rule that matters on Android: a
 * player draws on one VideoView at a time, so two renderers of one clip must never share one there.
 *
 *   playerKey("hedgehog", "idle", "light", null)       // "hedgehog|idle|light": shared by everything showing this clip
 *   playerKey("hedgehog", "idle", "light", "r1")       // "hedgehog|idle|light|r1": this renderer's own
 */
export function playerKey(species: string, clip: string, theme: string, owner: string | null): string {
  const shared = `${species}|${clip}|${theme}`;
  return owner === null ? shared : `${shared}|${owner}`;
}
