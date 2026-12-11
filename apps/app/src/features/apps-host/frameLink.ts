/**
 * The host's side of the web transport: listens for the app's messages on a frame, runs each through the bridge and posts the reply back. Only
 * messages whose source is that frame's own window count; anything else on the page's message channel (another frame, another app's, the page itself)
 * is ignored before it is looked at. What the frame's relay sends is a string in the wire form of ./wire.ts, and the bridge reads it.
 */
import type { Bridge } from "./bridge";

type Port = { contentWindow: { postMessage(message: unknown, target: string): void } | null };
type Listener = {
  addEventListener(type: "message", fn: (event: { source: unknown; data: unknown }) => void): void;
  removeEventListener(type: "message", fn: never): void;
};

/** Returns the function that stops listening, and closes the bridge: a call still running when the frame goes has no one to answer. */
export function linkFrame(host: Listener, frame: Port, bridge: Bridge): () => void {
  const handle = async (event: { source: unknown; data: unknown }) => {
    if (!frame.contentWindow || event.source !== frame.contentWindow) return;
    const reply = await bridge.receive(event.data);
    // A frame the person has closed (or one that navigated away meanwhile) has no window to answer.
    if (reply && frame.contentWindow) frame.contentWindow.postMessage(reply, "*");
  };
  const onMessage = (event: { source: unknown; data: unknown }) => {
    void handle(event);
  };
  host.addEventListener("message", onMessage);
  return () => {
    host.removeEventListener("message", onMessage as never);
    bridge.close();
  };
}
