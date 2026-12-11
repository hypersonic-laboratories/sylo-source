/**
 * The starter notes: the facts of setting up that say the person started their Sylo and who it works for. The start date shows as one row of
 * the person's box ("With your Sylo since"), so neither note is listed as a fact or under "Also noted". A starter note is one of the setup
 * source's (`isSetupSource`) that is not about the Sylo itself: the Sylo's own setup facts stay on its page.
 *
 *   starterIds(lines, sources)   the ids of the lines that are starter notes
 */
import { SYLO_SUBJECT } from "@sylo/mepedia/seed";
import type { ListedSource } from "@sylo/protocol/client/frames";
import { useMemo } from "react";

import { isSetupSource } from "../sources/view";
import type { NotedLine } from "./source";

/** Whether a line is a starter note, given the ids of the setup source. */
export function isStarter(line: Pick<NotedLine, "sources" | "about">, setup: ReadonlySet<string>): boolean {
  if (setup.size === 0 || !(line.sources ?? []).some((ref) => setup.has(ref.source))) return false;
  return !(line.about ?? []).some((subject) => subject.kind === SYLO_SUBJECT.kind && subject.name === SYLO_SUBJECT.name);
}

/** The ids of the lines that are starter notes. */
export function starterIds(lines: readonly NotedLine[], sources: readonly Pick<ListedSource, "source" | "kind" | "title">[]): ReadonlySet<string> {
  const setup = new Set(sources.filter(isSetupSource).map((each) => each.source));
  return new Set(lines.filter((line) => isStarter(line, setup)).map((line) => line.id));
}

/** The same, kept while neither the lines nor the sources change. */
export function useStarterIds(lines: readonly NotedLine[], sources: readonly Pick<ListedSource, "source" | "kind" | "title">[]): ReadonlySet<string> {
  return useMemo(() => starterIds(lines, sources), [lines, sources]);
}
