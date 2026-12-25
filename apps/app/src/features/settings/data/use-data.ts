/**
 * Which source Data controls runs on, and what this build's release cut says of it. This is the one place that knows there are two:
 *
 *   a build with a backend   Mepedia's own live source, and "Download your data" of the whole account, made on this device, where the
 *                            cut has it (`RELEASE.settings.dataDownload`; ./live-download) (`liveData`)
 *   the sample-data build    the sample pages' Mepedia or one of its dev states, its own download of the samples (./sample-download),
 *                            and the designed page whole (`sampleData`)
 *
 *   const source = useDataSource();
 *   source.mepedia     // what the rows over Mepedia are worked out from (./view); absent in a build without the Mepedia tab
 *   source.download    // "Download your data": the whole account on this device, or the samples in the sample-data build
 *   source.Designed    // the banner and the wipe, drawn round those rows: samples only, and only where the cut has them
 *   DATA_CUT           // which of the rows this build has at all (release.ts)
 *
 * Mepedia's source is the one its own tab runs on (features/mepedia/noted/use-noted): the rows here and the pages they open read the
 * same notes, and an export started here is the one Mepedia's own panel shows.
 *
 * Dev, in the sample-data build only (/settings/data?notes=…): the page on a pretend session, as Mepedia's own dev states stand one up.
 * Each stays until another is asked for, so a row can be pressed and the page it opens runs on the same pretend session.
 *
 *   listed      fourteen notes
 *   one         a single note
 *   more        a hundred and thirty notes, fifty loaded: the number is your Sylo's own total
 *   empty       nothing noted yet: nothing to export, nothing to forget
 *   older       a Sylo that can't list its notes: no number, and each page says so for itself
 *   sealed      your Sylo is sealed, with no keys
 *   offline     the connection drops for good a moment after the notes are read: the number goes
 *   unread      a connection that never opens
 *   no-import   a Mepedia that can't bring lines in: no Import memory row
 *   reads       a Mepedia that only reads (the sample pages' lines): no export, no forget, no number
 *   off         back on the sample pages
 */
import { useMemo } from "react";

import { MOCK } from "@/api/config";
import type { MepediaSource } from "@/features/mepedia/noted/source";
import { devStateName, pretendNotes, setDevNoted, setDevSource, useMepediaSource } from "@/features/mepedia/noted/use-noted";
import { RELEASE } from "@/release";

import { DesignedData } from "../DataScreen";

import { liveDownload } from "./live-download";
import { sampleDownload } from "./sample-download";
import type { DataSource, DownloadSource } from "./source";
import type { DataCut } from "./view";

/** What this build has of the rows over Mepedia: Settings' own switch for them in a build with the Mepedia tab, and the page of the setting. */
export const DATA_CUT: DataCut = { notes: RELEASE.settings.dataNotes && RELEASE.tabs.mepedia, keeping: RELEASE.mepedia.keeping };

/** A build with a backend: Mepedia's source, where the build has the tab, the download, where its cut has it, and nothing of the designed page. */
export function liveData(mepedia: MepediaSource | undefined, download?: DownloadSource): DataSource {
  return { ...(mepedia === undefined ? {} : { mepedia }), ...(download === undefined ? {} : { download }) };
}

/** The sample-data build: the same, and the designed page whole on its sample stores. */
export function sampleData(mepedia: MepediaSource | undefined, download?: DownloadSource): DataSource {
  return { ...liveData(mepedia, download), Designed: DesignedData };
}

/**
 * What a build is, as far as this page goes: whether it runs on samples, has the Mepedia tab, shows the designed page's sample parts, and
 * has "Download your data".
 */
export type DataBuild = { readonly mock: boolean; readonly tab: boolean; readonly extras: boolean; readonly download: boolean };

/**
 * The source for a build. The designed page whole is handed over only where the build runs on samples and its cut shows the parts with
 * nothing behind them: a build with a backend gets the live adapter whatever its cut says, and so does the store cut on samples. The
 * download is the whole account's in a build with a backend, and never on samples; the samples' own on samples, and never with a backend.
 */
export function dataSourceFor(mepedia: MepediaSource, build: DataBuild): DataSource {
  const tab = build.tab ? mepedia : undefined;
  if (build.mock) {
    // the designed page always had its download: it keeps it, now through the same row
    const download = build.download || build.extras ? sampleDownload : undefined;
    return build.extras ? sampleData(tab, download) : liveData(tab, download);
  }
  return liveData(tab, build.download ? liveDownload : undefined);
}

const BUILD: DataBuild = { mock: MOCK, tab: RELEASE.tabs.mepedia, extras: true, download: RELEASE.settings.dataDownload };

/** The source this build's Data controls runs on. */
export function useDataSource(): DataSource {
  const mepedia = useMepediaSource();
  return useMemo(() => dataSourceFor(mepedia, BUILD), [mepedia]);
}

export const DATA_DEV_STATES = ["listed", "one", "more", "empty", "older", "sealed", "offline", "unread", "no-import", "reads"] as const;
export type DataDevState = (typeof DATA_DEV_STATES)[number];

const NO_IMPORT = "data:no-import";

/**
 * Dev, in the sample-data build only: stands Mepedia, and so this page, on one of the states above, or back on the sample pages for any
 * other word. Without a word nothing changes. Call it from a layout effect, as Mepedia's own `setDevNoted`.
 */
export function setDevData(state: string | undefined): void {
  if (!MOCK || state === undefined) return;
  if (state === "no-import") {
    if (devStateName() === NO_IMPORT) return;
    // a pretend session whose notes can be read, corrected and forgotten, with no way to bring lines in
    const pretend = pretendNotes("listed");
    if (pretend === undefined) return;
    const { noted, hasPages, pages, keeping } = pretend;
    setDevSource(NO_IMPORT, { noted, hasPages, pages, ...(keeping === undefined ? {} : { keeping }) });
    return;
  }
  // Mepedia's own names, but `reads`, which it calls `sample`; any other word puts the samples back
  setDevNoted(state === "reads" ? "sample" : DATA_DEV_STATES.some((known) => known === state) ? state : "off");
}
