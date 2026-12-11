/**
 * The app's one voice desk and clip store over the live chat.
 *
 *   voiceDesk                           // the thread draws the takes on their way from it (../chat/link.ts)
 *   voiceClips                          // a bubble's play asks it for the clip
 *
 * Without a live chat (the sample-data build) nothing here sends or asks; ./pretend.ts stands in.
 */
import { newId } from "@/core/platform/random";
import { liveChat } from "@/features/chat/live-chat";

import { ClipStore } from "./clips";
import { VoiceDesk } from "./desk";
import { TranscriptDesk } from "./transcripts";

export const voiceDesk = new VoiceDesk({
  now: () => Date.now(),
  newId,
  send: (take, thread) => liveChat()?.chat.sendVoice(take, thread === null ? {} : { thread }),
});

export const voiceClips = new ClipStore({ ask: (clip) => liveChat()?.chat.getVoice(clip) });

/** The takes waiting to be written down into the composer (client protocol, rule 789). */
export const transcripts = new TranscriptDesk({
  draft: (take, thread) => liveChat()?.chat.draftVoice(take, thread === null ? {} : { thread }),
  drop: (id) => liveChat()?.chat.dropVoiceDraft(id),
  setTimeout: (task, ms) => setTimeout(task, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
});
