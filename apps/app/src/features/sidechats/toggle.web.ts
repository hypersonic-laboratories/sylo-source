/**
 * The sidebar's ☰ on the web (a page's top left, the rail's foot): a wide window has the sidebar beside the page, which ☰ puts away and brings back (as ⌘\ does); a narrow one has
 * it as the chats panel over the page, as a phone has.
 */
import { useWindowDimensions } from "react-native";

import { besideNow } from "@/nav/chat-beside";
import { deskStart } from "@/nav/sylonav/desk";

import { useDeskSidebar } from "./deskSidebar";
import { hideDeskSidebar } from "./SideDrawer.web";
import { useSideChats } from "./store";

/** Opens the sidebar, or closes it when it is open. */
export function toggleSidebar(): void {
  const chats = useSideChats.getState();
  // the website's chat beside a page (nav/chat-beside.ts): the chats open over the page for a pick, and go with it or a press elsewhere
  if (deskStart(window.innerWidth, true) === null || besideNow()) {
    chats.setDrawer(!chats.drawer);
    return;
  }
  // away: the sidebar comes back with its search in focus (SideDrawer.web's DeskSidebar answers the drawer flag)
  if (useDeskSidebar.getState().open) hideDeskSidebar();
  else chats.setDrawer(true);
}

/** Whether the sidebar is open now. */
export function useSidebarOpen(): boolean {
  const { width } = useWindowDimensions();
  const desk = useDeskSidebar((s) => s.open);
  const drawer = useSideChats((s) => s.drawer);
  return deskStart(width, true) === null ? drawer : desk;
}
