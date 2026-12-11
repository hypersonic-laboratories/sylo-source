/** The Journal's own small parts: a group's hue and glyph, and the header that says where you are in time (Mepedia's, over the Journal's days). */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Platform, View } from "react-native";

import { useTheme } from "@/design";
import { NavGlyph } from "@/nav/sylonav/NavGlyph";
import { PeriodHeader } from "../../../mepedia/growth/PeriodHeader";
import { GROUP_BY, type StackId } from "../items/groups";
import { periodWords } from "../items/period-words";
import { isCurrent } from "../items/span";
import { useNav } from "./nav";

/** A group's hue for the theme in use: grey is Other's alone. */
export function useHue(): (id: StackId) => string {
  const { isDark } = useTheme();
  return (id) => {
    const look = GROUP_BY[id];
    return isDark ? look.dark : look.light;
  };
}

/** Code's mark is the app's own glyph (nav/sylonav/AppGlyph draws it so) on Android and the web; iOS keeps its symbol until the glyph is a symbol set there. */
export const codeGlyphDrawn = (id: StackId, os: string = Platform.OS): boolean => id === "remote" && os !== "ios";

/** A group's glyph on its hue. */
export function GroupGlyph({ id, size = 18 }: { id: StackId; size?: number }) {
  const hue = useHue()(id);
  const { isDark } = useTheme();
  const ink = isDark ? "#101012" : "#FFFFFF";
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.3, backgroundColor: hue, alignItems: "center", justifyContent: "center" }}>
      {codeGlyphDrawn(id) ? (
        <NavGlyph id="remote" selected size={Math.round(size * 0.66)} tint={ink} instant />
      ) : (
        <SymbolView name={GROUP_BY[id].icon as SymbolViewProps["name"]} size={Math.round(size * 0.62)} weight="semibold" tintColor={ink} />
      )}
    </View>
  );
}

/**
 * The Journal's header, the one Mepedia's growth screen has: the title between two arrows with its dates under it, then Day, Week, Month and Year as four
 * pills. A pill pressed again on a span that is not the current one comes back to the current one (Mepedia has no other way back).
 */
export function JournalHeader() {
  const nav = useNav();
  const period = periodWords(nav.range, nav.day, nav.today);
  const here = isCurrent(nav.range, nav.day, nav.today);
  return (
    <PeriodHeader
      period={period}
      mode={nav.range}
      canBack
      canNext={nav.canLater}
      onStep={(k) => nav.step(k < 0 ? -1 : 1)}
      onMode={(m) => (m === nav.range && !here ? nav.goToday() : nav.setRange(m))}
    />
  );
}
