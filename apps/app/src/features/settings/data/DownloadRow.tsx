/**
 * "Download your data" on Data controls: one row, drawn from whichever download source the build has (./source), its words from
 * ./download-view.
 *
 *   Your data
 *   ┌ Download your data                                        Export ┐   a press starts it
 *   │ Your whole account, as one file made on this device      │
 *   └──────────────────────────────────────────────────────────────────┘
 *   ┌ Download your data                                        Cancel ┐   while it packs: how far it has got, and Cancel
 *   │ Packing your data… 1,240 of about 3,000 records                  │
 *   └──────────────────────────────────────────────────────────────────┘
 *
 * - The row keeps its place and its height whatever the export does: only its line and its one action change.
 * - What became of the file stays in words until the next export, or until the page is left.
 * - Leaving the page doesn't stop an export: coming back shows how far it got.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { announce } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Group, Row } from "../parts";
import { downloadView } from "./download-view";
import type { DownloadSource } from "./source";

export function DownloadRow({ download }: { download: DownloadSource | undefined }) {
  if (download === undefined) return null;
  return <Download download={download} />;
}

function Download({ download }: { download: DownloadSource }) {
  useLanguageUpdates();
  const state = useSyncExternalStore(download.subscribe, download.getState, download.getState);
  const view = downloadView(state, { web: Platform.OS === "web" });

  // what became of an export is said once, as it happens; the progress is the row's own line
  const ended = state.status === "done" || state.status === "cancelled" || state.status === "failed";
  useEffect(() => {
    if (ended) announce(view.line);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended, state.status]);
  // an ended export's words go when the page is left
  useEffect(() => () => download.settle(), [download]);

  const { action } = view;
  return (
    <Group title={t`Your data`} plain note={download.note}>
      <Row
        title={view.title}
        line={view.line}
        action={{
          label: action.label,
          onPress: () => {
            if (action.kind === "cancel") return download.cancel();
            download.settle();
            download.start();
          },
          busy: action.busy,
          disabled: action.disabled,
          hint: action.hint,
        }}
      />
      {view.reveal === undefined || download.reveal === undefined ? null : (
        <Row title={view.reveal.label} tone="action" accessibilityHint={view.reveal.hint} onPress={() => void download.reveal?.()} />
      )}
    </Group>
  );
}
