// The phone's side of opening a notice (notice-task.ts): this device reopened from the phone's keystore, and the notification module.

import { SyloNotify } from "../../../modules/sylo-notify/index.ts";
import { loadCredential } from "../auth/credentials.ts";
import { buildSettings } from "../config/build-settings.ts";
import { endpointsFor } from "../config/endpoints.ts";
import { AppDevice } from "../device/app-device.ts";
import { deviceStore } from "../platform/storage.ts";
import { rememberNotice, seenNotice } from "./notice-seen.ts";
import { type NoticeTaskData, openNotice } from "./notice-task.ts";

/** The headless task's body. */
export async function runNoticeTask(data: NoticeTaskData): Promise<void> {
  const notify = SyloNotify;
  if (notify === null) {
    return;
  }
  let device: Promise<AppDevice | undefined> | undefined;
  await openNotice(
    {
      signedIn: async () => (await loadCredential(deviceStore())) !== undefined,
      previews: () => notify.previews(),
      open: async (ctx, envelope) => {
        // The device is reopened from the keystore once, for each scope tried.
        device ??= AppDevice.reopen(deviceStore(), endpointsFor(buildSettings(), "android").env);
        return (await device)?.openRecord(ctx.scope, ctx, envelope);
      },
      show: (spec) => notify.show(spec),
      showGeneric: (kind, nid) => notify.showGeneric(kind, nid),
      seen: seenNotice,
      remember: rememberNotice,
      settle: (nid) => notify.settle(nid),
      now: () => Date.now(),
    },
    data,
  );
}
