/**
 * ChatAsks: everything that waits on you, in the conversation at its end, after the newest row: an action held for its Undo, your Sylo's approvals,
 * confirm cards, Vault requests, a task's hand-over, Locked asks and routines. An ask docked over the composer read as a layer on top of
 * the chat, was squeezed to a share of the screen and scrolled inside itself; here each card is whole, scrolls with the chat, and is glass over a
 * picture or the Sylo sky, as the chat's other cards are.
 *
 *   ┌ transcript ────────────────────────────┐
 *   │ …the newest reply                      │
 *   │ ╭ Sylo drafted an email ─────────────╮ │  each kind in its own column (./AskColumn.tsx), oldest kind first, as the docks stood
 *   │ │ …            [ Not now ] [ Send ]  │ │
 *   │ ╰────────────────────────────────────╯ │
 *   │ ( Message Sylo…                     ↑ ) │
 *   └────────────────────────────────────────┘
 *
 * - The transcript's footer (Transcript's `footer`): mounted once for the list's life, so a card keeps its state, its press rest and its morph while new
 *   rows arrive above it. A card waits at the end of the conversation, which is where "now" is; you can scroll away from it, and the jump-to-latest
 *   circle brings you back to it.
 * - Each kind keeps its own rules (who it belongs to, how it is answered, what it says to a screen reader): this file only places them.
 */
import { memo } from "react";

import { lateComponent } from "@/lazy";
import { RELEASE } from "@/release";
import { ApprovalDock } from "../approval/ApprovalDock";
import { ConfirmDock } from "../confirm/ConfirmDock";
import { HeldDock } from "../held/HeldDock";
import { LockedAskDock } from "../locked-asks/LockedAskDock";
import { NeedsDock } from "../needs/NeedsDock";
import { VaultRequestDock } from "../vault/VaultRequestDock";
import { AskPlace } from "./AskColumn";

// routines start empty: the web draws them once the page has settled (src/lazy)
const RoutineDock = lateComponent("RoutineDock");

export const ChatAsks = memo(function ChatAsks({ name, onGrow, overComposer = false }: { name: string; onGrow: () => void; overComposer?: boolean }) {
  return (
    <AskPlace value={overComposer ? "composer" : "chat"}>
      {/* an action going out under a pre-approval: its seconds with Undo, then what came of it */}
      <HeldDock onGrow={onGrow} />
      <ApprovalDock name={name} onGrow={onGrow} />
      {/* at Conservative, your Sylo's confirm cards: Allow or Not now, before it changes what it keeps or starts work */}
      <ConfirmDock name={name} onGrow={onGrow} />
      {/* your Sylo asking to save or update a login or a card, or to change its level: Open the Vault's form, or Change it */}
      <VaultRequestDock name={name} onGrow={onGrow} />
      {/* lab: a task of another chat asking for a sign-in or a hand-over, named by its task */}
      <NeedsDock name={name} onGrow={onGrow} />
      {/* your Sylo asking to look in Locked for one request, or to move files into it: the person's own check answers */}
      <LockedAskDock name={name} onGrow={onGrow} />
      {RELEASE.chat.routineCards ? <RoutineDock name={name} onGrow={onGrow} /> : null}
    </AskPlace>
  );
});
