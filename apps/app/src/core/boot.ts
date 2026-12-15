import { Platform } from "react-native";
import { buildSettings, reportingBuildSettings } from "./config/build-settings.ts";
import { endpointsFor } from "./config/endpoints.ts";
import { reportNativeDiagnostics } from "./desktop/native-errors.ts";
import { startEarlyOpen } from "./device/early-open.ts";
import { startDiagnostics } from "./diagnostics/start.ts";
import { holdErrorReporting, startErrorReporting } from "./errors/reporting.ts";
import { installQuietMediaPlay } from "./platform/media-play.ts";
import { installPolyfills } from "./platform/polyfills.ts";
import { installPin, installPins } from "./platform/storage.ts";

// Imported first by the entry, so the polyfills are in and an error in the first render is reported too.
installPolyfills();
installQuietMediaPlay();
const reporting = reportingBuildSettings();
if (installPins.offered) {
  // an install pinned to a person's server sends no event: what is caught before the pin is read waits, and a pin that can't be read sends none
  holdErrorReporting();
  installPin().then(
    (pin) => startErrorReporting(reporting.dsn, buildSettings().env, reporting.release, { pinned: pin !== undefined }),
    () => startErrorReporting(reporting.dsn, buildSettings().env, reporting.release, { pinned: true }),
  );
} else {
  startErrorReporting(reporting.dsn, buildSettings().env, reporting.release);
}
// A phone opens its kept device now, while the rest of the app loads (device/early-open.ts); the first screen that needs it takes it.
if (Platform.OS === "ios" || Platform.OS === "android") {
  try {
    startEarlyOpen(endpointsFor(buildSettings(), Platform.OS).env);
  } catch {
    // a build with no usable settings opens nothing early; the app's own config error says so
  }
}
startDiagnostics();
// In the desktop app, what its native side recorded since the last launch (a panic, a run that never ended cleanly); elsewhere nothing.
void reportNativeDiagnostics();
