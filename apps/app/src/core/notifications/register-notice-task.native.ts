// Registers the headless task the Android push service starts for a sealed notice (modules/sylo-notify). Imported by the entry before the app
// boots, since a process the push woke runs the entry and nothing else; everything the task needs loads when it runs.
import { AppRegistry, Platform } from "react-native";

export const NOTICE_TASK = "SyloNotice";

if (Platform.OS === "android") {
  AppRegistry.registerHeadlessTask(NOTICE_TASK, () => async (data: unknown) => {
    // biome-ignore lint/style/noCommonJs: loaded when the task runs, so a launch with no push pays nothing for it.
    const { runNoticeTask } = require("./notice-task-run.ts") as typeof import("./notice-task-run.ts");
    await runNoticeTask((data ?? {}) as Record<string, unknown>);
  });
}
