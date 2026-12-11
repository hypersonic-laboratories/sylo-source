/** Whether the desktop app holds a version for the person to act on (core/desktop/update.ts): false in a browser tab and on a phone, which ask nothing. */
import { updateWaiting } from "@/core/desktop/update";
import { useAppUpdate } from "./use-app-update";

export function useUpdateWaiting(): boolean {
  return updateWaiting(useAppUpdate());
}
