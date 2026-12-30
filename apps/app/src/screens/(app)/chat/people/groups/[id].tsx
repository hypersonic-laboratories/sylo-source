/** A group's chat in the desktop window, in Chat's main column beside the sidebar (features/people-chats/desk-pane.ts); a phone's is over the app. */
import { inChat } from "@/features/people-chats/desk-pane";
import { GroupChatScreen } from "@/features/people-chats/GroupChatScreen";

export default inChat("group", GroupChatScreen);
