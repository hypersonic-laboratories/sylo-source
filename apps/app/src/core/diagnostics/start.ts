// The developer screen's facts start with the app: the log kept from earlier launches, this launch's own entry, the build profile this build's
// own bundle names remembered for later launches running an update, and EAS Update's checks from here on.
import { AppState, Platform } from "react-native";
import { reportError } from "../errors/reporting.ts";
import { appLog } from "./app-log.ts";
import { buildFacts, profileToRemember } from "./build-facts.ts";
import { readBuild, readDevice } from "./build-source.ts";
import { ChatObserver } from "./chat-observer.ts";
import { detailSetting } from "./detail-setting.ts";
import { asCode, deviceFacts } from "./device-facts.ts";
import { linkWatch } from "./link-facts.ts";
import { detailStore, logStore, rememberProfile } from "./local-store.ts";
import { currentScreen } from "./route-pattern.ts";
import { observeLongTasks, StallWatch } from "./stall-watch.ts";
import { watchUpdates } from "./updates-watch.ts";

/** What the chat's connection tells the app's log. */
export const chatObserver = new ChatObserver(appLog, linkWatch, reportError);

let isStarted = false;

/** Starts the developer screen's facts; one that fails is reported and leaves the app to start as it would without them. */
export function startDiagnostics(): void {
  if (isStarted) {
    return;
  }
  isStarted = true;
  try {
    start();
  } catch (error) {
    reportError(error, "app.unhandled");
  }
}

function start(): void {
  // "Include error text" is known before the log is read back, so words an earlier launch kept are dropped if the person has turned it off
  detailSetting.attach(detailStore());
  appLog.setDetail(detailSetting.get());
  detailSetting.subscribe(() => appLog.setDetail(detailSetting.get()));
  const store = logStore();
  if (store !== undefined) {
    appLog.attach(store);
    // In the background the app may be ended without a word: what's waiting is written first.
    AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        appLog.flush();
      }
    });
  }
  const readings = readBuild(undefined, undefined);
  const remember = profileToRemember(readings);
  if (remember !== undefined) {
    rememberProfile(remember);
  }
  const facts = buildFacts(readings);
  const device = deviceFacts(readDevice());
  appLog.record("app.launch", {
    platform: facts.platform,
    version: facts.appVersion,
    build: facts.nativeBuild,
    profile: facts.profile,
    update: facts.update?.id,
    embedded: facts.update?.isEmbedded,
    emergency: facts.update?.isEmergency || undefined,
    commit: facts.commit?.slice(0, 12),
    model: device.model === undefined ? undefined : asCode(device.model),
    os: device.os,
  });
  watchUpdates(appLog);
  watchStalls();
}

/** A stall of the JavaScript (a timer that comes 250 ms late or more) is written as `frame.slow`, a hung screen as the browser's own long tasks too. */
function watchStalls(): void {
  const watch = new StallWatch({
    log: appLog,
    now: Date.now,
    screen: currentScreen,
    isActive: () => AppState.currentState === "active",
    setInterval: (tick, ms) => setInterval(tick, ms),
    clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
  });
  watch.start();
  AppState.addEventListener("change", (state) => {
    if (state === "active") {
      watch.resume();
    }
  });
  if (Platform.OS === "web") {
    observeLongTasks((ms) => watch.note(ms), Reflect.get(globalThis, "PerformanceObserver"));
  }
}
