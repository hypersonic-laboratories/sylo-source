/**
 * The desktop app's update, in Settings: a row, shown only in the desktop app and only once there is something to say (./update-words), and in
 * About a "Check for updates" that asks the app's feed now and says what it found. The app checks its own feed; this asks it now and then
 * while Settings is open (../update/use-app-update.ts, every few seconds while a build downloads), and Restart installs the downloaded build and opens Sylo again. A Linux
 * .deb is not the app's to install: its row says a new version is ready and one button opens the download page in the browser.
 */

import { t } from "@lingui/core/macro";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { checkAppUpdate } from "@/core/desktop/app";
import type { UpdateChecked, UpdateStatus } from "@/core/desktop/hands-commands";
import { checkLine } from "@/core/desktop/update";
import { askAppUpdateAgain, pressUpdate, useAppUpdate, useUpdateView } from "@/features/update/use-app-update";
import { useLanguageUpdates } from "@/i18n/Provider";
import { AUTO_UPDATE } from "./auto-update";
import { type Glyph, Group, Row, ToggleRow } from "./parts";
import { UPDATE, type UpdateRowAction, updateRowView } from "./update-words";
import { useAutoUpdate } from "./use-auto-update";

const UPDATE_ICON: Glyph = { ios: "arrow.down.circle", android: "system_update", web: "download" };

/** The update's row: its words, and its one button (Restart, Download or Move), with what pressing it came to (the window's one press, shared with the banner). */
function UpdateStatusRow() {
  const { status, busy: pressing, failed, nothing } = useUpdateView();
  const view = updateRowView(status, failed !== undefined && failed === rowAction(status), nothing);
  if (!view) return null;
  const busy = pressing !== undefined;
  const labels: Record<UpdateRowAction, { label: string; hint: string }> = {
    restart: { label: UPDATE.restart, hint: UPDATE.restartHint },
    download: { label: UPDATE.download, hint: UPDATE.downloadHint },
    move: { label: UPDATE.move, hint: UPDATE.moveHint },
  };
  const action = view.action;
  return (
    <Row
      icon={UPDATE_ICON}
      title={view.title}
      line={pressing === "restart" && action === "restart" ? UPDATE.gettingLine : view.line}
      busy={view.downloading}
      {...(action === undefined ? {} : { action: { ...labels[action], busy, onPress: () => void pressUpdate(action) } })}
    />
  );
}

/** The action the row offers for a status, which a failure is about. */
function rowAction(status: UpdateStatus | undefined): UpdateRowAction | undefined {
  return updateRowView(status, false)?.action;
}

/** The update's row in its own group, or nothing. */
export function UpdateGroup() {
  const { status, nothing } = useUpdateView();
  if (updateRowView(status, false, nothing) === null) return null;
  return (
    <Group>
      <UpdateStatusRow />
    </Group>
  );
}

/** "Update automatically", on the computer that hosts your Sylo alone, a Mac or a PC (./auto-update.ts): nothing anywhere else. */
function AutoUpdateRow() {
  const auto = useAutoUpdate();
  if (auto.on === undefined) return null;
  return (
    <ToggleRow title={AUTO_UPDATE.title} line={auto.failed ? AUTO_UPDATE.failed : AUTO_UPDATE.line} value={auto.on} busy={auto.busy} onChange={auto.turn} />
  );
}

/**
 * Settings → About → Updates, in the desktop app's window where the app checks for updates: the update's row when there is one, "Update
 * automatically" on the computer that hosts your Sylo, and "Check for updates", which says what the check came to. Opened with `?check=<n>` (the
 * Mac's app menu, Check for Updates…), it checks at once.
 */
export function DesktopUpdatesGroup() {
  useLanguageUpdates();
  const status = useAppUpdate();
  const { check } = useLocalSearchParams<{ check?: string }>();
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<{ readonly checked: UpdateChecked; readonly status: UpdateStatus } | undefined>(undefined);
  const ask = useCallback(async () => {
    setAsking(true);
    const found = await checkAppUpdate();
    setAsking(false);
    setAnswer(found ?? { checked: "failed", status: { state: "current" } });
    askAppUpdateAgain();
  }, []);
  // each pick of the menu item carries a fresh `check`, so a second pick checks again on a page already open
  const handled = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (check === undefined || check === handled.current || status === undefined) return;
    handled.current = check;
    void ask();
  }, [check, status, ask]);
  if (status === undefined) return null;
  return (
    <Group title={t`Updates`}>
      <UpdateStatusRow />
      <AutoUpdateRow />
      {/* what the check found, said of the update as it stands now (a download it started may have finished since) */}
      <Row
        title={UPDATE.check}
        tone="action"
        busy={asking}
        line={checkLine(asking, answer === undefined ? undefined : { checked: answer.checked, status })}
        onPress={() => void ask()}
      />
    </Group>
  );
}
