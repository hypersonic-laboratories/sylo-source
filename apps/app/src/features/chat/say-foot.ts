import { announce } from "@/design";

/** A change under a message of the person's (still sending, trying, the answer), said politely to a screen reader on every platform. */
export function sayFoot(words: string): void {
  announce(words);
}
