/** A call Sylo makes for you: src/features/call/CallScreen.tsx. */
import { CallScreen } from "@/features/call/CallScreen";
import { WindowTop } from "@/nav/WindowTop";

export default function CallRoute() {
  return (
    <WindowTop>
      <CallScreen />
    </WindowTop>
  );
}
