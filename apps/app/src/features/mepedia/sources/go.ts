/**
 * Where a tap on a source goes: to the source's own screen (/mepedia/sources/<id>), and an import's to its Importing view (../imports/routes). That screen holds the link to the source itself up
 * top (the message in Chat, the side chat, or the guide's words) and then every fact that rests on it, so a tap on a source means one thing
 * wherever the source is drawn: the Sources list, Recent sources, a fact's From line, a page's references. A deleted source opens it too: the
 * screen says it was deleted and keeps the facts it left.
 */
import type { ListedSource } from "@sylo/protocol/client/frames";
import { router } from "expo-router";

import { sourceHome } from "../imports/routes";

/** The tap on a source: its own screen, and for an import its Importing view (the one place an import is). */
export function useGoToSource(): (source: ListedSource) => void {
  return (source) => router.push(sourceHome(source));
}
