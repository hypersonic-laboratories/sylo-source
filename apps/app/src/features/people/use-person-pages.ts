/**
 * The person's Mepedia person pages, for the links to them (./page-link.ts): read from Mepedia's own source, the one its screens read, and
 * held to what a link needs (id, title, subject). The person's own page is not among them. While Mepedia's first read is out, `loading`.
 */
import { useMemo, useSyncExternalStore } from "react";
import { useMepediaSource } from "@/features/mepedia/noted/use-noted";
import type { PagesState } from "@/features/mepedia/pages/source";
import { YOU } from "@/features/mepedia/types";
import { type PersonPage, personPages } from "./page-link";

const NONE: PagesState = { pages: [], loading: false };
const never = () => () => undefined;
const nothing = () => NONE;

export function usePersonPages(): { readonly pages: readonly PersonPage[]; readonly loading: boolean } {
  const source = useMepediaSource().pages;
  const state = useSyncExternalStore(source?.subscribe ?? never, source?.getState ?? nothing, source?.getState ?? nothing);
  const pages = useMemo(() => personPages(state.pages, YOU), [state.pages]);
  return { pages, loading: state.loading };
}
