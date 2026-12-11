/**
 * Whether this is the website in a window wide enough for the rail: the desktop app's window is not (it has its own title row and shell, nav/TitleRow.web.tsx), and
 * a narrow window is a phone's. The two shells differ where their windows do.
 */
import { useWindowDimensions } from "react-native";

import { DESKTOP } from "./desktop";
import { hasRail } from "./sylonav/layout";

export function useWebsiteWide(): boolean {
  const { width } = useWindowDimensions();
  return !DESKTOP && hasRail(width);
}

/**
 * Whether this is a wide web window, the website's or the desktop app's: the two share the chat beside a page (./chat-beside.ts). On Tasks, Feed, Ideas, Mepedia
 * and Drive the panel a person opens is the chat itself beside the page, in both; where they differ is how it is asked for (the website's ▯
 * on the page, the Mac window's ▯ in its title row).
 */
export function useBesideWindow(): boolean {
  const { width } = useWindowDimensions();
  return hasRail(width);
}
