/** What the composer's one button does: send what's written, or with nothing written while your Sylo replies, stop the reply. */
export type PrimaryAction = "send" | "stop" | "none";

export function primaryAction(draft: string, isReplying: boolean): PrimaryAction {
  if (draft.trim() !== "") {
    return "send";
  }
  return isReplying ? "stop" : "none";
}

/** Whether Enter sends on this keyboard: on the web, Enter sends and Shift+Enter starts a new line; phones keep Return for new lines. */
export function isSendKey(key: string, isShift: boolean, isWeb: boolean): boolean {
  return isWeb && key === "Enter" && !isShift;
}
