/** The one seam between Music and the connection: the frames out and the frames in. Tests give a fake; the app gives its chat's. */
import type { MusicClientFrame, MusicServerFrame } from "@sylo/protocol/client/session";

import type { ChatStore } from "@/core/chat/store";
import { untilOpen } from "@/core/chat/until-open";

export interface MusicLink {
  /** Whether the open connection takes the Music frames. */
  takes(): boolean;
  /** True when the connection takes Music now, or does once it is back; false when it is not coming back or the wait runs out (client protocol, rule 444). */
  whenOpen(): Promise<boolean>;
  send(frame: MusicClientFrame): void;
  /** Hears every Music frame your Sylo sends until the returned function is called. */
  listen(listener: (frame: MusicServerFrame) => void): () => void;
}

export const linkOf = (chat: ChatStore): MusicLink => ({
  takes: () => chat.takesMusic,
  whenOpen: () => untilOpen(chat, () => chat.takesMusic),
  send: (frame) => chat.sendMusic(frame),
  listen: (listener) => chat.onMusic((event) => listener(event.frame)),
});
