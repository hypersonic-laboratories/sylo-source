/**
 * "Nothing here was about you · Send it as a message": a paste your Sylo read and found nothing about the person in, sent to Chat as an ordinary
 * message, only when the person taps. Chat's bubble, the Import screen and the source's own screen all send through here, so a tap sends and
 * the button is done everywhere once it has: the ids of the sources sent are kept on this device (ids only, never the words).
 *
 *   sendAsMessage.send(sources, id)    // reads the pasted words and sends them; a second tap while it goes, or after it went, does nothing
 *   useSendAsMessage(id)               // "idle" | "sending" | "sent" | { failed } for a screen to draw
 */

import { t } from "@lingui/core/macro";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { liveChat, sendLive } from "@/features/chat/live-chat";
import { zustandStorage } from "@/state/storage";
import type { SourcesSource } from "./source";

export type SendStand = "idle" | "sending" | "sent" | { failed: string };

/** How many sent sources are remembered: the newest, so the list can't grow without end. */
const KEPT = 200;

type Sends = {
  sent: string[];
  going: string[];
  failed: Record<string, string>;
};

const useSends = create<Sends>()(
  persist((): Sends => ({ sent: [], going: [], failed: {} }), {
    name: "mepedia-sent-as-message",
    storage: zustandStorage,
    partialize: ({ sent }) => ({ sent }),
  }),
);

const standOf = (state: Sends, id: string): SendStand =>
  state.sent.includes(id) ? "sent" : state.going.includes(id) ? "sending" : state.failed[id] !== undefined ? { failed: state.failed[id] } : "idle";

async function send(sources: Pick<SourcesSource, "readPart">, id: string): Promise<boolean> {
  if (standOf(useSends.getState(), id) === "sent" || useSends.getState().going.includes(id)) return false;
  useSends.setState((state) => ({ going: [...state.going, id], failed: Object.fromEntries(Object.entries(state.failed).filter(([key]) => key !== id)) }));
  const stop = (patch: (state: Sends) => Partial<Sends>) =>
    useSends.setState((state) => ({ ...patch(state), going: state.going.filter((each) => each !== id) }));
  const texts: string[] = [];
  for (let part = 1, parts = 1; part <= parts; part += 1) {
    const read = await sources.readPart(id, part);
    if (read.kind !== "read") {
      const why = read.kind === "failed" ? t`The words couldn’t be read just now. Nothing was sent.` : t`There are no words to send.`;
      stop(({ failed }) => ({ failed: { ...failed, [id]: why } }));
      return false;
    }
    parts = read.parts;
    texts.push(read.text);
  }
  // sendLive drops a message when no chat is linked, which must not read as sent
  if (liveChat() === null) {
    stop(({ failed }) => ({ failed: { ...failed, [id]: t`Chat isn’t connected just now. Nothing was sent.` } }));
    return false;
  }
  for (const text of texts) sendLive(text);
  stop(({ sent }) => ({ sent: [...sent.filter((each) => each !== id), id].slice(-KEPT) }));
  return true;
}

export const sendAsMessage = { send, stand: (id: string): SendStand => standOf(useSends.getState(), id) };

/** How sending a source as a message stands; nothing for no source. */
export function useSendAsMessage(id: string | undefined): SendStand {
  const sent = useSends((state) => (id !== undefined && state.sent.includes(id)) || undefined);
  const going = useSends((state) => (id !== undefined && state.going.includes(id)) || undefined);
  const failed = useSends((state) => (id === undefined ? undefined : state.failed[id]));
  if (sent) return "sent";
  if (going) return "sending";
  return failed === undefined ? "idle" : { failed };
}
