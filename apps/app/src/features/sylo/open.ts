/**
 * Opening Your Sylo: a tap on Sylo (Chat's header, Today's pod line), or Chat's View on a way it
 * just kept. One call, whatever the window:
 *
 *   openYourSylo();                                   // the section it was on (the Journal at first)
 *   openYourSylo({ section: 'computer' });             // a section (an old id, `stickers` or `approvals`, lands on the one that took its place)
 *   openYourSylo({ section: 'achievements', sticker: 'hello-connected' }); // the book, with that sticker's sheet over it
 *
 * - The web beside the sidebar (≥ 600): Your Sylo opens as the right
 *   sidebar beside the page you're on (SyloPanel, drawn by the tabs' layout); the page stays.
 * - iOS, Android and the phone-width web: the /sylo sheet, as before.
 *
 * The panel's state lives here (one store, so the tabs' layout, the page frame and the panel agree);
 * it's this session's, never saved: a reload opens the app as you'd expect, without it.
 */
import { type Href, router } from "expo-router";
import { Dimensions } from "react-native";
import { create } from "zustand";

import { markStart } from "@/core/perf/marks";
import { shellGeometry } from "@/nav/sylonav/layout";
import { closeSidePanels } from "@/ui/side-panel";

import { type LegacySectionId, type SectionId, sectionAlias } from "./section";

export type SyloOpen = {
  section?: SectionId | LegacySectionId;
  /** A way in Your ways, which is no tab now: a caller that still names one lands on the Journal, and the way is not used. */
  way?: string;
  /** A sticker whose sheet opens over the book (its id; a secret slot's is "secret"). */
  sticker?: string;
};

/** A sticker's sheet, over Your Sylo (the web: a dialog over the page and the panel). */
export function stickerHref(id: string): Href {
  return `/sylo/sticker/${encodeURIComponent(id)}` as Href;
}

type SyloPanelState = {
  open: boolean;
  /** The section on show (kept between opens, as a sidebar keeps its place). */
  section: SectionId;
  /** Bumped on every open: the panel moves keyboard focus in. */
  seq: number;
  /** Bumped when Your Sylo is opened from its avatar (no section asked): the creature greets once (YourSyloScreen). */
  greet: number;
};

export const useSyloPanel = create<SyloPanelState>()(() => ({ open: false, section: "journal", seq: 0, greet: 0 }));

/** Whether Your Sylo opens as the panel here (the web beside the sidebar, or the desktop window beside its own), read at the tap. */
export function opensAsPanel(): boolean {
  return shellGeometry(Dimensions.get("window").width, true).panel !== null;
}

/** What had focus when the panel opened (Sylo, in Chat's header or on Today), to give it back on close. */
let opener: Element | null = null;

export function openYourSylo(o: SyloOpen = {}) {
  markStart("sylo");
  const section = sectionAlias(o.section);
  // a tap on the avatar asks for no section; a jump to a tab or a sticker is not a visit to the creature
  if (!o.section && !o.sticker) useSyloPanel.setState((s) => ({ greet: s.greet + 1 }));
  if (opensAsPanel()) {
    // the side panel takes the same edge: it gives way
    closeSidePanels();
    if (!useSyloPanel.getState().open) opener = typeof document !== "undefined" ? document.activeElement : null;
    useSyloPanel.setState((s) => ({ open: true, section: section ?? s.section, seq: s.seq + 1 }));
    if (o.sticker) router.push(stickerHref(o.sticker));
    return;
  }
  // the sheet: Your Sylo opens on the section, then pushes the sticker's sheet over it (YourSyloScreen)
  const q = [section && `section=${section}`, o.sticker && `sticker=${encodeURIComponent(o.sticker)}`].filter(Boolean).join("&");
  router.push((q ? `/sylo?${q}` : "/sylo") as Href);
}

export function closeYourSylo() {
  useSyloPanel.setState({ open: false });
}

/** The element that opened the panel, once (the panel gives focus back to it when it closes). */
export function takeOpener(): Element | null {
  const o = opener;
  opener = null;
  return o && o.isConnected ? o : null;
}

/** The section the panel shows (the segments write it). */
export function showSection(section: SectionId) {
  useSyloPanel.setState({ section });
}
