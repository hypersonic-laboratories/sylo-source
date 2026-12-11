/**
 * A pod app's tile in a list: its picture on the wash (features/hub/look.tsx Tile), or with no picture the selected glyph on the wash. A tool app has no
 * glyph, so it draws the grid symbol; the squircle is the same for all of them.
 *
 *   <PodTile app={app} size={34} />
 */

import type { PodApp } from "@/apps/registry";
import { Tile } from "@/features/hub/look";
import { PodGlyph } from "@/nav/sylonav/AppGlyph";

export function PodTile({ app, size }: { app: PodApp; size: number }) {
  if (app.icon !== undefined) return <Tile uri={app.icon} size={size} kind="app" />;
  return (
    <Tile size={size} kind="app">
      <PodGlyph glyphs={app.glyphs} selected size={Math.round(size * 0.6)} instant />
    </Tile>
  );
}
