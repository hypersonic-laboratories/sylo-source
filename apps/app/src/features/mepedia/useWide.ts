/**
 * Pages mode: the web from WIDE_AT px, where Mepedia is a map beside a panel and a page is a full
 * article (MepediaScreen, ArticleScreen). Below it, the web is laid out as the phone is. Read from
 * the window, never measured, so the first frame already has the right layout.
 */
import { Platform, useWindowDimensions } from "react-native";

/** The window width (px) from which the web shows pages mode: room for a map beside a 340 panel. */
export const WIDE_AT = 1024;

export function useWideWeb(): boolean {
  const { width } = useWindowDimensions();
  return Platform.OS === "web" && width >= WIDE_AT;
}
