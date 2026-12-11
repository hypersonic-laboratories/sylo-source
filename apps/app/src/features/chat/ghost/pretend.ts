/**
 * Dev, on sample data only (never in a release build): `?ghost=1` on the chat's address stands a pretend connection in, so a ghost can be offered and spoken in with no server.
 * The pretend Sylo answers each message with one fixed line, streamed as a real reply is, and keeps nothing: it is the ghost's own port (core/chat/ghost-store.ts) and no more.
 */
import type { GhostPort } from "@/core/chat/ghost-store";
import type { GhostEvent } from "@/core/chat/store";

const ANSWER = "Of course. Nothing we say here is kept, and it's gone when you switch chats.";

export function pretendGhostPort(): GhostPort {
  let hear: (event: GhostEvent) => void = () => {};
  return {
    takes: () => true,
    send: (ghost, id) => {
      const words = ANSWER.split(" ");
      words.forEach((_, n) => {
        setTimeout(
          () => {
            const text = words.slice(0, n + 1).join(" ");
            hear({ kind: "reply", reply: { type: "ghost_reply", ghost, id, text, final: n === words.length - 1 } });
          },
          250 + n * 90,
        );
      });
      return true;
    },
    sync: () => true,
    close: () => {},
    listen: (onEvent) => {
      hear = onEvent;
      return () => {
        hear = () => {};
      };
    },
  };
}
