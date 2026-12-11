/** The sidebar's glyph on a phone: the system's (./SidebarGlyph.web.tsx draws the web's, the same window with its sidebar ruled off). */
import { SymbolView } from "expo-symbols";
import type { CSSProperties } from "react";

export function SidebarGlyph({ size = 20, color }: { size?: number; color?: string; rtl?: boolean; style?: CSSProperties }) {
  return <SymbolView name={{ ios: "sidebar.left", android: "left_panel_close", web: "left_panel_close" }} size={size} tintColor={color} />;
}
