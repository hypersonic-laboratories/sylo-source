/**
 * MoreMenu: the menu the iPhone bar's More spot opens (nav/more-menu.ts): the apps the bar is not showing, in the glass card every menu in the app is
 * (BarMenu: the + menu's, a side chat's, a bar icon's), hung above the spot it grows from. A component of its own so that the iPhone's shell, which
 * draws none of the JS bar (nav/ios-native-tabs.guard.test.ts), loads nothing from that bar's folder but this card.
 *
 *   <MoreMenu anchor={moreAnchor(row, height, 5)} label="More" items={[{ key: "library", label: "Drive", icon: "folder", onPress }]} onClose={…} />
 */
import type { RowFrame } from "@/features/sidechats/menu-place";

import { BarMenu, type BarMenuItem } from "./sylonav/BarMenu";

export function MoreMenu({ anchor, label, items, onClose }: { anchor: RowFrame; label: string; items: readonly BarMenuItem[]; onClose: () => void }) {
  return <BarMenu anchor={anchor} label={label} items={items} onClose={onClose} />;
}
