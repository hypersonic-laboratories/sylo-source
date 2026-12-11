/**
 * Setup, page 2: the three switches in System Settings that let your Sylo work on this Mac (Accessibility, Screen Recording, Full Disk Access),
 * each with what it lets your Sylo do and one verb, Enable, which opens that pane with the Mac's guide over it. A grant shows here by
 * itself (the Mac's status is read again whenever it changes). Full Disk Access is optional; the others are what the page asks for before
 * Continue (the pages that use this step decide that). Screen Recording and Full Disk Access take effect once Sylo reopens, so after asking
 * for either the page offers Reopen Sylo. Under them, Apps has macOS ask once about each of the common apps, now, while the person is at the Mac.
 */
import type { HandsState } from "@/core/desktop/hands-commands";

import { Note, usePermissionRows, Well } from "./parts";

export function PermissionsStep({ state }: { state: HandsState }) {
  const rows = usePermissionRows(state);
  return (
    <>
      <Well inset={68}>{rows}</Well>
      <Note at="permission" inset={false} />
    </>
  );
}
