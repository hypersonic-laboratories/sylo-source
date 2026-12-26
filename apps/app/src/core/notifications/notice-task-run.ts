// The phone's side of opening a notice (notice-task.ts): this device reopened from the phone's keystore, and the notification module. A chat's alert
// needs no device: the crypto core opens it with the alert keys the app keeps in the key module's blobs (core/notifications/alert-host.ts), and the key's answer.

import { AppState } from "react-native";
import { SyloKeys } from "../../../modules/sylo-keys/index.ts";
import { SyloNotify } from "../../../modules/sylo-notify/index.ts";
import { loadCredential } from "../auth/credentials.ts";
import { buildSettings } from "../config/build-settings.ts";
import { endpointsFor } from "../config/endpoints.ts";
import { AppDevice } from "../device/app-device.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes crypto.native.ts on phones and crypto.ts on the web.
import { openCrypto } from "../device/crypto";
import { deviceStore } from "../platform/storage.ts";
import { androidAlertReader, openAlertWith } from "./alert-host.ts";
import { rememberAlert, seenAlert } from "./alert-seen.ts";
import { chatInFront } from "./chat-in-front.ts";
import { rememberNotice, seenNotice } from "./notice-seen.ts";
import { kindOf, type NoticeTaskData, openChatAlert, openNotice } from "./notice-task.ts";

/** The headless task's body. */
export async function runNoticeTask(data: NoticeTaskData): Promise<void> {
  const notify = SyloNotify;
  if (notify === null) {
    return;
  }
  if (kindOf(data.kind) === "chat") {
    const showChat = notify.showChat?.bind(notify);
    const reader = androidAlertReader(SyloKeys);
    await openChatAlert(
      {
        signedIn: async () => (await loadCredential(deviceStore())) !== undefined,
        previews: () => notify.previews(),
        openAlert: async (alert, now) => {
          if (reader === undefined) {
            return undefined;
          }
          const core = await openCrypto(endpointsFor(buildSettings(), "android").env);
          return openAlertWith(core, reader, alert, now);
        },
        showChat: async (spec) => {
          if (showChat === undefined) {
            throw new Error("this binary draws no chat's alert");
          }
          await showChat(spec);
        },
        showGeneric: (kind, nid) => notify.showGeneric(kind, nid),
        alertSeen: (id) => seenAlert(id),
        rememberAlert: (id) => rememberAlert(id),
        inFront: (from) => AppState.currentState === "active" && chatInFront() === from,
        settle: (nid) => notify.settle(nid),
        now: () => Date.now(),
      },
      data,
    );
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
