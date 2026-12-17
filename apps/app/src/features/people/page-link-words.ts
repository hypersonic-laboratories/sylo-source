import { t } from "@lingui/core/macro";
/**
 * The words of the Mepedia links (./page-link.ts): the contact page's Mepedia row and its picker, the one-time offer in the person's Sylo's
 * voice, and the chip on a person page. Plain and short: the link is the person's alone, and the contact is never told.
 */

export const PAGE_WORDS = {
  group: (): string => t`Mepedia`,
  openHint: (): string => t`Opens the page in Mepedia`,
  link: (): string => t`Link a page`,
  linkHint: (): string => t`Choose a person page in your Mepedia`,
  unlink: (): string => t`Unlink`,
  unlinkPage: (page: string): string => t`Unlink the ${page} page`,
  gone: (): string => t`This page isn’t in your Mepedia anymore`,
  note: (name: string): string => t`Only you see this. ${name} isn’t told.`,
  pickerNote: (): string => t`Only you see this. Your contact isn’t told, and the page stays as it is.`,
  noPages: (): string => t`There are no person pages in your Mepedia yet.`,
  linkedTo: (name: string): string => t`Linked to ${name}`,
  linkTo: (page: string): string => t`Link the ${page} page`,
  offer: (name: string, page: string): string => t`Is this the ${name} on your ${page} page?`,
  yes: (): string => t`Yes`,
  yesName: (page: string): string => t`Yes, link the ${page} page`,
  notThis: (): string => t`Not this one`,
  skip: (): string => t`Skip`,
  linked: (page: string): string => t`Linked to your ${page} page`,
  unlinked: (): string => t`Unlinked. The page stays as it is.`,
  chip: (name: string): string => t`Your contact · ${name}`,
  unlinkContact: (name: string): string => t`Unlink ${name} from this page`,
  cancel: (): string => t`Cancel`,
};
