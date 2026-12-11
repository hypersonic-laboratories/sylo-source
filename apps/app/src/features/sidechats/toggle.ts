/**
 * The sidebar's ☰ (a page's top left: Chat's header, nav/TabHeader.tsx): opens the sidebar from any app, and puts it away. On a phone the sidebar is under the app (SideDrawer); the web's wide window
 * has it beside the page (toggle.web.ts).
 */
import { useSideChats } from "./store";

/** Opens the sidebar, or closes it when it is open. */
export function toggleSidebar(): void {
  const chats = useSideChats.getState();
  chats.setDrawer(!chats.drawer);
}

/** Whether the sidebar is open now. */
export function useSidebarOpen(): boolean {
  return useSideChats((s) => s.drawer);
}
