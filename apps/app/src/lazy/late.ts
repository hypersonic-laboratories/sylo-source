/**
 * What the web build fetches after the chat is up instead of with it: the screens of every route but Chat's, onboarding's and the
 * browser sign-in's (./screens), and the panels and layers that start closed or quiet (Your Sylo's panel, the celebration over everything, the call, the
 * deletion notice, the saved-file line, the routine and deal layers, the tasks sheet, the document reader). They are one chunk, so a visit to
 * any of them is one request, and nothing in it is shared between chunks (a module two chunks share is sent up front). Phones read this file as
 * an ordinary import. Ask for a component through `lateComponent` (./index), for a screen through `lateScreen` (./screen).
 */

export { AudioDock, GlobalPlayerSlot } from "@/audio/GlobalPlayerSlot";
export { TasksPanel } from "@/features/background/TasksPanel";
export { CallDock } from "@/features/call/CallDock";
export { DocumentReader } from "@/features/chat/cards/artifacts/DocumentReader";
export { DealLayer } from "@/features/chat/cards/DealLayer";
export { ImportBubble } from "@/features/chat/paste/ImportBubble";
export { SavedDock } from "@/features/chat/saved/SavedDock";
export { BannerHost } from "@/features/notify/BannerHost";
export { TermsSheetHost } from "@/features/people/TermsSheet";
export { RoutineDock } from "@/features/routines/RoutineDock";
export { DeletionNotice } from "@/features/settings/DeletionNotice";
export { CelebrationHost } from "@/features/stickers/celebrate/CelebrationHost";
export { SyloPanel } from "@/features/sylo/SyloPanel";
export { SCREENS } from "./screens";
