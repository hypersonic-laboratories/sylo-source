/**
 * The pure part of the Feed instructions sheet: the words, the limit and when Save is possible. The brief is the person's own words for what
 * their feed covers (client protocol rule 331); the sheet sends them as they are, trimmed at the ends, and never anywhere else.
 */
import { t } from "@lingui/core/macro";
import { FEED_BRIEF_MAX } from "@sylo/protocol/client/feed";

export const BRIEF_TITLE = () => t`Feed instructions`;
export const BRIEF_SUBTITLE = () =>
  t`Your feed is powered by the instructions below. Any edits that you make to this prompt will apply to future posts on the feed.`;
export const BRIEF_PLACEHOLDER = () => t`Add instructions…`;
export const BRIEF_FAILED = () => t`Feed prompt not saved.`;
/** The count shows from here, so a person writing a short brief never sees a number. */
export const BRIEF_COUNT_FROM = 1800;

/** A brief needs a character that shows (the edge refuses spaces and invisible marks alone). */
const VISIBLE = /[^\s\p{Cf}]/u;

const points = (text: string): number => [...text].length;

/** The text cut to the limit, by code points (a picture or an accent is one, as the wire counts them). */
export function clampBrief(text: string): string {
  const all = [...text];
  return all.length <= FEED_BRIEF_MAX ? text : all.slice(0, FEED_BRIEF_MAX).join("");
}

/** What the sheet shows for the draft: whether Save can be pressed, its label, and the count where there is one. */
export function briefView(draft: string, saved: string, saving: boolean): { canSave: boolean; save: string; count: string | null } {
  const text = draft.trim();
  const used = points(draft);
  return {
    canSave: !saving && VISIBLE.test(text) && text !== saved.trim(),
    save: saving ? t`Saving…` : t`Save`,
    count: used >= BRIEF_COUNT_FROM ? `${used} / ${FEED_BRIEF_MAX}` : null,
  };
}

/** What goes on the wire: the person's words, trimmed at the ends and no longer than the limit. */
export function briefToSend(draft: string): string {
  return clampBrief(draft.trim());
}
