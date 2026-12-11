/** Chat tab: its own native stack. Chat draws its own header (presence bust + status), as every tab does. */
import { TabStack } from "@/nav/TabStack";

export default function ChatLayout() {
  return <TabStack tab="chat" />;
}
