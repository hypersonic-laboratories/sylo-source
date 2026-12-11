// Waiting for a reply in a test of a turn, and for the turn that sent it to end.
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { expect, vi } from "vitest";
import type { Device } from "./test-device.ts";

/** A reply of your Sylo's that holds `text`. */
export const isReply = (text: string) => (frame: ServerFrame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(text);

/**
 * Waits for the reply `text`, and then for the turn that sent it to end (its presence goes idle). A message sent while the turn is still running is taken
 * into it, is given no line (the commands spec, rule 200), and makes the turn call the model once more: with the next script in place by then.
 */
export async function replied(device: Device, text: string, timeout = 15_000): Promise<void> {
  const reply = await device.until(isReply(text), timeout);
  await vi.waitFor(
    () => {
      const idle = device.arrivals.find((arrival) => arrival.at >= reply.at && arrival.frame.type === "presence" && arrival.frame.state === "idle");
      expect(idle).toBeDefined();
    },
    { timeout },
  );
}

/** Words past what a response's words are held for before it is known to be an answer (`PROGRESS_HOLD_CHARS`): they are content, so they stream and stay a message. */
export const PAST_HOLD =
  "Here is a long and detailed answer. Here is a long and detailed answer. Here is a long and detailed answer. Here is a long and detailed answer. Here is a long and detailed answer. Here is a long and detailed answer. Here is a long and detailed answer. Here is a long and detailed answer. Here is a long and detailed answer. Here is a long and detailed answer. Here is a long and detailed answer. Here is a long and detailed answer. ";
