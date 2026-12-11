/** What the temporary chat's hat does when tapped: it opens one, and it closes one that has no message yet; once the first message is said the chat is temporary for good. */
export type HatAction = "begin" | "end" | undefined;

export function hatAction(input: { readonly offered: boolean; readonly open: boolean; readonly started: boolean }): HatAction {
  if (input.open) {
    return input.started ? undefined : "end";
  }
  return input.offered ? "begin" : undefined;
}
