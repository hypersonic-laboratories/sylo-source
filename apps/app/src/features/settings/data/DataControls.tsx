/**
 * Data controls (Settings): what your Sylo keeps about you and your say over it, on what Mepedia does for real, and Delete account.
 *
 *   Data controls
 *   ┌ Who receives what you write …                                   › ┐   as before (../DeleteAccountScreen)
 *   └─────────────────────────────────────────────────────────────────────┘
 *   ┌ Activity     What you and your Sylo did to your things           › ┐   the person's own log, always on (../activity)
 *   └─────────────────────────────────────────────────────────────────────┘
 *   App activity
 *   A private, encrypted record of how the app runs on this device …
 *   ┌ Include error text   Adds error messages to the record …               (o) ┐   off until turned on, per device, the whole row is the switch (core/diagnostics/detail-setting)
 *   └─────────────────────────────────────────────────────────────────────┘
 *   Memory
 *   ┌ Memory settings        What Sylo keeps, and exporting or …       › ┐   each closes Settings and opens its page in Mepedia:
 *   │ Import memory          From ChatGPT and others, into Mepedia     › │   Memory is the one page that holds what Sylo keeps, the
 *   └─────────────────────────────────────────────────────────────────────┘   facts' export and Forget everything (nothing of it is here)
 *   Your facts live in Mepedia, so these open there.
 *   Your data
 *   ┌ Download your data    Your whole account, as one file  Export ┐   the whole account, packed on this device, with
 *   └────────────────────────────────────────────────────────────────────────┘   its progress and Cancel (./DownloadRow)
 *   Delete account
 *   ┌ … [ Hold to delete your account ]                                  ┐   as before (../DeleteAccountScreen), untouched
 *   └─────────────────────────────────────────────────────────────────────┘
 *
 * - One page, whatever it runs on: it draws a `DataSource` (./source) and never asks which. Every row and every word is worked out in
 *   ./view from Mepedia's own source; this file draws them.
 * - A row is there only where the page it opens is drawn (./view `opens`, Mepedia's own rule for its routes). A page that can do
 *   nothing just now (not connected, your Sylo sealed, an older Sylo) says so itself, in its own words.
 * - Nothing here moves a control under a finger: the rows keep their places whatever the connection does.
 * - The rows over Mepedia close Settings (the shell's `leaveTo`), and the place is kept (../shell/place): opening Settings again within
 *   a while comes back to this page.
 * - "Download your data" is whichever the build has (`source.download`): the whole account, assembled and opened on this device, in a
 *   build with a backend; the samples in the sample-data build. One row, one interface.
 * - The wipe has no backend. It is the sample-data build's (`source.Designed`, handed over to the sample-data build alone),
 *   and a build with a backend is never handed it.
 *
 * Dev, in the sample-data build only: /settings/data?notes=listed|one|more|empty|older|sealed|offline|unread|no-import|reads|off (the
 * page on a pretend session: ./use-data) · ?autoplay=memory|import (that row taken after a beat: Settings goes, its page
 * opens in Mepedia, the globe under it).
 */
import { type Href, useLocalSearchParams } from "expo-router";
import { useEffect, useLayoutEffect } from "react";

import { useDetailSetting } from "@/core/diagnostics/use-detail-setting";
import type { MepediaSource } from "@/features/mepedia/noted/source";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { useImportCandidate, useImportLive } from "../../mepedia/imports/use-import-live";
import { ACTIVITY_WORDS } from "../activity/model";
import { DeleteAccountScreen } from "../DeleteAccountScreen";
import { DETAIL_WORDS } from "../detail-words";
import { ACTIVITY, IMPORT, KEEPING } from "../glyphs";
import { Group, Row, ToggleRow } from "../parts";
import { useSettingsShell } from "../shell/context";
import { keepPlace } from "../shell/place";
import { DownloadRow } from "./DownloadRow";
import { DATA_CUT, setDevData, useDataSource } from "./use-data";
import { dataView, IMPORTING_HINT, IMPORTING_PAGE, type LeavingRow } from "./view";

export function DataControls() {
  useLanguageUpdates();
  // dev: the page on a pretend session, stood up before the first paint
  const { notes: dev } = useLocalSearchParams<{ notes?: string }>();
  useLayoutEffect(() => setDevData(dev), [dev]);
  const source = useDataSource();
  const rows = (
    <>
      <Group>
        <Row
          icon={ACTIVITY}
          title={ACTIVITY_WORDS.row}
          line={ACTIVITY_WORDS.rowLine}
          href={"/settings/activity" as Href}
          accessibilityHint={ACTIVITY_WORDS.rowHint}
        />
      </Group>
      <Group title={DETAIL_WORDS.group} noteAbove={DETAIL_WORDS.note} plain>
        <DetailSwitch />
      </Group>
      <MepediaRows mepedia={source.mepedia} />
      <DownloadRow download={source.download} />
    </>
  );
  // the designed page whole is the sample-data build's alone: a build with a backend has no `Designed` to draw, whatever its cut says
  const { Designed } = source;
  return Designed ? <Designed>{rows}</Designed> : <DeleteAccountScreen>{rows}</DeleteAccountScreen>;
}

/** "Include error text": whether this device's diagnostic log may hold error messages (kept per device, off until turned on). */
function DetailSwitch() {
  useLanguageUpdates();
  const [isOn, setOn] = useDetailSetting();
  return <ToggleRow title={DETAIL_WORDS.title} line={DETAIL_WORDS.line} value={isOn} onChange={setOn} />;
}

/** Memory: the rows over Mepedia, the same wherever the page is drawn. */
function MepediaRows({ mepedia }: { mepedia: MepediaSource | undefined }) {
  useLanguageUpdates();
  const shell = useSettingsShell();
  const name = useAgentName();
  const { autoplay } = useLocalSearchParams<{ autoplay?: string }>();
  const view = dataView(mepedia, { name, cut: DATA_CUT });

  // Settings goes and the page opens in Mepedia, the globe under it; the place here is kept for a return
  const leave = (row: LeavingRow) => {
    keepPlace("/settings/data", Date.now());
    shell.leaveTo(row.href as Href);
  };

  // dev: a row taken after a beat, as a finger would take it
  const taken = (view.memory?.rows ?? []).find((row) => row.page === autoplay);
  const takes = __DEV__ && taken !== undefined;
  useEffect(() => {
    if (!takes || taken === undefined) return;
    const t = setTimeout(() => leave(taken), 1600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [takes]);

  if (view.memory === undefined) return null;
  return (
    <Group title={view.memory.title} note={view.memory.note}>
      {view.memory.rows.map((row) =>
        row.page === "import" ? (
          <ImportRow key={row.page} row={row} leave={leave} />
        ) : (
          <Row
            key={row.page}
            icon={KEEPING}
            title={row.title}
            line={row.line}
            href={row.href as Href}
            onPress={() => leave(row)}
            accessibilityHint={row.hint}
          />
        ),
      )}
    </Group>
  );
}

/** Import memory, and while an import goes (or has just finished) what it is doing, which opens the Import in progress view. */
function ImportRow({ row, leave }: { row: LeavingRow; leave: (row: LeavingRow) => void }) {
  useLanguageUpdates();
  const going = useImportCandidate();
  return going ? (
    <ImportingRow row={row} leave={leave} />
  ) : (
    <Row icon={IMPORT} title={row.title} line={row.line} href={row.href as Href} onPress={() => leave(row)} accessibilityHint={row.hint} />
  );
}

function ImportingRow({ row, leave }: { row: LeavingRow; leave: (row: LeavingRow) => void }) {
  useLanguageUpdates();
  const live = useImportLive();
  const to: LeavingRow = live === undefined ? row : { ...row, href: IMPORTING_PAGE, line: live.line, hint: IMPORTING_HINT() };
  return <Row icon={IMPORT} title={to.title} line={to.line} href={to.href as Href} onPress={() => leave(to)} accessibilityHint={to.hint} />;
}
