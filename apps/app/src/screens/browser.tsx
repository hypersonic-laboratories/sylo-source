/** The pod's live browser: src/features/chat/browser/LiveBrowserScreen.tsx. */
import { Redirect } from "expo-router";

import { LiveBrowserScreen } from "@/features/chat/browser/LiveBrowserScreen";
import { ViewerBoundary } from "@/features/chat/browser/ViewerBoundary";
import { RELEASE } from "@/release";

export default function BrowserRoute() {
  return RELEASE.chat.browser ? (
    <ViewerBoundary>
      <LiveBrowserScreen />
    </ViewerBoundary>
  ) : (
    <Redirect href="/chat" />
  );
}
