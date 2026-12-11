/** An email on its own screen, to edit and send: src/features/chat/approval/EmailEditorScreen.tsx. */
import { EmailEditorScreen } from "@/features/chat/approval/EmailEditorScreen";
import { WindowTop } from "@/nav/WindowTop";

export default function EmailDraftRoute() {
  return (
    <WindowTop>
      <EmailEditorScreen />
    </WindowTop>
  );
}
