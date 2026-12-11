/** Shared pieces of the Apps, skills & souls page and an item's page: the item's tile. */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useTheme } from "@/design";
import { Tile } from "@/features/hub/look";
import type { AppId } from "@/nav/apps";
import { AppGlyph } from "@/nav/sylonav/AppGlyph";
import type { Kind } from "./model";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
export const SKILL_SYMBOL: SymbolViewProps["name"] = sym("wand.and.stars", "extension");
export const SOUL_SYMBOL: SymbolViewProps["name"] = sym("person.crop.circle", "face");

/** An app's glyph (a built-in's tab glyph, a pod app's pack glyph) on the app wash, a skill's or a soul's symbol on its wash. */
export function ItemTile({ kind, id, size }: { kind: Kind; id: string; size: number }) {
  const { colors } = useTheme();
  const inner = Math.round(size * 0.58);
  if (kind === "app") {
    return (
      <Tile size={size} kind="app">
        <AppGlyph id={id as AppId} selected size={inner} instant />
      </Tile>
    );
  }
  return (
    <Tile size={size} kind={kind === "skill" ? "skill" : "app"}>
      <SymbolView name={kind === "skill" ? SKILL_SYMBOL : SOUL_SYMBOL} size={inner} tintColor={colors.accent.text} />
    </Tile>
  );
}
