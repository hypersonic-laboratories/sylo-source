/**
 * Whether this session may change the Drive. A browser's companion reads the person's files but the edge refuses every write from it (`device_required`,
 * client protocol rule 779), so its screens offer no Move to Trash, Move or Rename rather than a button that can only fail.
 *
 *   canWriteDrive()                 // false on a companion, true on a device
 */
import { onCompanion } from "@/features/chat/browser/live/use-task";

export const canWriteDrive = (): boolean => !onCompanion();
