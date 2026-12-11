import { t } from "@lingui/core/macro";

/** The sentences of the Custom words screen and its sheet, in one place. */

export const title = (): string => t`Custom words`;
/** The row in Settings, and the lede of the screen. */
export const subtitle = (): string => t`Names and terms your Sylo should hear right`;

export const emptyTitle = (): string => t`No custom words yet`;
export const emptyBody = (): string => t`Add the names and terms your Sylo gets wrong, like people, places and products. It will write them the way you do.`;
export const add = (): string => t`Add a word`;

export const olderTitle = (): string => t`Update your Sylo to use custom words`;
export const olderBody = (): string => t`Your Sylo is from before custom words. Once it’s updated, your list works here.`;

export const offline = (): string => t`You’re offline. Changes save when you’re back.`;
export const offlineUnknown = (): string => t`You’re offline. Your words show when you’re back.`;
export const loading = (): string => t`Reading your words…`;
export const waiting = (): string => t`Saving…`;

export const saveFailed = (): string => t`Couldn’t save that. Try again`;

export const sheetAdd = (): string => t`Add a word`;
export const sheetEdit = (): string => t`Edit word`;
export const wordLabel = (): string => t`Word`;
export const wordPlaceholder = (): string => t`How you write it`;
export const heardLabel = (): string => t`Sounds like`;
export const heardPlaceholder = (): string => t`A spelling to put right`;
export const heardHelp = (): string => t`Spellings your Sylo hears instead, like “silo” for Sylo. Optional.`;
export const heardFull = (): string => t`Five is the most`;

export const deletedLine = (word: string): string => t`Deleted “${word}”`;
export const soundsLike = (line: string): string => t`Sounds like ${line}`;
export const count = (n: number, max: number): string => t`${n} of ${max} words`;
