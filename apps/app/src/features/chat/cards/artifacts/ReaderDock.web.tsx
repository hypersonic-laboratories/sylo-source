/**
 * The docked reader (desktop and wide web): a document opens beside the chat, which keeps its measure and stays live. It is the right side panel
 * (@/ui/side-panel), the one container the live browser and the details open in: one width, drag its edge to resize, kept on this device.
 *
 * - Expand fills the page, with the chat still mounted under it (its scroll place and its draft wait there); Esc brings it back, and Esc again
 *   closes it.
 * - Clicking another card swaps the document in place; no tabs. Its title lists the chat's documents when there are two or more.
 * - A window too narrow to hold both (ui/side-panel/geometry.ts) gets no dock: the document opens full screen instead.
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import type { ReactNode } from "react";
import { useLanguageUpdates } from "@/i18n/Provider";
import { lateComponent } from "@/lazy";
import { useEscape } from "@/ui/escape";
import { SidePanel } from "@/ui/side-panel/SidePanel";
import { useSidePanel, useSidePanelRoom } from "@/ui/side-panel/use-side-panel";
import { closeDock, toggleExpanded, useReaderDock } from "./dock";

// the reader opens on a press: the web fetches it once the page has settled (src/lazy)
const DocumentReader = lateComponent("DocumentReader", "now");

/** The width the panel takes from the chat's page, so what is sized to the page (its column) sizes to what is left. */
export function useDockWidth(): number {
  return useSidePanelRoom();
}

export function ReaderFrame({ children }: { children: ReactNode }) {
  const opened = useReaderDock((s) => s.opened);
  const { fits } = useSidePanel();
  return (
    <>
      {children}
      {opened !== null && fits ? <Reader opened={opened} /> : null}
    </>
  );
}

function Reader({ opened }: { opened: NonNullable<ReturnType<typeof useReaderDock.getState>["opened"]> }) {
  useLanguageUpdates();
  const expanded = useReaderDock((s) => s.expanded);
  // out of Expand first, then the reader itself: this layer is the newer of the panel's two
  useEscape(expanded, () => toggleExpanded(), { fromField: false });
  return (
    <SidePanel label={t`Document reader`} kind="detail" onDismiss={closeDock} expanded={expanded} surface="none">
      <DocumentReader
        mode="dock"
        turn={opened.turn}
        id={opened.id}
        from={opened.from ? { label: opened.from.label, open: () => router.push(opened.from?.href as Href) } : undefined}
        expanded={expanded}
        onExpand={toggleExpanded}
        onBack={closeDock}
        onPick={(e) => useReaderDock.setState({ opened: { turn: e.turn, id: e.doc.id } })}
      />
    </SidePanel>
  );
}
