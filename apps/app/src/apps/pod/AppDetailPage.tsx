/**
 * An installed pod app's detail page, wired: the registry row, manifest, grant and activity from the pod (use-pod-info), the week's Sparks the pod booked to the app and the room it keeps
 * (the same readings Settings and Drive's storage page show), Revoke as a smaller `app_grant`, and the Keys sheet. Drawn by AppDetail.
 */

import { t } from "@lingui/core/macro";
import { useMemo, useState } from "react";
import { type PodApp, podAppById, sourceLine } from "@/apps/registry";
import { PodTile } from "@/features/apps/PodTile";
import { UninstallSheet } from "@/features/apps/UninstallSheet";
import { useRemoveApp } from "@/features/apps/use-remove-app";
import { AppDetail } from "@/features/apps-host/AppDetail";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { Text } from "@/ui";
import { activityLine, agoWords, detailCapabilities, newestFirst, scheduleStatus, withoutCapability, withRefusals } from "./detail";
import { podArtOf } from "./index";
import { refusalsOf } from "./refusals";
import { signSchedules } from "./schedules";
import { type PodInfoChat, usePodInfo } from "./use-pod-info";
import { usePodUsage } from "./use-pod-usage";

/** The app's id in the Sparks and storage readings: the apps record's, with its `a-`. */
const recordOf = (registryId: string): string => `a-${registryId}`;

export function AppDetailPage({
  chat,
  registryId,
  onKeys,
  onOpen,
  onDone,
}: {
  chat: PodInfoChat | undefined;
  registryId: string;
  onKeys: () => void;
  onOpen: () => void;
  onDone: () => void;
}) {
  useLanguageUpdates();
  const info = usePodInfo(chat, registryId);
  const routinesCore = useSession((s) => s.routines);
  const [keeping, setKeeping] = useState(false);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const removeApp = useRemoveApp();
  const usage = usePodUsage(registryId, info.activity);
  const row: PodApp | undefined = podAppById(recordOf(registryId));
  const now = Date.now();
  const declared = info.manifest?.app.secrets ?? [];
  const capabilities = useMemo(() => (info.manifest === undefined ? [] : detailCapabilities(info.manifest, info.held)), [info.manifest, info.held]);
  if (info.phase !== "ready" || info.item === undefined || info.manifest === undefined) {
    return (
      <Text variant="body" color="secondary" align="center" style={{ padding: 24 }} testID="pod-app-waiting">
        {info.phase === "unavailable" ? t`This app can't be read right now. Try again in a moment.` : t`Opening…`}
      </Text>
    );
  }
  const { item, held } = info;
  const manifest = info.manifest;
  const status = scheduleStatus(held, info.routines);
  const uninstall = row === undefined ? undefined : () => setAsked(true);
  const confirmed = async () => {
    setBusy(true);
    const result = await removeApp(recordOf(registryId));
    setBusy(false);
    setAsked(false);
    if (result === "done") onDone();
  };
  // signs again what Allow could not: the person's own tap, the same signing as at Allow (no card)
  const keepRunning = async () => {
    if (held === undefined || routinesCore === undefined || keeping) return;
    setKeeping(true);
    try {
      await signSchedules((app, version, run, draft) => routinesCore.signApp(app, version, run, draft), {
        id: registryId,
        version: item.version,
        manifest,
        granted: held.capabilities,
      });
    } finally {
      setKeeping(false);
    }
  };
  const art = info.art ?? podArtOf({});
  const shown: PodApp = { id: recordOf(item.id), name: item.title, kind: "view", source: row?.source ?? { kind: "own" }, ...art };
  return (
    <>
      <AppDetail
        title={item.title}
        source={row === undefined ? item.label : sourceLine(row.source)}
        tile={<PodTile app={shown} size={72} />}
        capabilities={capabilities}
        subtitle={manifest.subtitle}
        can={manifest.can}
        cannot={manifest.cannot}
        {...(declared.length === 0 || !info.takesKeys
          ? {}
          : { keys: declared.map((each) => ({ name: each.name, label: each.label, set: info.keys[each.name]?.set === true })), onKeys })}
        {...(uninstall === undefined ? {} : { onUninstall: uninstall })}
        {...(status === undefined
          ? {}
          : {
              schedule: {
                line: status.line,
                ...(status.keep && routinesCore !== undefined
                  ? { keep: { label: t`Keep it running while Sylo is closed`, busy: keeping, onPress: () => void keepRunning() } }
                  : {}),
              },
            })}
        activity={
          info.activity === undefined
            ? undefined
            : newestFirst(withRefusals(info.activity, refusalsOf(registryId)))
                .slice(0, 20)
                .map((entry) => ({ key: `${entry.at}-${entry.method}`, label: activityLine(entry), when: agoWords(entry.at, now) }))
        }
        usage={usage}
        onRevoke={(api) => {
          if (held === undefined) return;
          const rest = withoutCapability(held, api);
          chat?.appGrant(registryId, item.version, rest.capabilities, rest.folders);
        }}
        onOpen={onOpen}
        onDone={onDone}
      />
      <UninstallSheet
        app={asked ? { id: recordOf(registryId), label: item.title } : null}
        busy={busy}
        onConfirm={() => void confirmed()}
        onCancel={() => setAsked(false)}
      />
    </>
  );
}
