/** The words of a Mac's refusals that mean the person's own use of it is in the way (their mouse or keyboard, a window that moved or is covered). */
export const TAKEN_OVER_MESSAGE = "The person started using their Mac partway through, so it stopped there. Some of it may have happened.";
export const PERSON_ACTIVE_MESSAGE = "The person is using their Mac right now, so nothing was done there.";
export const OBSCURED_MESSAGE = "The window moved, or something covers it.";

const IN_THE_WAY = [TAKEN_OVER_MESSAGE, PERSON_ACTIVE_MESSAGE, OBSCURED_MESSAGE];

/** Whether the text of a `sylo mac` error says the person's own use of their Mac turned the call away. */
export function inTheWay(text: string): boolean {
  return IN_THE_WAY.some((words) => text.includes(words));
}
