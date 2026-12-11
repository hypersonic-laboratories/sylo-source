// The app's log, sent to the person's own Sylo for as long as a chat is the session's (./log-upload). Linked and let go with the chat, from
// session/SessionBridge.tsx; a companion's connection sends too.
import type { ClientLogApp, ClientLogPlatform } from "@sylo/protocol/client/client-log";
import { AppState, Platform } from "react-native";
import { isDesktopWindow } from "../companion/web-login.ts";
import { appLog } from "./app-log.ts";
import { buildFacts } from "./build-facts.ts";
import { readBuild, readDevice } from "./build-source.ts";
import { detailSetting } from "./detail-setting.ts";
import { asCode, deviceFacts } from "./device-facts.ts";
import { sentStore } from "./local-store.ts";
import { LogUploader, type UploadChat } from "./log-upload.ts";

/** Starts sending the log over `chat`, which is `account`'s (the id the session knows). Returns the way to stop. */
export function linkClientLog(chat: UploadChat, account: string): () => void {
  const uploader = new LogUploader(chat, {
    log: appLog,
    sent: sentStore(account),
    app: appNow,
    isDetailOn: detailSetting.get,
    now: Date.now,
    onBackground: (listener) => {
      const subscription = AppState.addEventListener("change", (state) => {
        if (state !== "active") {
          listener();
        }
      });
      return () => subscription.remove();
    },
  });
  uploader.start();
  return () => uploader.stop();
}

function appNow(): ClientLogApp {
  const facts = buildFacts(readBuild(undefined, undefined));
  const device = deviceFacts(readDevice());
  return {
    platform: platformOf(),
    version: asCode(facts.appVersion) || "unknown",
    ...(facts.nativeBuild === undefined ? {} : { build: asCode(facts.nativeBuild) }),
    ...device,
  };
}

/** The Tauri window is the desktop app; a browser tab is the web. */
function platformOf(): ClientLogPlatform {
  if (Platform.OS === "ios" || Platform.OS === "android") {
    return Platform.OS;
  }
  const address: unknown = Reflect.get(globalThis, "location");
  const protocol: unknown = typeof address === "object" && address !== null ? Reflect.get(address, "protocol") : undefined;
  const hostname: unknown = typeof address === "object" && address !== null ? Reflect.get(address, "hostname") : undefined;
  return typeof protocol === "string" && typeof hostname === "string" && isDesktopWindow({ protocol, hostname }) ? "desktop" : "web";
}
