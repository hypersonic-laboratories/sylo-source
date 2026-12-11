import { plural, t } from "@lingui/core/macro";

/** What Customize says and hands to Chat. */

/** What "Create your own" puts in the composer (never sent): Chat is where your Sylo makes it. The starter tasks' own-face row says the same words. */
export const ownAvatarPrompt = () => t`Generate my own avatar`;

export const CUSTOMIZE_LINES = {
  get name() {
    return t`Name`;
  },
  get avatar() {
    return t`Avatar`;
  },
  get highlight() {
    return t`Highlight colour`;
  },
  get soul() {
    return t`Soul`;
  },
  get edit() {
    return t`Edit`;
  },
} as const;

/** Soul: Sylo's personality, shown in Customize and edited in a sheet. Plain words, no file names. */
export const SOUL_LINES = {
  /** Under the group: what it is and when a change takes hold. */
  note: (name: string) => t`How ${name} sounds and what it cares about. ${name} reads it before every reply, so a change counts from the next one.`,
  get isDefault() {
    return t`What every Sylo starts with`;
  },
  get isEdited() {
    return t`Written by you`;
  },
  get waiting() {
    return t`Saving…`;
  },
  get offline() {
    return t`Waiting to connect`;
  },
  editLabel: (name: string) => t`Edit ${name}’s soul`,
  get title() {
    return t`Soul`;
  },
  lede: (name: string) => t`Write who ${name} is in your own words: how it talks, what it values, what it never does.`,
  get placeholder() {
    return t`How should it sound? What does it care about?`;
  },
  get reset() {
    return t`Reset to default`;
  },
  get cancel() {
    return t`Cancel`;
  },
  get save() {
    return t`Save`;
  },
  get saving() {
    return t`Saving…`;
  },
  get blank() {
    return t`Write something, or reset to the default.`;
  },
  more: (lines: number) => plural(lines, { one: "and # more line", other: "and # more lines" }),
  get kept() {
    return t`Your unsaved changes are still here.`;
  },
  full: (name: string, percent: number) => t`${percent}% of what ${name} can read`,
  over: (name: string, characters: number) =>
    plural(characters, {
      one: `Too long for ${name} to read all of it. Take out about # character.`,
      other: `Too long for ${name} to read all of it. Take out about # characters.`,
    }),
  get failed() {
    return t`Couldn’t save that. Try again.`;
  },
} as const;
