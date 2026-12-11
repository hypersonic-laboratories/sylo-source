/** Where a tap in Remote's search goes: the session it is of (a message too: the thread opens at its newest rows), with the search and the sidebar put away. */
import { useSearchOpen } from "@/features/chat/search/open-search";
import { openSession } from "./CodeSidebarColumn";
import type { RemoteResult } from "./searchModel";

export function openRemoteResult(result: RemoteResult): void {
  useSearchOpen.getState().close();
  openSession(result.session.key);
}
