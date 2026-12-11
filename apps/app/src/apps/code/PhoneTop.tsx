/**
 * The top a page of Code has on a phone while it has no header of its own (off, the layout's wait, the first list not in yet): the sidebar's ☰ at the
 * top left and your Sylo's face, as every tab's page has them (nav/TabHeader.tsx). The bar holds apps only, so without it these pages had no way to the
 * sidebar. A wide window has both on its rail. A thread and the new session have Code's own header (./CodeHeader.tsx).
 */
import { TabHeaderRow } from "@/nav/TabHeader";
import { useWideShell } from "@/nav/use-wide";

export function PhoneTop() {
  return useWideShell() ? null : <TabHeaderRow />;
}
