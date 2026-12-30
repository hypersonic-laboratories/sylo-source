/** One chat with a person in the desktop window, in Chat's main column beside the sidebar (features/people-chats/desk-pane.ts); a phone's is over the app. */
import { inChat } from "@/features/people-chats/desk-pane";
import { PersonChatScreen } from "@/features/people-chats/PersonChatScreen";

export default inChat("person", PersonChatScreen);
