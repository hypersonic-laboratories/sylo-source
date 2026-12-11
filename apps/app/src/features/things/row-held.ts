/**
 * Whether a draggable row is held now, anywhere (./Reorder.tsx sets it as a row lifts and lets go): the list it is in stops scrolling meanwhile, so
 * the list cannot scroll under the finger (features/sidechats/SidebarBody.tsx, ./ThingsScreen.tsx). Its own file, so a list reads it without the
 * gesture library.
 *
 *   const held = useRowHeld((s) => s.held);   // <ScrollView scrollEnabled={!held}>
 */
import { create } from "zustand";

export const useRowHeld = create<{ held: boolean }>(() => ({ held: false }));
