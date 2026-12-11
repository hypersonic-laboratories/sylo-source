/**
 * Hand a thing to Chat: its words go into the composer, Chat comes forward and the message field
 * takes focus. Nothing is sent (offered text always lands in the composer); you
 * read it, change it if you like, and press send.
 *
 *   openInChat('Book TAP 1331.')
 *   openInChat('Edit this routine: ', { kind: 'routine', label: 'Weekly review' })   // and a line over the composer says what it is about
 *
 * A draft you were already writing is never thrown away: the offered words go after it, on a new line.
 * `tapped`: the block whose reply these words are; sent unedited from the composer they go out as a tap and not as typed (../chat/draft.ts).
 *
 * With `about`, the thing the message is about shows over the composer (features/chat/reference.ts) and goes out with it; its × takes the
 * offered words out again if they are untouched.
 *
 * It always lands in the main chat, never in whichever side chat was open last (`here: true` keeps the side chat it was asked from: a tap
 * inside a message of that chat).
 *
 * The composer is asked for focus once Chat is the focused tab (./chat-up.ts): a Chat opened cold would miss an earlier ask.
 */
import { router } from "expo-router";
import { getDraft, markDraftOffered, setDraft } from "@/features/chat/draft";
import { type ReferenceInput, setReference } from "@/features/chat/reference-actions";
import { useSideChats } from "@/features/sidechats/store";

import { focusComposerOnChat } from "./focus-composer";
import { offeredDraft } from "./starters";

export function openInChat(text: string, about?: Omit<ReferenceInput, "prefix">, options: { here?: boolean; tapped?: string } = {}) {
  // before the draft: switching chats parks the one on screen with its own draft
  if (options.here !== true) useSideChats.getState().open(null);
  // first, so a reference's words from before leave the draft before these join it
  if (about) setReference({ ...about, prefix: text });
  setDraft(offeredDraft(getDraft(), text));
  // a quick reply's draft the person sends as it stands is a tap (client protocol, rule 269), not words they typed
  if (options.tapped !== undefined) markDraftOffered(options.tapped, text);
  router.navigate("/chat");
  focusComposerOnChat();
}
