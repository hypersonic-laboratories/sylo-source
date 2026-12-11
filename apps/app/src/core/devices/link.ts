// Your Sylo's live device list and the removals it tells, from the chat's connection to the device list's core (client protocol, rules 256
// and 258), the hosts it lists, which say whether a Chrome's link is in use, and where the chat reaches your Sylo, which says whether the
// computer that keeps the names on a home account can be asked. SessionBridge links the two while both last.
import type { ChatStore } from "../chat/store.ts";
import type { DevicesCore } from "./devices-core.ts";

/**
 * Your Sylo's live device list and each removal it tells, from the chat's connection (client protocol, rules 256 and 258), handed to the
 * list's core until the returned function is called: the list it last sent at once, then each as it comes. So are its linked hosts and where
 * the chat reaches your Sylo.
 */
export function linkDevices(chat: Pick<ChatStore, "onDevices" | "devices" | "subscribe" | "getSnapshot">, core: DevicesCore): () => void {
  const sent = chat.devices;
  if (sent !== undefined) {
    core.live(sent);
  }
  const hosts = (): void => {
    const snapshot = chat.getSnapshot();
    core.hosts(snapshot.hosts);
    core.reach(snapshot.home);
  };
  hosts();
  const stopHosts = chat.subscribe(hosts);
  const stopDevices = chat.onDevices((event) => {
    if (event.kind === "devices") {
      core.live(event.devices);
    } else {
      core.removedFrame(event.removed);
    }
  });
  return () => {
    stopHosts();
    stopDevices();
  };
}
