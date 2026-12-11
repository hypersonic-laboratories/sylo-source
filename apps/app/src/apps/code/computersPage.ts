import { HANDS_HERE } from "@/features/hands/store";
import { openSettingsPage } from "@/features/settings/shell/open-page";

/**
 * Where a person sets up and sees their computers: Computer use in the desktop app's window, which is where this Mac is linked; Devices anywhere else (the
 * web, a phone), since the Computer use page does not exist there and a link to it turns the person away to the chat.
 */
export const COMPUTERS_PAGE = HANDS_HERE ? "computer" : "devices";

export function openComputers(): void {
  openSettingsPage(COMPUTERS_PAGE);
}
