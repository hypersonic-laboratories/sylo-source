/**
 * A code typed in the composer while a sign-in is waiting for one goes to that sign-in, not to the chat (client protocol, rule 744).
 *
 *   routeCode({ typed: '482913', ... })   // "sent": sealed into the open code request, the words are not a message and the field is emptied
 *
 * Only words that are nothing but a code for it, and only while exactly one code request is open on this device (core/vault/signin-core.ts
 * `answerWithCode`). Anything else is a message as before, so a person never has a sentence swallowed; and a code the card could not take is
 * never a message either ("refused").
 */
import { t } from "@lingui/core/macro";
import type { SigninCore } from "@/core/vault/signin-core";

/**
 * What the composer does with `typed` when the person sends it: `sent` when it was taken as the code of the one sign-in waiting for one, `refused`
 * when it was that code and the sign-in could not take it (the card says why: the words are dropped, never sent as a message, and not left in the
 * composer to be sent again), `message` for everything else. Only the composer's own words are tried (`raw` is a chip's, a card's or a spoken send),
 * not with attachments staged, and only on a live chat. `signins` is the session's sign-in core, none before it is made; `say` tells a screen reader
 * what happened.
 */
export function routeCode(
  input: {
    readonly signins: Pick<SigninCore, "answerWithCode"> | undefined;
    readonly typed: string;
    readonly raw: string | undefined;
    readonly staged: boolean;
    readonly live: boolean;
  },
  say: (words: string) => void,
): "sent" | "refused" | "message" {
  if (input.raw !== undefined || input.staged || !input.live) return "message";
  const taken = input.signins?.answerWithCode(input.typed);
  if (taken === undefined) return "message";
  if (!taken.sent) {
    say(t`That code did not go to ${{ site: taken.site }}. The sign-in card says why.`);
    return "refused";
  }
  say(t`Code sent to ${{ site: taken.site }}`);
  return "sent";
}
