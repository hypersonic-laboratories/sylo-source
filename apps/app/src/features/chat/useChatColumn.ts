import { useWindowDimensions } from "react-native";
import { useDeskOpen, useDeskWidth } from "@/features/sidechats/deskSidebar";
import { useSyloPanel } from "@/features/sylo/open";
import { CHAT_BESIDE_W, useBesideShown } from "@/nav/chat-beside";
import { shellGeometry } from "@/nav/sylonav/layout";

import { useDockWidth } from "./cards/artifacts/ReaderDock";
import { chatColumn, chatMax, columnEdge } from "./column";

/**
 * The page Chat is drawn in (./column.ts): from the page the shell leaves Chat, less the docked reader; on a
 * phone, the window; and whether the desktop shell is beside it (it caps the column; a phone, a foldable and a tablet do not). The one page every size below reads, so the column and the widest it goes can never disagree.
 */
function useChatPage(): { page: number; shell: boolean } {
  const { width } = useWindowDimensions();
  const panelOpen = useSyloPanel((s) => s.open);
  const dock = useDockWidth();
  const shell = shellGeometry(width, panelOpen, useDeskOpen(), useDeskWidth());
  // the website's main chat beside a page (nav/chat-beside.ts) is a column of its own: its page is that column
  const beside = useBesideShown();
  if (beside) return { page: CHAT_BESIDE_W, shell: shell.sidebar };
  return { page: shell.main - dock, shell: shell.sidebar };
}

const chatMaxOf = ({ page, shell }: { page: number; shell: boolean }) => chatMax(page, shell);
const chatColumnOf = ({ page, shell }: { page: number; shell: boolean }) => chatColumn(page, shell);
const columnEdgeOf = ({ page, shell }: { page: number; shell: boolean }) => columnEdge(page, shell);

/** The widest the transcript column goes in this page (./column.ts): the transcript's rows, the composer's dock and the held rows are sized to it. */
export function useChatMax(): number {
  return chatMaxOf(useChatPage());
}

/** The transcript column's width here (./column.ts). */
export function useChatColumn(): number {
  return chatColumnOf(useChatPage());
}

/** How far the column's edges stand in from the page's (./column.ts `columnEdge`): where the header's buttons stand, so they sit on the bubbles' and the composer's edges. */
export function useColumnEdge(): number {
  return columnEdgeOf(useChatPage());
}
