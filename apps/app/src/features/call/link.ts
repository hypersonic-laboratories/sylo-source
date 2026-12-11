/**
 * Real phone calls on the call's screens: the calls the linked chat holds (client protocol, rules 697 to 724), copied into the call store
 * as they change, and what the person does with one sent back over the chat's connection: a note, End, an ask's answer, listening in.
 *
 *   const unlink = linkCalls(chat, changed);   // features/chat/link.ts, beside the chat's own mirror
 *
 * An ask's quick reply answers its choice card (rules 33 to 37 and 704), as a tap on the card in the chat does; an answer in the person's
 * own words goes as a message in the call's thread, which your Sylo routes to the waiting run (rule 29). Either approves nothing.
 */
import type { ChatStore as CoreChat } from "@/core/chat/store";

import { viewPeer } from "../chat/browser/live/peer";
import { answerLive } from "../chat/live-chat";
import { CallListener, type ListenPeerFactory, listenEndLine, listenRefusedLine } from "./listen";
import { playListen } from "./listen-audio";
import { optionFor } from "./model";
import { type AskAnswer, driveCalls, useCall } from "./store";

/** Links `chat`'s calls; `changed` draws the chat again when one changes (its card). Returns the unlink. */
export function linkCalls(chat: CoreChat, changed: () => void): () => void {
  let listener: CallListener | undefined;
  const copy = () => useCall.getState().put("live", [...chat.calls.values()]);
  const stopListening = (problem?: string) => {
    listener?.close(problem);
    listener = undefined;
  };
  const answer = (callId: string, given: AskAnswer): boolean => {
    const call = chat.calls.get(callId)?.call;
    const ask = call?.ask;
    // only for the question it was given for: another one has taken its place, or none is open, and the caller keeps the words
    if (call === undefined || ask === undefined || ask.id !== given.ask) return false;
    if ("reply" in given) {
      const card = chat.getSnapshot().cards.find((each) => each.cardId === ask.cardId);
      const option = card === undefined ? undefined : optionFor(given.reply, card.options);
      if (option !== undefined) {
        answerLive(ask.cardId, "done", [option]);
        return true;
      }
    }
    const words = "reply" in given ? given.reply : given.words;
    chat.send(words, call.thread === undefined ? {} : { thread: call.thread });
    return true;
  };
  const unregister = driveCalls("live", {
    note: (callId, text) => chat.noteCall(callId, text),
    end: (callId) => chat.endCall(callId),
    listen: (callId, on) => {
      if (on) {
        stopListening();
        chat.listenCall(callId);
      } else {
        stopListening();
        chat.closeCallListen();
      }
    },
    answer,
  });
  const unhear = chat.onCalls((event) => {
    switch (event.kind) {
      case "call":
      case "call_gone":
        copy();
        changed();
        return;
      case "call_listen":
        stopListening();
        listener = new CallListener({
          peer: viewPeer as unknown as ListenPeerFactory,
          play: playListen,
          answer: (listen, sdp) => chat.answerCallListen(listen, sdp),
          onPhase: (phase) => {
            if (phase.kind === "on") useCall.getState().setListening("on");
            else if (phase.kind === "off") useCall.getState().setListening("off", phase.problem);
          },
        });
        void listener.offered(event.offer);
        return;
      case "call_listen_end":
        stopListening(listenEndLine(event.reason));
        return;
      case "call_op":
        if (
          event.op === "listen" &&
          (event.outcome === "refused" || event.outcome === "offline" || event.outcome === "unsupported" || event.outcome === "closed")
        ) {
          useCall.getState().setListening("off", listenRefusedLine(event.code));
        }
        return;
    }
  });
  copy();
  return () => {
    stopListening();
    unhear();
    unregister();
    useCall.getState().put("live", []);
  };
}
